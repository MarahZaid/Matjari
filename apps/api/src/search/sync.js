// Keeps the product index equal to MySQL with SELECT statements only. It never claims, acknowledges or deletes an
// outbox row, so it can run next to other readers and on a database where this account must not write.
//
// Every two seconds it looks for new outbox rows and reads the present state of those products. At the start and
// every five minutes it compares all products with the index, which also finds changes made without an outbox row.
import { bulkOperations, indexDefinition, mappingVersion } from './index.js';
import { document, indexNames, keyFor, projectionColumns } from './projection.js';

const pageSize = 2000, bulkSize = 500, overlap = 200;
// CONCAT_WS skips NULL, so a missing value is marked separately.
const checksum = `IF(active, LEFT(SHA1(CONCAT_WS(CHAR(31), name, description IS NULL, IFNULL(description, ''), price, currency,
  IFNULL(category_id, 0), created_at)), 16), 'deleted')`;
const identity = `CAST(tenant_id AS CHAR) AS tenantId, CAST(store_id AS CHAR) AS storeId`;
const pad = revision => revision.padStart(20, '0');

// The server refuses every write on such a connection, whatever rights the account has.
export async function readOnly(db, work) {
  const conn = await db.getConnection();
  try {
    await conn.query('SET SESSION TRANSACTION READ ONLY');
    return await work(conn);
  } finally {
    // The pool may be shared with code that writes.
    try { await conn.query('SET SESSION TRANSACTION READ WRITE'); conn.release(); } catch { conn.destroy(); }
  }
}

async function currentDocuments(conn, ids) {
  if (!ids.length) return [];
  const [rows] = await conn.query(`SELECT ${projectionColumns}, active, ${checksum} AS checksum FROM products WHERE id IN (?)`, [ids]);
  return rows.map(row => ({ ...document(row, !row.active), checksum: row.checksum }));
}

async function write(client, index, docs) {
  for (let i = 0; i < docs.length; i += bulkSize) {
    const part = docs.slice(i, i + bulkSize);
    const result = await client.bulk({ operations: bulkOperations(index, part), refresh: true }, { requestTimeout: 20000 });
    if (result.errors || result.items.length !== part.length) throw new Error('Index update was incomplete');
  }
}

async function indexed(client, index) {
  const found = new Map();
  let pit = (await client.openPointInTime({ index, keep_alive: '1m' })).id;
  try {
    for (let after; ;) {
      const page = await client.search({ pit: { id: pit, keep_alive: '1m' }, size: pageSize, sort: ['_shard_doc'], track_total_hits: false,
        allow_partial_search_results: false, _source: ['tenantId', 'storeId', 'productId', 'revision', 'checksum', 'deleted'],
        ...(after && { search_after: after }) });
      pit = page.pit_id || pit;
      for (const hit of page.hits.hits) found.set(hit._id, hit._source);
      if (page.hits.hits.length < pageSize) return found;
      after = page.hits.hits.at(-1).sort;
    }
  } finally { await client.closePointInTime({ id: pit }).catch(() => {}); }
}

// Compares everything and repairs the index. The index is read first: a product that is in it but not in the later
// MySQL read has really been deleted. A row restored to an older revision needs a rebuild and is only reported.
export async function reconcile(conn, client, index) {
  const have = await indexed(client, index), stale = [], conflicts = [];
  let after = '0', products = 0;
  while (true) {
    const [rows] = await conn.query(`SELECT CAST(id AS CHAR) AS productId, ${identity}, CAST(search_revision AS CHAR) AS revision, ${checksum} AS checksum
      FROM products WHERE id > CAST(? AS UNSIGNED) ORDER BY products.id LIMIT ${pageSize}`, [after]);
    for (const row of rows) {
      const doc = have.get(keyFor(row)), revision = pad(row.revision);
      have.delete(keyFor(row));
      if (doc && doc.revision > revision) conflicts.push(row.productId);
      else if (!doc || doc.revision !== revision || doc.checksum !== row.checksum) stale.push(row.productId);
    }
    products += rows.length;
    if (rows.length < pageSize) break;
    after = rows.at(-1).productId;
  }
  for (let i = 0; i < stale.length; i += pageSize) await write(client, index, await currentDocuments(conn, stale.slice(i, i + pageSize)));
  const gone = [...have.values()].filter(doc => !doc.deleted)
    .map(doc => document({ ...doc, revision: String(BigInt(doc.revision) + 1n) }, true));
  await write(client, index, gone);
  return { products, repaired: stale.length, removed: gone.length, conflicts: conflicts.length };
}

export async function activeIndex(client, names) {
  let aliases;
  try { aliases = await client.indices.getAlias({ name: names.read }); }
  catch (error) { if (error.meta?.statusCode === 404) return null; throw error; }
  const found = Object.keys(aliases);
  if (found.length !== 1 || !names.pattern.test(found[0])) throw new Error('Unexpected alias configuration');
  return found[0];
}

