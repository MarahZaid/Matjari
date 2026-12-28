import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { bulkOperations, revisionScript, searchQuery } from '../src/search/index.js';
import { document } from '../src/search/projection.js';
import { readRelevanceCursor, relevancePage, SearchUnavailable } from '../src/search/relevance.js';
import { claim, deliver, settle } from '../src/search/worker.js';
import { localDbConfig } from '../src/search/local-config.js';

const tenantId = '9007199254740993';
const storeId = '9007199254740995';
const productId = '18446744073709551615';
const price = '99999999999.99';
const secret = 'catalogue-search-test'.repeat(2);
const data = { tenantId, storeId, productId, revision: '1', categoryId: null,
  name: 'قهوة Café', description: null, price, currency: 'USD', createdAt: '2026-12-11T01:02:03.004Z' };
const payload = document(data);
const event = (overrides = {}) => ({ id: productId, ...data, eventType: 'upsert', payloadVersion: 1,
  payload, attemptCount: 0, leaseToken: Buffer.alloc(16), ...overrides });
const hit = (id, override = {}) => ({
  tenantId, storeId, productId: id, revision: payload.revision, sort: [1, id.padStart(20, '0'), 0], ...override,
});
const row = id => ({ tenantId, storeId, id, searchRevision: '1', name: 'Café',
  price, currency: 'USD', storeSlug: 'catalogue', storeName: 'Test',
  categoryId: null, availability: 'OUT_OF_STOCK', primaryImageKey: null });

test('projection preserves maximum ID, exact cents and nonprivate fields', () => {
  assert.equal(payload.productId, productId);
  assert.equal(payload.price, price);
  assert.equal(payload.priceMinor, 9999999999999);
  assert.equal(payload.revision, '00000000000000000001');
  assert.equal(payload.name, data.name);
  assert.throws(() => document({ ...data, productId: Number(productId) }));
  assert.throws(() => localDbConfig({ DB_HOST: '127.0.0.1', DB_NAME: 'matjari_shared' }));
  assert.deepEqual(searchQuery('قهوة', { tenantId, storeId }).bool.filter, [
    { term: { deleted: false } }, { term: { tenantId } }, { term: { storeId } },
  ]);
  assert.equal(searchQuery('قهوة').bool.should.length, 3);
  assert.equal(searchQuery('قه').bool.should.length, 2);
  assert.equal(searchQuery('قهوة Coffee').bool.should.at(-1).multi_match.max_expansions, 20);
});

test('revision-aware bulk operations preserve tombstones against delayed duplicate upserts', () => {
  // Emulates the script's comparison. The live runner exercises actual Painless execution.
  const tombstone = document({ ...data, revision: '2' }, true);
  const operations = bulkOperations('test-index', [payload, tombstone, payload, tombstone]);
  assert.match(revisionScript, /compareTo\(params.doc.revision\) < 0/);
  assert.match(revisionScript, /ctx.op = 'noop'/);
  let stored;
  for (let i = 0; i < operations.length; i += 2) {
    assert.equal(operations[i].update._id, `${tenantId}:${storeId}:${productId}`);
    const { scripted_upsert, script: { params: { doc } } } = operations[i + 1];
    assert.equal(scripted_upsert, true);
    if (!stored || stored.revision < doc.revision) stored = doc;
  }
  assert.deepEqual(stored, tombstone);
  assert.equal(stored.name, undefined);
});

test('claim reclaims expired leases in a committed short transaction with exact row IDs', async () => {
  const calls = [];
  const conn = {
    beginTransaction: async () => calls.push('begin'),
    commit: async () => calls.push('commit'),
    release: () => calls.push('release'),
    async execute(sql, params) {
      calls.push(sql);
      if (sql.startsWith('SELECT')) {
        assert.match(sql, /lease_expires_at <= UTC_TIMESTAMP\(3\).*FOR UPDATE SKIP LOCKED/s);
        assert.deepEqual(params, [tenantId, 1]);
        return [[event()]];
      }
      assert.deepEqual(params.slice(1), [productId]);
      assert.equal(params[0].length, 16);
      return [{ affectedRows: 1 }];
    },
  };
  const [claimed] = await claim({ getConnection: async () => conn }, 1, tenantId);
  assert.notDeepEqual(claimed.leaseToken, event().leaseToken);
  assert.deepEqual(calls.map(value => value.split(' ')[0]), ['begin', 'SELECT', 'UPDATE', 'commit', 'release']);
  const db = { execute: async (sql, params) => {
    assert.match(sql, /lease_token = \? AND lease_expires_at > UTC_TIMESTAMP\(3\)/);
    assert.deepEqual(params, [productId, event().leaseToken]);
    return [{ affectedRows: 0 }];
  } };
  assert.equal(await settle(db, event(), { success: true }), 'lease_lost');
});

