import { bulkOperations, indexDefinition } from './index.js';
import { document, projectionColumns, readAlias, versionedIndex, writeAlias } from './projection.js';

async function assertDrained(db) {
  const [rows] = await db.execute("SELECT id FROM product_search_outbox WHERE state IN ('pending','leased','dead') LIMIT 1");
  if (rows.length) throw new Error('Drain or reconcile the outbox and stop workers before rebuilding');
}

async function indexBulk(client, index, docs) {
  const result = await client.bulk({ operations: bulkOperations(index, docs) });
  if (result.errors || result.items.length !== docs.length) throw new Error('Bulk build failed. Aliases were left unchanged.');
}

async function aliases(client) {
  const results = await Promise.all([readAlias, writeAlias].map(async name => {
    try { return Object.keys(await client.indices.getAlias({ name })); }
    catch (error) { if (error.meta?.statusCode === 404) return []; throw error; }
  }));
  if (results.some(indexes => indexes.length > 1 || indexes.some(index => !versionedIndex.test(index)))
    || results[0][0] !== results[1][0]) throw new Error('Unexpected alias configuration');
  return results[0][0];
}

async function copyTombstones(client, previous, index) {
  let pit = (await client.openPointInTime({ index: previous, keep_alive: '1m' })).id;
  try {
    let after;
    while (true) {
      const response = await client.search({ pit: { id: pit, keep_alive: '1m' },
        query: { term: { deleted: true } }, sort: ['_shard_doc'], size: 100, track_total_hits: false,
        allow_partial_search_results: false, ...(after && { search_after: after }) });
      pit = response.pit_id || pit;
      if (response.timed_out || response._shards?.failed) throw new Error('Incomplete tombstone scan');
      const hits = response.hits.hits;
      if (!hits.length) break;
      await indexBulk(client, index, hits.map(hit => hit._source));
      after = hits.at(-1).sort;
    }
  } finally {
    await client.closePointInTime({ id: pit }).catch(() => {});
  }
}

export async function rebuild(db, client, index) {
  if (!versionedIndex.test(index)) throw new Error('Expected a new Matjari versioned index');
  await assertDrained(db);
  const previous = await aliases(client);
  await client.indices.create({ index, ...indexDefinition });
  if (previous) await copyTombstones(client, previous, index);
  let active = 0;
  let after = '0';
  while (true) {
    const [rows] = await db.execute(`SELECT ${projectionColumns}, active FROM products
      WHERE id > CAST(? AS UNSIGNED) ORDER BY id LIMIT 25`, [after]);
    if (!rows.length) break;
    await indexBulk(client, index, rows.map(row => document(row, !row.active)));
    active += rows.filter(row => row.active).length;
    after = rows.at(-1).productId;
  }
  await client.indices.refresh({ index });
  const count = await client.count({ index, query: { term: { deleted: false } } });
  if (count.count !== active || count._shards?.failed) throw new Error('Active document count does not match the seed');
  await assertDrained(db);
  if (await aliases(client) !== previous) throw new Error('Aliases changed during rebuild');
  const actions = [];
  if (previous) {
    actions.push({ remove: { index: previous, alias: readAlias, must_exist: true } },
      { remove: { index: previous, alias: writeAlias, must_exist: true } });
  }
  actions.push({ add: { index, alias: readAlias } }, { add: { index, alias: writeAlias, is_write_index: true } });
  if (!(await client.indices.updateAliases({ actions })).acknowledged) throw new Error('Alias change outcome uncertain; inspect aliases');
  return { previous, index, active };
}
