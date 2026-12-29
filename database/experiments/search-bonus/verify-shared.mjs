// Checks the running site, index, dashboards data and outbox against the real shared catalogue. MySQL is only read, in
// a session that refuses writes. Start the site first with: MATJARI_SEARCH=1 bash apps/api/scripts/run-shared.sh read
//   node database/experiments/search-bonus/verify-shared.mjs [evidence.json]
// It really stops and starts the local Elasticsearch container, and damages three documents of the local index on
// purpose, to see that they are repaired from MySQL. It takes about two minutes.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { openSharedDb } from '../../../apps/api/src/search/shared-config.js';
import { readOnly } from '../../../apps/api/src/search/sync.js';
import { openElastic } from './lab.mjs';

const base = 'http://127.0.0.1:15000', container = 'matjari-search-es', index = 'matjari-products-read';
const api = new URL('../../../apps/api/', import.meta.url);
const file = createRequire(new URL('package.json', api))('dotenv').parse(readFileSync(new URL('.env', api)));
const peer = Object.values(JSON.parse(execFileSync('tailscale', ['status', '--json'])).Peer).find(p => p.TailscaleIPs?.includes(file.DB_HOST));
if (!peer) throw new Error('The database server is not in your Tailscale network');
// The same settings as run-shared.sh. Nothing of this is printed or saved.
const db = await openSharedDb({ MATJARI_SHARED_APPROVED: '1', SHARED_DB_ROUTE_VERIFIED: '1', SHARED_DB_INTERIM_MARAH_APPROVED: '1', SHARED_DB_TAILSCALE_ONLY_APPROVED: '1',
  SHARED_DB_NAME: 'matjari_shared', SHARED_DB_VERSION: '8.0.46', SHARED_DB_IP: file.DB_HOST, SHARED_DB_PORT: file.DB_PORT, SHARED_DB_TRANSPORT: 'tailscale',
  SHARED_DB_PEER_DNS: peer.DNSName.replace(/\.$/, ''), SHARED_DB_PEER_ID: peer.ID, SHARED_DB_RSA_FILE: file.DB_SERVER_PUBLIC_KEY_PATH,
  SHARED_DB_ACCOUNT: 'marah@%', SHARED_DB_PASSWORD_FILE: `${homedir()}/.config/matjari-shared/db-password` }, 'api', { connectionLimit: 1 });
const es = openElastic(), metrics = openElastic('metrics-key');

