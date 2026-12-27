import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';

const secret = 'seller-inventory-test-secret'.repeat(2);
const actor = '9007199254740993';
const tenant = '9007199254740995';
const store = '9007199254740997';
const product = '18446744073709551615';
const storePath = `/api/tenants/${tenant}/stores/${store}`;
const listPath = `${storePath}/inventory`;
const itemPath = `${storePath}/products/${product}/inventory`;
const token = jwt.sign({}, secret, { subject: actor, expiresIn: '1h' });
const productRow = { scopedStoreId: store, id: product, name: 'Tea', sku: 'TEA', active: 1 };
const step = (pattern, params, rows) => ({ pattern, params, rows });
const auth = (status = 'active', platformRole = 'customer') =>
  step(/^SELECT id, full_name .* FROM users WHERE id = \?$/, [actor], [{ id: actor, status, platformRole }]);
const member = (rows = [{ role: 'seller', status: 'active' }]) =>
  step(/FROM tenant_memberships m JOIN tenants t .* WHERE m.tenant_id = \? AND m.user_id = \?$/, [tenant, actor], rows);
const storeJoin = "FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id AND t.status = 'active' JOIN users u ON u.id = m.user_id AND u.status = 'active' LEFT JOIN stores s ON s.tenant_id = m.tenant_id AND s.id = ?";
const membershipWhere = 'WHERE m.tenant_id = ? AND m.user_id = ?';
// Lists also carry the first image; the lookup of one product does not.
const listImage = ", s.status AS storeStatus, (SELECT CONCAT(m.id, ':', LEFT(DATE_FORMAT(m.updated_at, '%Y%m%d%H%i%s%f'), 17)) FROM product_media m WHERE m.tenant_id = p.tenant_id AND m.store_id = p.store_id AND m.product_id = p.id ORDER BY m.position LIMIT 1) AS primaryImageKey";
const inventoryQuery = (condition, image = listImage) => `SELECT s.id AS scopedStoreId, CAST(p.id AS CHAR) AS id, p.sku, p.name, p.active, i.quantity_on_hand AS quantityOnHand, i.reserved_quantity AS reservedQuantity${image} ${storeJoin} LEFT JOIN (products p LEFT JOIN inventory i ON i.tenant_id = p.tenant_id AND i.store_id = p.store_id AND i.product_id = p.id) ON p.tenant_id = s.tenant_id AND p.store_id = s.id ${condition}${membershipWhere} ORDER BY p.id ASC LIMIT ?`;
const historyQuery = (cursor = '') => `SELECT s.id AS scopedStoreId, p.id AS scopedProductId, CAST(im.id AS CHAR) AS id, CAST(im.actor_user_id AS CHAR) AS actorUserId, im.movement_type AS movementType, CAST(im.quantity_delta AS CHAR) AS quantityDelta, im.note, im.created_at AS createdAt ${storeJoin} LEFT JOIN products p ON p.tenant_id = s.tenant_id AND p.store_id = s.id AND p.id = CAST(? AS UNSIGNED) LEFT JOIN inventory_movements im ON im.tenant_id = p.tenant_id AND im.store_id = p.store_id AND im.product_id = p.id ${cursor}${membershipWhere} ORDER BY im.id DESC LIMIT ?`;
const listed = (entry, primaryImage = null) => ({ ...entry, product: { ...entry.product, primaryImage } });
const item = (onHand, reserved, stockStatus, row = productRow) => ({
  product: { id: row.id, tenantId: tenant, storeId: store, name: row.name, sku: row.sku, active: Boolean(row.active) },
  inventory: onHand == null ? null : {
    quantityOnHand: onHand, reservedQuantity: reserved, availableQuantity: onHand - reserved,
  },
  stockStatus,
});