// Fills a new index next to the one in use and then moves both names to it in one step. Searches never see a half-filled index.
export async function rebuildFromMysql(conn, client, names) {
  const previous = await activeIndex(client, names);
  const all = Object.keys(await client.indices.get({ index: names.version(1).replace(/001$/, '*'), allow_no_indices: true }))
    .filter(name => names.pattern.test(name)).map(name => Number(names.pattern.exec(name)[1]));
  const index = names.version(Math.max(0, ...all) + 1);
  await client.indices.create({ index, ...indexDefinition });
  await reconcile(conn, client, index);
  const [[{ active }]] = await conn.query('SELECT COUNT(*) AS active FROM products WHERE active = 1');
  const { count } = await client.count({ index, query: { term: { deleted: false } } });
  // Products can change during the build. A larger gap means that something went wrong, and the old index stays.
  if (Math.abs(Number(active) - count) > 25) throw new Error('The new index does not match the catalogue');
  await client.indices.updateAliases({ actions: [
    ...(previous ? [{ remove: { index: previous, alias: names.read } }, { remove: { index: previous, alias: names.write } }] : []),
    { add: { index, alias: names.read } }, { add: { index, alias: names.write, is_write_index: true } }] });
  const last = await reconcile(conn, client, index);
  return { index, previous, documents: count, afterSwitch: last };
}

export function createIndexSync({ db, client, names = indexNames(), pollMs = 2000, reconcileMs = 300000, maxAgeMs = 30000,
  clock = Date.now, log = () => {} }) {
  let position = null, seen = new Set(), checkedAt = null, lastReconcile = null, reconcileAt = 0, lastError = null, updates = 0;
  let timer, running = null, stopped = false, doubts = 0;

  async function prepare(conn) {
    // Read the position first: whatever is committed after it is seen again by the poll.
    const [[{ last }]] = await conn.query('SELECT CAST(COALESCE(MAX(id), 0) AS CHAR) AS last FROM product_search_outbox');
    const index = await activeIndex(client, names);
    const mapping = index && Object.values(await client.indices.getMapping({ index }))[0].mappings._meta?.mappingVersion;
    if (mapping !== mappingVersion) log('Product index built', JSON.stringify(await rebuildFromMysql(conn, client, names)));
    position = last; seen = new Set(); reconcileAt = 0;
  }

  async function poll(conn) {
    // Numbers are given out before the commit, so a lower one can appear later. Look back a little.
    const from = BigInt(position) > BigInt(overlap) ? BigInt(position) - BigInt(overlap) : 0n;
    const [events] = await conn.query(`SELECT CAST(id AS CHAR) AS id, CAST(product_id AS CHAR) AS productId, ${identity},
      CAST(revision AS CHAR) AS revision FROM product_search_outbox WHERE id > CAST(? AS UNSIGNED) ORDER BY product_search_outbox.id LIMIT 1000`, [String(from)]);
    const fresh = events.filter(event => !seen.has(event.id));
    if (fresh.length) {
      const docs = await currentDocuments(conn, [...new Set(fresh.map(event => event.productId))]);
      const present = new Set(docs.map(keyFor)), removed = new Map();
      for (const event of fresh) if (!present.has(keyFor(event))) removed.set(keyFor(event), { ...document(event, true), checksum: 'deleted' });
      await write(client, names.write, [...docs, ...removed.values()]);
      updates += docs.length + removed.size;
    }
    // Move on only after the index has accepted the changes.
    if (events.length) position = String(events.map(event => BigInt(event.id)).reduce((a, b) => a > b ? a : b, BigInt(position)));
    seen = new Set(events.map(event => event.id));
    return events.length === 1000;
  }

  async function step() {
    const known = doubts;
    try {
      await readOnly(db, async conn => {
        if (position === null) await prepare(conn);
        while (await poll(conn));
        if (clock() >= reconcileAt) {
          const result = await reconcile(conn, client, names.write);
          lastReconcile = { ...result, at: new Date(clock()).toISOString() };
          if (known === doubts) reconcileAt = clock() + reconcileMs;
          if (result.repaired || result.removed || result.conflicts) log('Product index compared', JSON.stringify(result));
        }
      });
      // A doubt that came up during this step needs a comparison that starts after it.
      if (known === doubts) checkedAt = clock();
      lastError = null;
    } catch (error) {
      // The driver text can contain data or addresses, so only the kind of failure is kept.
      lastError = error.code ?? error.name ?? 'Error';
      // After a failure the index may have been replaced or emptied: look at all of it again.
      reconcileAt = 0;
      if (error.meta?.statusCode === 404) position = null;
    }
  }
  const run = () => running ??= step().finally(() => { running = null; });
  return {
    run,
    // Elasticsearch was away and may have come back with other content: not synchronized until all of it was compared.
    recheck() { doubts++; checkedAt = null; reconcileAt = 0; },
    start() { const loop = async () => { await run(); if (!stopped) { timer = setTimeout(loop, pollMs); timer.unref(); } }; void loop(); },
    async stop() { stopped = true; clearTimeout(timer); await running; },
    status() {
      const age = checkedAt === null ? null : clock() - checkedAt;
      return { synchronized: age !== null && age <= maxAgeMs && !lastReconcile?.conflicts, checkedAt: checkedAt && new Date(checkedAt).toISOString(),
        ageSeconds: age === null ? null : Math.round(age / 1000), updates, lastReconcile, lastError };
    },
  };
}