const checks = [], started = new Date().toISOString(), facts = {}, sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (group, name, ok, detail) => { checks.push({ group, name, ok: Boolean(ok), ...(detail !== undefined && { detail }) }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${group}: ${name}${detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 220)}`); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b), sorted = entries => Object.fromEntries(entries.sort(([a], [b]) => a < b ? -1 : 1));
const sql = (text, values) => readOnly(db, async conn => (await conn.query(text, values))[0]);
const get = async query => { const r = await fetch(`${base}/api/products?${new URLSearchParams(query)}`); return { status: r.status, json: await r.json() }; };
async function all(query) {
  const products = []; let cursor, first;
  do {
    const { status, json } = await get({ limit: '100', ...query, ...(cursor && { cursor }) });
    if (status !== 200) throw new Error(`Search answered ${status}`);
    first ??= json; products.push(...json.products); cursor = json.nextCursor;
  } while (cursor);
  return { matching: first.matching, total: first.total, products };
}
const fingerprint = async () => {
  const hash = rows => createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  return { outbox: hash(await sql('SELECT * FROM product_search_outbox ORDER BY id')), products: hash(await sql('SELECT * FROM products ORDER BY id')),
    states: (await sql(`SELECT state, event_type AS type, CAST(COUNT(*) AS CHAR) AS n, CAST(MAX(attempt_count) AS CHAR) AS attempts,
      CAST(SUM(lease_token IS NOT NULL) AS CHAR) AS leases, CAST(MAX(id) AS CHAR) AS lastId FROM product_search_outbox GROUP BY 1, 2 ORDER BY 1, 2`)).map(row => ({ ...row })) };
};
// Field by field, without the checksum that the synchronisation itself relies on.
async function compareIndex() {
  const rows = await sql(`SELECT CONCAT_WS(':', tenant_id, store_id, id) AS k, active, LPAD(search_revision, 20, '0') AS revision, name, description,
    CAST(price AS CHAR) AS price, currency, CAST(category_id AS CHAR) AS categoryId FROM products`);
  const docs = new Map(); let after;
  do {
    const { hits: { hits } } = await es.search({ index, size: 5000, sort: ['productSort', 'storeId'], ...(after && { search_after: after }) });
    for (const hit of hits) docs.set(hit._id, hit._source);
    after = hits.at(-1)?.sort;
  } while (after);
  const wrong = rows.filter(row => { const doc = docs.get(row.k); docs.delete(row.k);
    return !doc || doc.revision !== row.revision || doc.deleted !== !Number(row.active) || (Number(row.active) && ['name', 'description', 'price', 'currency', 'categoryId'].some(f => (doc[f] ?? null) !== row[f])); });
  return { products: rows.length, wrong: wrong.length, extra: [...docs.values()].filter(doc => !doc.deleted).length };
}

try {
  const before = await fingerprint();
  const health = await (await fetch(`${base}/api/health`)).json();
  check('start', 'MySQL, Redis and search are up', same(health.checks, { mysql: 'up', redis: 'up', search: 'up' }), health.checks);
  const first = await compareIndex(); check('synchronisation', 'every product in the index equals MySQL, field by field', first.products > 10000 && !first.wrong && !first.extra, first);

  // The numbers behind dashboard 1.
  const agg = async (table, aggs) => (await metrics.search({ index: `matjari-monitor-${table}`, size: 0, aggs })).aggregations;
  const from = `FROM products p JOIN stores s ON s.id = p.store_id AND s.status = 'active' JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active' LEFT JOIN categories c ON c.id = p.category_id WHERE p.active = 1`;
  for (const [name, column, field] of [['products per category', 'c.name', 'category'], ['products per store', 's.name', 'storeName']]) {
    const a = sorted((await sql(`SELECT ${column} AS k, COUNT(*) AS n ${from} GROUP BY 1`)).map(row => [row.k, Number(row.n)]));
    const b = sorted((await agg('catalogue', { a: { terms: { field, size: 2000 } } })).a.buckets.map(x => [x.key, x.doc_count]));
    check('Kibana', `${name} equal MySQL`, same(a, b), { groups: Object.keys(a).length, products: Object.values(a).reduce((x, y) => x + y, 0) });
  }
  const prices = (await sql(`SELECT p.currency AS k, COUNT(*) AS n, MIN(p.price) AS low, ROUND(AVG(p.price), 2) AS mean, MAX(p.price) AS high ${from} GROUP BY 1 ORDER BY 1`)).map(r => [r.k, ...[r.n, r.low, r.mean, r.high].map(Number)]);
  check('Kibana', 'prices per currency equal MySQL', same(prices, (await agg('catalogue', { a: { terms: { field: 'currency' }, aggs: { s: { stats: { field: 'price' } } } } })).a.buckets.map(b => [b.key, b.doc_count, b.s.min, Math.round(b.s.avg * 100) / 100, b.s.max]).sort()), prices);
  const days = await sql(`SELECT DATE_FORMAT(event_date, '%Y-%m-%d') AS day, event_type AS type, CAST(event_count AS CHAR) AS n FROM event_daily_counts JOIN event_rollup_state r ON r.id = 1 AND event_date <= r.sealed_through`);
  const { hits: { hits: eventDocs } } = await metrics.search({ index: 'matjari-monitor-events', size: 10000 });
  const total = list => sorted(Object.entries(list.reduce((sum, [type, n]) => ({ ...sum, [type]: (sum[type] ?? 0) + Number(n) }), {})));
  const mysqlTotals = total(days.map(d => [d.type, d.n])), kibanaTotals = sorted((await agg('events', { a: { terms: { field: 'eventType', size: 50 }, aggs: { s: { sum: { field: 'count' } } } } })).a.buckets.map(b => [b.key, b.s.value]));
  facts.eventTotals = { mysql: mysqlTotals, kibana: kibanaTotals, allMysql: Object.values(mysqlTotals).reduce((a, b) => a + b, 0), allKibana: Object.values(kibanaTotals).reduce((a, b) => a + b, 0) };
  check('Kibana', 'event totals per type equal MySQL', same(mysqlTotals, kibanaTotals), { mysql: facts.eventTotals.allMysql, kibana: facts.eventTotals.allKibana });
  check('Kibana', 'every daily event count equals MySQL', same(sorted(days.map(d => [`${d.day}:${d.type}`, Number(d.n)])), sorted(eventDocs.map(d => [`${d._source.day}:${d._source.eventType}`, Number(d._source.count)]))), { rows: days.length });

  // Asked now to Elasticsearch and again during the outage to MySQL: all pages, whole products.
  const questions = { 'a common word': { q: 'lamp' }, 'two words': { q: 'desk lamp' }, 'part of a word': { q: 'eram' }, 'upper case': { q: 'DESK' }, 'a word of the description': { q: 'beauty catalogue' },
    'price ascending': { q: 'lamp', currency: 'USD', sort: 'price-asc' }, 'price descending': { q: 'lamp', currency: 'ILS', sort: 'price-desc' }, name: { q: 'bowl', sort: 'name-asc' },
    'price range': { q: 'lamp', currency: 'EUR', minPrice: '50', maxPrice: '99.99' }, 'in stock': { q: 'lamp', availability: 'IN_STOCK' }, 'out of stock': { q: 'lamp', availability: 'OUT_OF_STOCK' }, nothing: { q: 'zzqxv' } };
  const ask = async () => { const found = {}; for (const [name, query] of Object.entries(questions)) found[name] = await all(query); return found; };
  const ranked = await ask();
  const typo = await get({ q: 'cermic bowl' });
  check('search', 'a typing error finds ceramic bowls', typo.json.matching === 'similar' && typo.json.total > 0 && typo.json.products.every(p => /ceramic bowl/i.test(p.name)), { total: typo.json.total });

  // Damage the local index: one product missing, one with a wrong name, one that does not exist in MySQL.
  const { hits: { hits: [lost, renamed] } } = await es.search({ index, size: 2, query: { match_phrase: { name: 'Desk lamp' } }, sort: ['productSort'] });
  const ghost = { ...renamed._source, productId: '999999999999', productSort: '999999999999'.padStart(20, '0'), name: 'Ghost lamp zzghost', checksum: 'x' }, ghostId = [ghost.tenantId, ghost.storeId, ghost.productId].join(':');
  const writeTo = 'matjari-products-write';
  await es.delete({ index: writeTo, id: lost._id }); await es.index({ index: writeTo, id: ghostId, document: ghost });
  await es.index({ index: writeTo, id: renamed._id, document: { ...renamed._source, name: 'Wrong name', checksum: 'x' }, refresh: true });
  const damaged = await compareIndex(); check('synchronisation', 'the damage of the local index is real', damaged.wrong === 2 && damaged.extra === 1, damaged);
  check('search', 'a product that is only in the index is never shown', !(await get({ q: 'zzghost' })).json.products.length);

  // A real outage, watched by a second client.
  const probes = []; let watching = true;
  const watch = (async () => { while (watching) { const t = performance.now(); let status, matching;
    try { const r = await get({ q: 'desk lamp' }); status = r.status; matching = r.json.matching; } catch { status = 0; }
    probes.push({ at: Date.now(), ms: Math.round(performance.now() - t), status, matching }); await sleep(500); } })();
  const wait = async (matching, since) => { for (let i = 0; i < 360; i++) { const hit = probes.find(p => p.at > since && p.status === 200 && p.matching === matching); if (hit) return hit.at - since; await sleep(250); } return null; };
  const stoppedAt = Date.now(), outageFrom = new Date().toISOString();
  const stopping = new Promise(resolve => { import('node:child_process').then(({ execFile }) => execFile('podman', ['stop', '-t', '60', container], error => resolve(!error))); });
  facts.fallbackAfterMs = await wait('exact', stoppedAt); check('fallback', 'MySQL answers after Elasticsearch is stopped', await stopping && facts.fallbackAfterMs !== null, { afterMs: facts.fallbackAfterMs });
  const exact = await ask();
  for (const name of Object.keys(questions)) check('same results', `${name}: Elasticsearch and MySQL agree on every product, price and position`,
    ranked[name].matching === 'ranked' && exact[name].matching === 'exact' && same(ranked[name].products, exact[name].products), { products: exact[name].products.length, differentAt: ranked[name].products.findIndex((p, i) => !same(p, exact[name].products[i])) });
  const startedAt = Date.now(); execFileSync('podman', ['start', container], { stdio: 'ignore' });
  facts.recoveryAfterMs = await wait('ranked', startedAt); check('recovery', 'Elasticsearch answers again by itself', facts.recoveryAfterMs !== null, { afterMs: facts.recoveryAfterMs });
  watching = false; await watch;
  facts.probes = { all: probes.length, ok: probes.filter(p => p.status === 200).length, slowestMs: Math.max(...probes.map(p => p.ms)) };
  check('fallback', 'every request during the outage was answered', facts.probes.ok === facts.probes.all, facts.probes);
  const repaired = await compareIndex(); check('synchronisation', 'all three damaged documents were repaired from MySQL', !repaired.wrong && !repaired.extra, repaired);
  await es.delete({ index: writeTo, id: ghostId, refresh: true }, { ignore: [404] });

  await sleep(8000); // The measurements of the outage waited in the API.
  const used = (await metrics.search({ index: 'matjari-monitor-search', size: 0, query: { range: { '@timestamp': { gte: outageFrom } } }, aggs: { a: { multi_terms: { terms: [{ field: 'engine' }, { field: 'reason' }, { field: 'outcome' }] } } } })).aggregations.a.buckets.map(b => [b.key_as_string, b.doc_count]);
  check('Kibana', 'the switch to MySQL and back is recorded, without failed searches', used.some(([k]) => k === 'mysql|unavailable|ok') && used.some(([k]) => k.startsWith('elasticsearch|')) && !used.some(([k]) => k.endsWith('|error')), sorted(used));

  let refused; try { await sql('UPDATE products SET name = name WHERE id = 0'); } catch (error) { refused = error.code; }
  check('read only', 'MySQL refuses a write in such a session', refused === 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION', refused);
  const after = await fingerprint(); facts.outbox = after;
  check('read only', 'every column of every outbox row is unchanged', before.outbox === after.outbox && same(before.states, after.states), after.states);
  check('read only', 'every column of every product is unchanged', before.products === after.products);
} finally { await Promise.allSettled([db.end(), es.close(), metrics.close()]); }
const failed = checks.filter(c => !c.ok).length;
console.log(`${checks.length - failed} of ${checks.length} passed`, JSON.stringify({ fallbackAfterMs: facts.fallbackAfterMs, recoveryAfterMs: facts.recoveryAfterMs, probes: facts.probes }));
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify({ started, finished: new Date().toISOString(), database: 'shared MySQL 8.0.46, read-only', elasticsearch: '9.6.0', passed: checks.length - failed, failed, ...facts, checks }, null, 2) + '\n');
process.exit(failed ? 1 : 0);