async function run(options = {}) {
  const requests = options.requests ?? [options];
  const reads = options.reads ?? [auth(), member()];
  const transactions = options.transactions ?? [];
  const problems = [];
  const events = [];
  let acquired = 0;
  async function execute(queue, statement, params) {
    const expectedQuery = queue.shift();
    try {
      assert.ok(expectedQuery, `Unexpected SQL: ${statement}`);
      const normalized = statement.replace(/\s+/g, ' ').trim();
      if (typeof expectedQuery.pattern === 'string') assert.equal(normalized, expectedQuery.pattern);
      else assert.match(normalized, expectedQuery.pattern);
      assert.deepEqual(params, expectedQuery.params);
    } catch (error) {
      problems.push(error);
      throw error;
    }
    if (expectedQuery.rows instanceof Error) throw expectedQuery.rows;
    return [expectedQuery.rows];
  }
  const db = {
    execute: (statement, params) => execute(reads, statement, params),
    async getConnection() {
      const index = acquired++;
      const transaction = transactions[index];
      if (!transaction) {
        const error = new Error('Unexpected transaction');
        problems.push(error);
        throw error;
      }
      return {
        beginTransaction: async () => { events.push([index, 'begin']); },
        execute: async (statement, params) => {
          await transaction.beforeExecute?.(statement);
          return execute(transaction.steps, statement, params);
        },
        commit: async () => {
          events.push([index, 'commit']);
          await transaction.beforeCommit?.();
          if (transaction.commitError) throw transaction.commitError;
        },
        rollback: async () => {
          events.push([index, 'rollback']);
          if (transaction.rollbackError) throw transaction.rollbackError;
        },
        release: () => { events.push([index, 'release']); },
      };
    },
  };
  const server = createApp({ db, jwtSecret: secret }).listen(0, '127.0.0.1');
  try {
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    async function send({ url = listPath, status = 200, expected, jwtToken = token, method = 'GET', body, keys }) {
      const target = `http://127.0.0.1:${server.address().port}${url}`;
      const bytes = body === undefined ? undefined : JSON.stringify(body);
      const headers = {
        ...(jwtToken ? { authorization: `Bearer ${jwtToken}` } : {}),
        ...(keys !== undefined ? { 'idempotency-key': keys } : {}),
        ...(bytes === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(bytes) }),
      };
      // node:http sends array-valued headers as distinct raw lines.
      const response = await new Promise((resolve, reject) => {
        const request = httpRequest(target, { method, headers }, incoming => {
          const chunks = [];
          incoming.on('data', chunk => chunks.push(chunk));
          incoming.on('end', () => resolve({ status: incoming.statusCode, body: JSON.parse(Buffer.concat(chunks)) }));
          incoming.on('error', reject);
        });
        request.on('error', reject);
        request.end(bytes);
      });
      assert.equal(response.status, status);
      if (expected !== undefined) assert.deepEqual(response.body, expected);
      else assert.equal(typeof response.body.error, 'string');
    }
    if (options.schedule) await options.schedule(send);
    else for (const request of requests) await send(request);
    assert.deepEqual(problems, []);
    assert.deepEqual(reads, []);
    assert.equal(acquired, transactions.length);
    transactions.forEach((tx, index) => {
      assert.deepEqual(tx.steps, []);
      assert.deepEqual(events.filter(([owner]) => owner === index).map(([, event]) => event),
        ['begin', ...(tx.commitError ? ['commit', 'rollback'] : tx.end ?? ['commit']), 'release']);
    });
    options.after?.(events);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('seller lists all stock bands from available quantity without reading BLOBs', () => {
  const balances = [[2, 2, 'OUT'], [3, 2, 'LOW'], [12, 2, 'LOW'], [13, 2, 'IN'], [null, null, 'UNKNOWN']];
  const rows = balances.map(([quantityOnHand, reservedQuantity], index) => ({
    ...productRow, id: String(BigInt(product) - 4n + BigInt(index)),
    active: index % 2, quantityOnHand, reservedQuantity, storeStatus: 'active',
    primaryImageKey: index < 2 ? '77:5' : null,
  }));
  return run({
    reads: [auth(), member(), step(inventoryQuery(''), [store, tenant, actor, 21], rows)],
    expected: { items: rows.map((row, i) => listed(item(...balances[i], row), [
      { id: '77', url: `/api/tenants/${tenant}/stores/${store}/products/${row.id}/media/77?v=5` },
      { id: '77', url: `/api/products/${row.id}/media/77?v=5` }][i])), nextCursor: null },
  });
});

for (const [filter, predicate] of [
  ['OUT', '(i.quantity_on_hand - i.reserved_quantity) = 0'],
  ['LOW', '(i.quantity_on_hand - i.reserved_quantity) BETWEEN 1 AND 10'],
  ['IN', '(i.quantity_on_hand - i.reserved_quantity) > 10'],
  ['UNKNOWN', 'i.product_id IS NULL'],
]) {
  test(`list supports scoped ${filter} filtering with an exclusive cursor and an empty page`, () => run({
    url: `${listPath}?stockStatus=${filter}&cursor=${product}&limit=100`,
    reads: [auth(), member(), step(inventoryQuery(`AND p.id > CAST(? AS UNSIGNED) AND ${predicate} `),
      [store, product, tenant, actor, 101], [{ scopedStoreId: store, id: null }])],
    expected: { items: [], nextCursor: null },
  }));
}

test('inventory lookahead returns the last emitted numeric-ID position as an exact string', () => {
  const first = { ...productRow, id: String(BigInt(product) - 1n), quantityOnHand: 4294967295, reservedQuantity: 1 };
  return run({
    url: `${listPath}?limit=1`,
    reads: [auth(), member(), step(inventoryQuery(''), [store, tenant, actor, 2], [first, productRow])],
    expected: { items: [listed(item(4294967295, 1, 'IN', first))], nextCursor: first.id },
  });
});

for (const [onHand, reserved, status] of [[9, 3, 'LOW'], [null, null, 'UNKNOWN']]) {
  test(`owner inventory detail reports ${status}, including legacy missing inventory`, () => run({
    url: itemPath,
    reads: [auth(), member([{ role: 'owner', status: 'active' }]),
      step(inventoryQuery('AND p.id = CAST(? AS UNSIGNED) ', ''), [store, product, tenant, actor, 1],
        [{ ...productRow, quantityOnHand: onHand, reservedQuantity: reserved }])],
    expected: item(onHand, reserved, status),
  }));
}

const movement = { scopedStoreId: store, scopedProductId: product, id: '18446744073709551614',
  actorUserId: '9007199254740999', movementType: 'adjustment', quantityDelta: '-4294967295',
  note: 'Damaged stock counted', createdAt: '2026-12-10T17:00:00.123Z' };

test('movement history keeps notes visible and returns numeric deltas and exact cursor IDs', () => run({
  url: `${itemPath}/movements?limit=1&cursor=${product}`,
  reads: [auth(), member(), step(historyQuery('AND im.id < CAST(? AS UNSIGNED) '),
    [store, product, product, tenant, actor, 2], [movement, { ...movement, id: '9007199254741000' }])],
  expected: { movements: [{ id: movement.id, productId: product, actorUserId: movement.actorUserId,
    movementType: 'adjustment', quantityDelta: -4294967295, note: movement.note, createdAt: movement.createdAt }],
  nextCursor: movement.id },
}));

test('existing product without movements has an empty history, and opening stock note is preserved when present', async () => {
  await run({
    url: `${itemPath}/movements`,
    reads: [auth(), member(), step(historyQuery(), [store, product, tenant, actor, 21],
      [{ scopedStoreId: store, scopedProductId: product, id: null }])],
    expected: { movements: [], nextCursor: null },
  });
  await run({
    url: `${itemPath}/movements`,
    reads: [auth(), member(), step(historyQuery(), [store, product, tenant, actor, 21],
      [{ ...movement, actorUserId: null, note: 'Initial stock', movementType: 'restock', quantityDelta: '5' }])],
    expected: { movements: [{ id: movement.id, productId: product, actorUserId: null,
      movementType: 'restock', quantityDelta: 5, note: 'Initial stock', createdAt: movement.createdAt }], nextCursor: null },
  });
});

test('history does not round an out-of-domain unsafe stored delta', () => run({
  url: `${itemPath}/movements`, status: 500,
  reads: [auth(), member(), step(historyQuery(), [store, product, tenant, actor, 21],
    [{ ...movement, quantityDelta: '9007199254740993' }])],
}));

for (const [label, url, query, parameters, sentinel, expected] of [
  ['store outside tenant', listPath, inventoryQuery(''), [store, tenant, actor, 21], { scopedStoreId: null, id: null }, 'Store not found'],
  ['product outside store', itemPath, inventoryQuery('AND p.id = CAST(? AS UNSIGNED) ', ''), [store, product, tenant, actor, 1],
    { scopedStoreId: store, id: null }, 'Product not found'],
  ['history outside store', `${itemPath}/movements`, historyQuery(), [store, product, tenant, actor, 21],
    { scopedStoreId: store, scopedProductId: null, id: null }, 'Product not found'],
]) {
  test(`rejects ${label} with no foreign rows in the response`, () => run({
    url, status: 404, expected: { error: expected }, reads: [auth(), member(), step(query, parameters, [sentinel])],
  }));
}

for (const [label, setup] of [
  ['missing JWT', { jwtToken: null, reads: [], status: 401 }],
  ['disabled user', { reads: [auth('disabled')], status: 401 }],
  ['non-member platform admin', { reads: [auth('active', 'platform_admin'), member([])], status: 403 }],
  ['suspended tenant', { reads: [auth(), member([{ role: 'seller', status: 'suspended' }])], status: 403 }],
  ['membership revoked before data query', {
    reads: [auth(), member(), step(inventoryQuery(''), [store, tenant, actor, 21], [])], status: 403,
  }],
]) test(`inventory authorization rejects ${label}`, () => run(setup));

test('invalid or duplicate cursor, page size, and status parameters are rejected', async () => {
  for (const [path, query] of [
    [listPath, 'cursor=0'], [listPath, 'cursor=18446744073709551616'], [listPath, 'limit=101'],
    [listPath, 'limit=1&limit=2'], [listPath, 'stockStatus=low'], [listPath, 'stockStatus=IN&stockStatus=OUT'],
    [`${itemPath}/movements`, 'cursor=-1'], [`${itemPath}/movements`, 'stockStatus=OUT'],
  ]) await run({ url: `${path}?${query}`, status: 400 });
});

test('overflow route IDs are rejected before scope queries', () => run({
  url: itemPath.replace(product, '18446744073709551616'), status: 400, reads: [auth()],
}));

const key = 'adjustment_1';
const post = (body = { quantityDelta: 5 }, fields = {}) => ({
  url: `${itemPath}/adjustments`, method: 'POST', keys: key, body, status: 201, ...fields,
});
const error = (code, sqlMessage) => Object.assign(new Error(code), { code, sqlMessage });
const scope = { tenant, store, actor, product };
const scopeKey = s => [s.tenant, s.store, s.product];
const requestKey = (s, inputKey = key) => [s.tenant, s.store, s.actor, Buffer.from(inputKey)];
const fingerprint = (id, delta, note) =>
  createHash('sha256').update(JSON.stringify(['inventory-adjustment-v1', id, delta, note])).digest();
const sellerLock = (s = scope, members = [{ role: 'seller' }]) => [
  step('SELECT status FROM users WHERE id = ? FOR UPDATE', [s.actor], [{ status: 'active' }]),
  step('SELECT status FROM tenants WHERE id = ? FOR UPDATE', [s.tenant], [{ status: 'active' }]),
  step('SELECT role FROM tenant_memberships WHERE tenant_id = ? AND user_id = ? FOR UPDATE', [s.tenant, s.actor], members),
];
const storeLock = (s = scope, stores = [{ currency: 'USD', status: 'suspended' }]) =>
  step('SELECT currency FROM stores WHERE tenant_id = ? AND id = ? FOR UPDATE', [s.tenant, s.store], stores);
const productLock = (s = scope, products = [{ id: s.product }]) => step(
  /^SELECT CAST\(p.id AS CHAR\).*FROM products p WHERE tenant_id = \? AND store_id = \? AND id = \? FOR UPDATE$/,
  scopeKey(s), products,
);
const stock = (onHand, reserved) => ({ quantityOnHand: onHand, reservedQuantity: reserved });
const lock = (balance = stock(10, 2), s = scope) => [
  ...sellerLock(s), storeLock(s), productLock(s),
  step('SELECT quantity_on_hand AS quantityOnHand, reserved_quantity AS reservedQuantity FROM inventory WHERE tenant_id = ? AND store_id = ? AND product_id = ? FOR UPDATE',
    scopeKey(s), balance === null ? [] : [balance]),
];
const lookup = (receipt = [], s = scope, inputKey = key) => step(
  'SELECT request_fingerprint AS requestFingerprint, response_body AS responseBody FROM inventory_adjustment_requests WHERE tenant_id = ? AND store_id = ? AND actor_user_id = ? AND idempotency_key = ? FOR UPDATE',
  requestKey(s, inputKey), receipt,
);
function committed(onHand = 10, reserved = 2, delta = 5, note = null, s = scope) {
  const next = onHand + delta;
  return {
    inventory: { quantityOnHand: next, reservedQuantity: reserved, availableQuantity: next - reserved },
    movement: { id: movement.id, productId: s.product, actorUserId: s.actor,
      movementType: delta > 0 ? 'restock' : 'adjustment', quantityDelta: delta, note, createdAt: movement.createdAt },
  };
}
function writes({ onHand = 10, reserved = 2, delta = 5, note = null, s = scope, inputKey = key } = {}) {
  const body = committed(onHand, reserved, delta, note, s);
  const next = onHand + delta;
  return [
    step('UPDATE inventory SET quantity_on_hand = ? WHERE tenant_id = ? AND store_id = ? AND product_id = ? AND quantity_on_hand = ? AND reserved_quantity <= ?',
      [next, ...scopeKey(s), onHand, next], { affectedRows: 1 }),
    step('INSERT INTO inventory_movements (tenant_id, store_id, product_id, actor_user_id, movement_type, quantity_delta, note) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [...scopeKey(s), s.actor, body.movement.movementType, delta, note], { affectedRows: 1 }),
    step('SELECT CAST(im.id AS CHAR) AS id, CAST(im.actor_user_id AS CHAR) AS actorUserId, im.movement_type AS movementType, CAST(im.quantity_delta AS CHAR) AS quantityDelta, im.note, im.created_at AS createdAt FROM inventory_movements im WHERE im.tenant_id = ? AND im.store_id = ? AND im.product_id = ? AND im.id = LAST_INSERT_ID()',
      scopeKey(s), [{ ...body.movement, quantityDelta: String(delta) }]),
    step('INSERT INTO audit_logs (actor_user_id, tenant_id, entity_type, entity_id, action, details) VALUES (?, ?, ?, ?, ?, ?)',
      [s.actor, s.tenant, 'product', s.product, 'inventory_adjusted', JSON.stringify({
        storeId: s.store, movementId: movement.id, quantityDelta: delta, beforeOnHand: onHand, afterOnHand: next,
      })], { affectedRows: 1 }),
    step('INSERT INTO inventory_adjustment_requests (tenant_id, store_id, actor_user_id, idempotency_key, product_id, request_fingerprint, response_body) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [...requestKey(s, inputKey), s.product, fingerprint(s.product, delta, note), JSON.stringify(body)], { affectedRows: 1 }),
  ];
}
const saved = (body = committed(), hash = fingerprint(product, 5, null)) =>
  [{ requestFingerprint: hash, responseBody: body }];

for (const [label, onHand, reserved, delta, note, input] of [
  ['restock without note', 10, 2, 5, null, undefined],
  ['reduction ends exactly at reserved floor', 10, 2, -8, 'Damaged unit tally', '  Damaged unit tally  '],
  ['restock reaches maximum unsigned balance', 0, 0, 4294967295, null, '  '],
  ['full-range reduction reaches zero', 4294967295, 0, -4294967295, 'Recount', 'Recount'],
]) {
  test(`adjustment commits ${label} with movement, audit, and replay record`, () => run({
    ...post(input === undefined ? { quantityDelta: delta } : { quantityDelta: delta, note: input }),
    expected: committed(onHand, reserved, delta, note),
    transactions: [{ steps: [...lock(stock(onHand, reserved)), lookup(), ...writes({ onHand, reserved, delta, note })] }],
  }));
}

test('missing, joined, duplicate, or invalid idempotency headers reject before transaction', async () => {
  for (const keys of [undefined, '', 'key,key', ['key', 'key'], 'two words', 'é', 'a'.repeat(129)]) {
    await run({ ...post(undefined, { keys, status: 400 }), expected: { error: 'A single valid Idempotency-Key is required' } });
  }
});

test('invalid deltas, invalid or overlong notes, and missing reduction notes reject before transaction', async () => {
  const bodies = [
    {}, [], { quantityDelta: 0 }, { quantityDelta: 0.5 }, { quantityDelta: '1' },
    { quantityDelta: 4294967296 }, { quantityDelta: -4294967296 }, { quantityDelta: -1 },
    { quantityDelta: -1, note: '  ' }, { quantityDelta: 1, note: null },
    { quantityDelta: 1, note: 2 }, { quantityDelta: 1, note: 'x'.repeat(501) },
    { quantityDelta: 1, note: '\ud800' }, { quantityDelta: 1, reservedQuantity: 0 },
  ];
  for (const body of bodies) {
    await run({ ...post(body, { status: 400 }), expected: { error: 'Invalid stock delta or adjustment note' } });
  }
});

for (const [label, balance, delta] of [
  ['inventory is missing', null, 5], ['maximum exceeded', stock(4294967295, 0), 1],
  ['negative on-hand', stock(1, 0), -2], ['reserved floor would be crossed', stock(10, 8), -3],
]) {
  test(`adjustment rejects when ${label}`, () => run({
    ...post({ quantityDelta: delta, note: 'Recount' }, { status: 409 }),
    transactions: [{ steps: [...lock(balance), lookup()], end: ['rollback'] }],
  }));
}

test('transaction rechecks revoked authorization before locking store or receipt', () => run({
  ...post(undefined, { status: 403 }),
  transactions: [{ steps: sellerLock(scope, []), end: ['rollback'] }],
}));

test('store and product scope must be valid before inventory is read', async () => {
  for (const steps of [
    [...sellerLock(), storeLock(scope, [])],
    [...sellerLock(), storeLock(), productLock(scope, [])],
  ]) await run({ ...post(undefined, { status: 404 }), transactions: [{ steps, end: ['rollback'] }] });
});

test('matching normalized key replays original result despite later balance changes', () => {
  const body = committed(10, 2, -4, 'Cycle count');
  return run({
    ...post({ quantityDelta: -4, note: '  Cycle count  ' }), expected: body,
    transactions: [{ steps: [...lock(stock(2, 2)), lookup(saved(JSON.stringify(body),
      fingerprint(product, -4, 'Cycle count')))] }],
  });
});

for (const [label, hash] of [
  ['different delta', fingerprint(product, 6, null)],
  ['different product', fingerprint('9007199254740999', 5, null)],
]) {
  test(`same scoped key with ${label} returns conflict`, () => run({
    ...post(undefined, { status: 409 }),
    transactions: [{ steps: [...lock(), lookup(saved(committed(), hash))], end: ['rollback'] }],
  }));
}

test('the same key in an independent actor, tenant and store namespace is a new adjustment', () => {
  const other = { actor: '42', tenant: '43', store: '44', product };
  const otherToken = jwt.sign({}, secret, { subject: other.actor });
  const otherPath = `/api/tenants/${other.tenant}/stores/${other.store}/products/${other.product}/inventory/adjustments`;
  return run({
    reads: [auth(), member(),
      step(/^SELECT id, full_name .* FROM users WHERE id = \?$/, [other.actor], [{ id: other.actor, status: 'active' }]),
      step(/FROM tenant_memberships m JOIN tenants t .* WHERE m.tenant_id = \? AND m.user_id = \?$/,
        [other.tenant, other.actor], [{ role: 'owner', status: 'active' }])],
    requests: [post(undefined, { expected: committed() }),
      post(undefined, { url: otherPath, jwtToken: otherToken, expected: committed(10, 2, 5, null, other) })],
    transactions: [
      { steps: [...lock(), lookup(), ...writes()] },
      { steps: [...lock(stock(10, 2), other), lookup([], other), ...writes({ s: other })] },
    ],
  });
});

const duplicate = () => error('ER_DUP_ENTRY', "Duplicate entry '...' for key 'inventory_adjustment_requests.PRIMARY'");
function collision(result = duplicate()) {
  const steps = writes();
  steps.at(-1).rows = result;
  return [...lock(), lookup(), ...steps];
}

test('receipt primary-key conflict rolls back before fresh authorized replay', () => run({
  ...post(undefined, { expected: committed() }),
  transactions: [
    { steps: collision(), end: ['rollback'] },
    { steps: [...lock(stock(16, 2)), lookup(saved())] },
  ],
  after: events => assert.ok(events.findIndex(e => e[0] === 0 && e[1] === 'release')
    < events.findIndex(e => e[0] === 1 && e[1] === 'begin')),
}));

test('receipt conflict recovery cannot bypass revoked membership', () => run({
  ...post(undefined, { status: 403 }),
  transactions: [{ steps: collision(), end: ['rollback'] },
    { steps: sellerLock(scope, []), end: ['rollback'] }],
}));

test('receipt conflict cannot replay when losing rollback fails', () => run({
  ...post(undefined, { status: 500 }),
  transactions: [{ steps: collision(), rollbackError: error('ER_QUERY_INTERRUPTED'), end: ['rollback', 'rollback'] }],
}));

test('receipt conflict without a winning row never applies stock on the recovery attempt', () => run({
  ...post(undefined, { status: 500 }),
  transactions: [{ steps: collision(), end: ['rollback'] },
    { steps: [...lock(), lookup()], end: ['rollback'] }],
}));

test('unrelated duplicate at receipt insert returns 500 instead of starting replay', () => run({
  ...post(undefined, { status: 500 }),
  transactions: [{ steps: collision(error('ER_DUP_ENTRY', "Duplicate entry 'x' for key 'other.PRIMARY'")), end: ['rollback'] }],
}));

for (const [label, index] of [['balance', 0], ['movement', 1], ['audit', 3], ['receipt', 4]]) {
  test(`injected ${label} write failure rolls back with no later writes`, () => {
    const steps = writes().slice(0, index + 1);
    steps.at(-1).rows = error('ER_QUERY_INTERRUPTED');
    return run({
      ...post(undefined, { status: 500 }),
      transactions: [{ steps: [...lock(), lookup(), ...steps], end: ['rollback'] }],
    });
  });
}

test('guarded update reporting no affected row does not create movement, audit, or receipt', () => {
  const update = writes()[0];
  update.rows = { affectedRows: 0 };
  return run({
    ...post(undefined, { status: 409 }),
    transactions: [{ steps: [...lock(), lookup(), update], end: ['rollback'] }],
  });
});

test('deadlock retries the full transaction, including current receipt and balance checks', () => {
  const update = writes()[0];
  update.rows = error('ER_LOCK_DEADLOCK');
  return run({
    ...post(undefined, { expected: committed(12, 2) }),
    transactions: [
      { steps: [...lock(), lookup(), update], end: ['rollback'] },
      { steps: [...lock(stock(12, 2)), lookup(), ...writes({ onHand: 12 })] },
    ],
  });
});

test('deadlock retry stops after three attempts', () => {
  const blockedReceipt = lookup(error('ER_LOCK_DEADLOCK'));
  return run({
    ...post(undefined, { status: 500 }),
    transactions: Array.from({ length: 3 }, () => ({ steps: [...lock(), blockedReceipt], end: ['rollback'] })),
  });
});

test('lock timeout is rolled back without automatic retry', () => run({
  ...post(undefined, { status: 500 }),
  transactions: [{ steps: [...lock(), lookup(error('ER_LOCK_WAIT_TIMEOUT'))], end: ['rollback'] }],
}));

test('ambiguous commit sends no success and a later same-key request can replay a committed receipt', () => run({
  reads: [auth(), member(), auth(), member()],
  requests: [post(undefined, { status: 500 }), post(undefined, { expected: committed() })],
  transactions: [
    { steps: [...lock(), lookup(), ...writes()], commitError: error('PROTOCOL_CONNECTION_LOST') },
    { steps: [...lock(stock(15, 2)), lookup(saved())] },
  ],
}));

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

for (const sameKey of [true, false]) {
  test(`simulated concurrent ${sameKey ? 'duplicate submissions replay once' : 'reductions recheck current stock'}`, async () => {
    const pendingCommit = deferred(), secondLock = deferred(), releaseCommit = deferred(), committedGate = deferred();
    const delta = -6, note = 'Recount';
    const body = committed(10, 2, delta, note);
    const secondKey = sameKey ? key : 'other-key';
    await run({
      reads: [auth(), member(), auth(), member()],
      transactions: [
        { steps: [...lock(), lookup(), ...writes({ delta, note })],
          beforeCommit: async () => {
            pendingCommit.resolve();
            await releaseCommit.promise;
            committedGate.resolve();
          } },
        { steps: [...lock(stock(4, 2)), lookup(sameKey ? saved(body, fingerprint(product, delta, note)) : [], scope, secondKey)],
          end: sameKey ? ['commit'] : ['rollback'],
          beforeExecute: async statement => {
            if (statement === 'SELECT status FROM users WHERE id = ? FOR UPDATE') {
              secondLock.resolve();
              await committedGate.promise;
            }
          } },
      ],
      schedule: async send => {
        const first = send(post({ quantityDelta: delta, note }, { expected: body }));
        let second;
        try {
          await Promise.race([pendingCommit.promise, first.then(() => assert.fail('First response preceded commit gate'))]);
          second = send(post({ quantityDelta: delta, note }, sameKey ? { expected: body }
            : { keys: secondKey, status: 409 }));
          await Promise.race([secondLock.promise, second.then(() => assert.fail('Second response preceded lock gate'))]);
        } finally {
          releaseCommit.resolve();
        }
        await Promise.all([first, second]);
      },
    });
  });
}