test('bulk delivery settles per item and leaves transport outages retryable', async () => {
  const updates = [];
  const db = { execute: async (_sql, params) => { updates.push(params); return [{ affectedRows: 1 }]; } };
  const events = [event(), event({ id: '81' }), event({ id: '82' }), event({ id: '83', payloadVersion: 2 })];
  const client = { bulk: async request => {
    assert.equal(request.operations.length, 6);
    assert.equal(request.require_alias, true);
    return { items: [200, 429, 400].map(status => ({ update: { status } })) };
  } };
  assert.deepEqual(await deliver(db, client, events), { states: { delivered: 1, pending: 1, dead: 2 }, outage: false });
  assert.ok(updates.some(values => values[2] === 'bulk_429'));
  updates.length = 0;
  assert.deepEqual(await deliver(db, { bulk: async () => { throw new Error('down'); } }, [event({ attemptCount: 11 })]),
    { states: { pending: 1 }, outage: true });
  assert.deepEqual(updates[0].slice(0, 3), ['pending', 11, 'bulk_unavailable']);
});

test('cursor consumes stale candidates and preserves unconsumed lookahead without crossing scope', async () => {
  const calls = [];
  const source = [hit('1'), hit('2', { storeId: '9' }), hit('3'), hit('4'), hit('5')];
  const engine = { secret, open: async () => 'pit', close: async id => calls.push(id),
    batch: async ({ after }) => ({ pit: 'pit2', hits: source.filter(item => !after || item.sort[1] > after[1]) }) };
  const options = { q: 'Coffee', limit: 1, fingerprint: 'scope', after: null };
  const hydrate = async () => [row('3'), row('4')];
  const first = await relevancePage(engine, options, null, hydrate);
  assert.deepEqual(first.products.map(product => product.id), ['3']);
  assert.equal(readRelevanceCursor(first.nextCursor, secret, 'other'), null);
  assert.equal(readRelevanceCursor(first.nextCursor, 'wrong', 'scope'), null);
  const after = readRelevanceCursor(first.nextCursor, secret, 'scope');
  assert.deepEqual(after.after, hit('3').sort);
  const second = await relevancePage(engine, { ...options, after }, null, hydrate);
  assert.deepEqual(second.products.map(product => product.id), ['4']);
  assert.equal(second.nextCursor, null);
  assert.deepEqual(calls, ['pit2']);
});

test('candidate budget produces a continuation for an empty result and search outage fails explicitly', async () => {
  let count = 0;
  const engine = { secret, open: async () => 'pit', close: async () => {},
    batch: async () => ({ pit: 'pit', hits: Array.from({ length: 50 }, () => hit(String(++count))) }) };
  const options = { q: 'x', limit: 20, fingerprint: 'f', after: null };
  const result = await relevancePage(engine, options, null, async () => []);
  assert.equal(count, 200);
  assert.equal(result.products.length, 0);
  assert.ok(result.nextCursor);
  await assert.rejects(relevancePage({ ...engine, open: async () => { throw new Error('down'); } }, options, null,
    () => assert.fail('hydrated during outage')), error => error instanceof SearchUnavailable && error.status === 503);
  await assert.rejects(relevancePage({ ...engine, batch: async () => { throw { meta: { statusCode: 404 } }; } },
    { ...options, after: { pit: 'expired' } }, null, () => assert.fail('hydrated expired PIT')),
  error => error instanceof SearchUnavailable && error.status === 410);
});

test('HTTP relevance search binds scope, revision, and live filters in authoritative MySQL', async () => {
  let checked = 0;
  const db = { async execute(sql, params) {
    if (sql.startsWith('INSERT INTO events')) { assert.equal(params[2],'search'); return [{affectedRows:1}]; }
    if (sql.startsWith('SELECT CAST(s.tenant_id')) return [[{ tenantId, storeId }]];
    checked++;
    assert.match(sql, /t.status = 'active'/);
    assert.match(sql, /s.status = 'active'/);
    assert.match(sql, /p.active = 1/);
    assert.match(sql, /p.search_revision = CAST\(candidate.revision AS UNSIGNED\)/);
    assert.match(sql, /p.tenant_id = CAST\(candidate.tenantId AS UNSIGNED\)/);
    assert.match(sql, /p.store_id = CAST\(candidate.storeId AS UNSIGNED\)/);
    assert.deepEqual(params.slice(0, 3), ['catalogue', tenantId, storeId]);
    assert.deepEqual(JSON.parse(params[3]).map(item => item.productId), ['1', productId]);
    assert.deepEqual(params.slice(4), ['OUT_OF_STOCK', 'USD', price]);
    assert.doesNotMatch(sql, /image_data/);
    return [[row(productId)]];
  } };
  const productSearch = { secret, open: async () => 'pit', close: async () => {},
    batch: async ({ store }) => {
      assert.deepEqual(store, { tenantId, storeId });
      return { pit: 'pit', hits: [hit('1'), hit(productId)] };
    } };
  const server = createApp({ db, jwtSecret: secret, productSearch }).listen(0, '127.0.0.1');
  try {
    await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/stores/catalogue/products?q=Cafe&sort=relevance&availability=OUT_OF_STOCK&currency=USD&minPrice=${price}`);
    assert.equal(response.status, 200);
    const { products, nextCursor } = await response.json();
    assert.equal(checked, 1);
    assert.equal(nextCursor, null);
    assert.deepEqual(products.map(product => [product.id, product.price, product.availability]), [[productId, price, 'OUT_OF_STOCK']]);
    assert.equal(Object.hasOwn(products[0], 'searchRevision'), false);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
