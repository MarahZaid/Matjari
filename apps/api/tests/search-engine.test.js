import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { mappingVersion, searchQuery, within } from '../src/search/index.js';
import { createProductSearch } from '../src/search/service.js';
import { createIndexSync, reconcile } from '../src/search/sync.js';
import { indexNames } from '../src/search/projection.js';
import { readRelevanceCursor, relevancePage } from '../src/search/relevance.js';
import { searchRecord } from '../src/public-catalogue.js';
import { createMetricsExport } from '../src/metrics-export.js';

const secret = 'search-engine-test'.repeat(3);
const revision = '00000000000000000001';
const hit = (id, sort = [1, id.padStart(20, '0'), 0]) => ({ tenantId: '1', storeId: '2', productId: id, revision, sort });
const row = id => ({ tenantId: '1', storeId: '2', id, searchRevision: '1', name: 'Desk lamp', price: '9.50', currency: 'USD',
  storeSlug: 's', storeName: 'S', categoryId: null, availability: 'IN_STOCK', primaryImageKey: null });

async function serve(options, work) {
  const server = createApp({ jwtSecret: secret, logError: () => {}, publicEventsEnabled: false, ...options }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { return await work(async path => { const r = await fetch(`http://127.0.0.1:${server.address().port}${path}`); return { status: r.status, body: await r.json() }; }); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
// Answers the three statements of a search. The MySQL search is recognised by its text pattern.
const database = calls => ({ async execute(sql, params) {
  if (/^SELECT CAST\(s.id AS CHAR\) AS id FROM stores/.test(sql)) return [[{ id: '2' }]];
  if (sql.includes('JSON_TABLE')) { calls.push('hydrate'); return [JSON.parse(params[0]).map(item => row(item.productId))]; }
  if (sql.includes("LIKE ? ESCAPE '!'")) { calls.push('mysql'); return [[{ ...row('7'), sortValue: '2026-01-01 00:00:00.000' }]]; }
  throw new Error('Unexpected SQL');
} });
const elastic = (overrides = {}) => ({ info: async () => ({ cluster_name: 'c' }), openPointInTime: async () => ({ id: 'pit' }), closePointInTime: async () => {},
  search: async () => ({ pit_id: 'pit', hits: { total: { value: 1, relation: 'eq' }, hits: [{ _source: hit('5'), sort: hit('5').sort }] } }), ...overrides });

test('filters only narrow the candidates and are exact', () => {
  const { filter } = searchQuery('lamp', null, { filters: { categoryId: 'none', currency: 'USD', minPrice: '1.05', maxPrice: '20.00', storeIds: ['2', '3'] } }).bool;
  assert.deepEqual(filter, [{ term: { deleted: false } }, { bool: { must_not: { exists: { field: 'categoryId' } } } }, { term: { currency: 'USD' } },
    { range: { priceMinor: { gte: 105, lte: 2000 } } }, { terms: { storeId: ['2', '3'] } }]);
  assert.equal(JSON.stringify(searchQuery('lamp', null, { fuzzy: false })).includes('fuzziness'), false);
});

test('index names of a test database never match those of the shared catalogue', () => {
  const lab = indexNames('-lab');
  assert.equal(indexNames().read, 'matjari-products-read');
  assert.equal(lab.version(3), 'matjari-products-lab-v003');
  assert.equal(indexNames().pattern.test(lab.version(3)), false);
  assert.throws(() => indexNames('*'));
});

test('similar spellings are tried only when the words themselves occur nowhere', async () => {
  const asked = [];
  const engine = occurs => ({ secret, open: async () => 'pit', close: async () => {}, exists: async () => occurs,
    batch: async ({ fuzzy }) => { asked.push(fuzzy); return { pit: 'pit', hits: fuzzy ? [hit('5'), hit('6')] : [] }; } });
  const options = { q: 'lmap', limit: 1, fingerprint: 'f', after: null };
  const similar = await relevancePage(engine(false), options, null, async hits => hits.map(h => row(h.productId)));
  assert.deepEqual([similar.products.length, similar.fuzzy, asked], [1, true, [false, true]]);
  assert.equal(readRelevanceCursor(similar.nextCursor, secret, 'f').fuzzy, true);
  const none = await relevancePage(engine(true), options, null, async () => []);
  assert.deepEqual([none.products.length, none.fuzzy, none.total], [0, false, undefined]);
});

test('a total is left out as soon as MySQL refuses one candidate', async () => {
  const engine = { secret, open: async () => 'pit', close: async () => {}, batch: async () => ({ pit: 'pit', hits: [hit('5'), hit('6')], total: 2 }) };
  const options = { q: 'lamp', limit: 5, fingerprint: 'f', after: null, countable: true };
  assert.equal((await relevancePage(engine, options, null, async () => [row('5'), row('6')])).total, 2);
  assert.equal((await relevancePage(engine, options, null, async () => [row('5')])).total, undefined);
});

test('MySQL answers during an outage without a retry, and Elasticsearch again after a successful check', async () => {
  const calls = [], records = [];
  let down = false;
  const client = elastic({ info: async () => { if (down) throw new Error('down'); return { cluster_name: 'c' }; },
    openPointInTime: async () => { if (down) { calls.push('refused'); throw new Error('down'); } return { id: 'pit' }; } });
  const productSearch = createProductSearch({ client, secret, clusterName: 'c' });
  await serve({ db: database(calls), productSearch, onSearch: record => records.push(record) }, async get => {
    const ask = async (query = 'q=lamp') => (await get('/api/products?' + query)).body;
    assert.equal((await ask()).matching, 'exact'); // Not checked yet.
    await productSearch.probe();
    const ranked = await ask();
    assert.deepEqual([ranked.matching, ranked.products[0].id, ranked.total], ['ranked', '5', 1]);
    down = true;
    assert.deepEqual([(await ask()).matching, (await ask('q=lamp&sort=relevance')).matching], ['exact', 'exact']);
    assert.equal(calls.filter(call => call === 'refused').length, 1);
    down = false; await productSearch.probe();
    assert.equal((await ask()).matching, 'ranked');
    assert.equal((await ask('q=la')).matching, 'exact');
    assert.equal(Object.hasOwn(await ask(''), 'matching'), false);
  });
  assert.deepEqual(records.map(r => `${r.engine}:${r.reason}`), ['mysql:unavailable', 'elasticsearch:ready', 'mysql:unavailable', 'mysql:unavailable', 'elasticsearch:ready', 'mysql:short_text']);
  assert.equal(productSearch.status().counts.elasticsearch, 2);
});

test('another cluster or an unchecked index is never used', async () => {
  const other = createProductSearch({ client: elastic(), secret, clusterName: 'expected' });
  await other.probe();
  assert.equal(other.blocked(), 'unavailable');
  let synchronized = false;
  const behind = createProductSearch({ client: elastic(), secret, sync: { status: () => ({ synchronized }) } });
  await behind.probe();
  assert.equal(behind.blocked(), 'not_synchronized');
  synchronized = true;
  assert.equal(behind.blocked(), null);
});

test('a page cursor that Elasticsearch can no longer continue asks for a restart', async () => {
  const client = elastic({ search: async () => ({ pit_id: 'pit', hits: { total: { value: 60, relation: 'eq' }, hits: Array.from({ length: 50 }, (_, i) => ({ _source: hit(String(i + 1)), sort: hit(String(i + 1)).sort })) } }) });
  const productSearch = createProductSearch({ client, secret });
  await productSearch.probe();
  await serve({ db: database([]), productSearch }, async get => {
    const { body } = await get('/api/products?q=lamp&limit=10');
    assert.equal(body.total, 60);
    const next = '/api/products?q=lamp&limit=10&cursor=' + encodeURIComponent(body.nextCursor);
    assert.equal((await get(next)).status, 200);
    assert.equal((await get(next + 'x')).status, 400);
    client.search = async () => { throw new Error('down'); };
    assert.equal((await get(next)).status, 410);
  });
});

test('synchronisation only reads MySQL and repairs missing, changed and deleted products', async () => {
  const statements = [], written = [];
  const products = [['1', '2', 'new'], ['2', '1', 'same'], ['3', '1', 'edited']];
  const conn = { release() {}, async query(sql, params) {
    statements.push(sql.trim());
    if (/^SET SESSION TRANSACTION READ (ONLY|WRITE)$/.test(sql)) return [{}];
    if (sql.includes('MAX(id)')) return [[{ last: '9' }]];
    if (sql.includes('FROM product_search_outbox')) return [[]];
    if (sql.includes('WHERE id IN')) return [products.filter(([id]) => params[0].includes(id)).map(([id, rev, checksum]) => ({ productId: id, tenantId: '1', storeId: '2', categoryId: null,
      revision: rev, name: 'n', description: null, price: '1.00', currency: 'USD', createdAt: '2026-12-11T01:02:03.004Z', active: 1, checksum }))];
    return [params[0] === '0' ? products.map(([productId, rev, checksum]) => ({ productId, tenantId: '1', storeId: '2', revision: rev, checksum })) : []];
  } };
  const stored = [['1', '1', 'old'], ['2', '1', 'same'], ['3', '1', 'before'], ['4', '7', 'gone']].map(([productId, rev, checksum]) => ({ _id: `1:2:${productId}`, sort: [1],
    _source: { tenantId: '1', storeId: '2', productId, revision: rev.padStart(20, '0'), checksum, deleted: false } }));
  const client = { openPointInTime: async () => ({ id: 'p' }), closePointInTime: async () => {}, search: async () => ({ hits: { hits: stored } }),
    bulk: async ({ operations }) => { const docs = operations.filter((_, i) => i % 2).map(o => o.script.params.doc); written.push(...docs); return { items: docs }; },
    indices: { getAlias: async () => ({ 'matjari-products-v001': {} }), getMapping: async () => ({ i: { mappings: { _meta: { mappingVersion: 2 } } } }) } };
  const sync = createIndexSync({ db: { getConnection: async () => conn }, client });
  assert.equal(sync.status().synchronized, false);
  await sync.run();
  assert.deepEqual(written.map(doc => [doc.productId, doc.deleted, BigInt(doc.revision)]), [['1', false, 2n], ['3', false, 1n], ['4', true, 8n]]);
  assert.equal(sync.status().synchronized, true);
  assert.equal(statements[0], 'SET SESSION TRANSACTION READ ONLY');
  assert.equal(statements.at(-1), 'SET SESSION TRANSACTION READ WRITE');
  for (const sql of statements.slice(1, -1)) assert.match(sql, /^SELECT /);
  products[0][1] = '0';
  assert.equal((await reconcile(conn, client, 'x')).conflicts, 1);
});

test('after an outage the index is used again only when all of it was compared with MySQL', async () => {
  let down = false, compared = 0, duringCompare = () => {};
  const conn = { release() {}, async query(sql) {
    if (sql.startsWith('SET SESSION')) return [{}];
    if (sql.includes('MAX(id)')) return [[{ last: '9' }]];
    return [[]];
  } };
  const reach = result => async () => { if (down) throw new Error('down'); return result; };
  const client = elastic({ info: reach({ cluster_name: 'c' }), openPointInTime: reach({ id: 'p' }),
    search: async () => { compared++; duringCompare(); return { hits: { hits: [] } }; },
    indices: { getAlias: reach({ 'matjari-products-v001': {} }), getMapping: reach({ 'matjari-products-v001': { mappings: { _meta: { mappingVersion } } } }) } });
  const sync = createIndexSync({ db: { getConnection: async () => conn }, client }), productSearch = createProductSearch({ client, secret, sync });
  await productSearch.probe(); await sync.run();
  assert.deepEqual([productSearch.blocked(), compared], [null, 1]);
  await sync.run(); assert.equal(compared, 1); // Nothing new: no second comparison.
  down = true; await productSearch.probe(); await sync.run();
  assert.equal(productSearch.blocked(), 'unavailable');
  down = false; await productSearch.probe();
  assert.equal(productSearch.blocked(), 'not_synchronized');
  // Another failure in the middle of the comparison makes that comparison worthless.
  duringCompare = () => { duringCompare = () => {}; productSearch.failed(); };
  await sync.run(); await productSearch.probe();
  assert.deepEqual([productSearch.blocked(), compared], ['not_synchronized', 2]);
  await sync.run();
  assert.deepEqual([productSearch.blocked(), compared], [null, 3]);
});

test('the index position moves on only after Elasticsearch accepted the change', async () => {
  let fail = true, now = 1000;
  const asked = [];
  const conn = { release() {}, async query(sql, params) {
    if (sql.includes('MAX(id)')) return [[{ last: '0' }]];
    if (sql.includes('FROM product_search_outbox')) { asked.push(params[0]); return [[{ id: '1', productId: '9', tenantId: '1', storeId: '2', revision: '3' }]]; }
    return [[]];
  } };
  const written = [];
  const client = { openPointInTime: async () => ({ id: 'p' }), closePointInTime: async () => {}, search: async () => ({ hits: { hits: [] } }),
    bulk: async ({ operations }) => { if (fail) throw new Error('down'); written.push(operations[1].script.params.doc); return { items: [1] }; },
    indices: { getAlias: async () => ({ 'matjari-products-v001': {} }), getMapping: async () => ({ i: { mappings: { _meta: { mappingVersion: 2 } } } }) } };
  const sync = createIndexSync({ db: { getConnection: async () => conn }, client, clock: () => now });
  await sync.run();
  assert.deepEqual([sync.status().synchronized, sync.status().lastError], [false, 'Error']);
  fail = false; await sync.run();
  assert.deepEqual([written.length, written[0].deleted, sync.status().synchronized], [1, true, true]);
  await sync.run();
  assert.equal(written.length, 1); // Seen again in the overlap, but not written again.
  now += 31000;
  assert.equal(sync.status().synchronized, false);
});

test('search measurements keep no private text and no identity', () => {
  const options = { q: 'Desk  Lamp', categoryId: null, storeCategoryId: '3', stock: null, currency: 'USD', minPrice: '1.00', maxPrice: null, after: null, sort: 'newest' };
  const seen = { engine: 'elasticsearch', reason: 'ready', outcome: 'ok', status: 200, durationMs: 1.234, products: [{}] };
  const record = searchRecord(options, null, seen);
  assert.deepEqual([record.term, record.filters, record.results, record.zeroResults], ['desk lamp', ['category', 'currency', 'price'], 1, false]);
  for (const q of ['me@example.com', 'call 0599123456', 'x'.repeat(41)]) assert.equal('term' in searchRecord({ ...options, q }, null, seen), false);
  assert.equal('term' in searchRecord(options, null, { ...seen, products: [] }), false);
  assert.equal('term' in searchRecord(options, null, { ...seen, fuzzy: true }), false);
});

test('measurements wait during an outage and are sent once, with their own time', async () => {
  let down = true, sampledAt = 'a', now = Date.parse('2026-12-11T00:00:00Z');
  const sent = [];
  const client = { cluster: { health: async () => { throw new Error('down'); } }, nodes: { stats: async () => {} },
    indices: { putIndexTemplate: async () => { if (down) throw new Error('down'); }, exists: async () => false, create: async () => {}, refresh: async () => {} },
    deleteByQuery: async () => {}, bulk: async ({ operations }) => { sent.push(...operations.filter((_, i) => i % 2)); return {}; } };
  const db = { getConnection: async () => ({ release() {}, query: async () => [[]] }) };
  const metrics = createMetricsExport({ client, db, monitoring: { summary: () => ({ sampledAt, api: { requestsPerSecond: 2, errorRate: null }, database: { available: false } }) }, clock: () => now });
  await metrics.run();
  sampledAt = '2026-12-11T00:00:05.000Z';
  metrics.search({ engine: 'mysql', outcome: 'ok', zeroResults: true });
  await metrics.run();
  assert.deepEqual([sent.length, metrics.status().waiting], [0, 2]);
  down = false; now += 60000;
  await metrics.run(); await metrics.run();
  assert.equal(sent.length, 2);
  assert.deepEqual([sent[0].zero, sent[0].failed, sent[0]['@timestamp']], [1, 0, '2026-12-11T00:00:00.000Z']);
  assert.deepEqual([sent[1]['@timestamp'], sent[1].api, sent[1].elasticsearch, sent[1].redis], [sampledAt, { requestsPerSecond: 2 }, { state: 'down', up: 0 }, { state: 'disabled' }]);
});

test('a server that accepts a connection and stays silent cannot hold a search', async () => {
  const start = performance.now();
  await assert.rejects(within(() => new Promise(() => {}), 40), /in time/);
  assert.ok(performance.now() - start < 1000);
  assert.equal(await within(async limit => limit.requestTimeout, 40), 40);
});
