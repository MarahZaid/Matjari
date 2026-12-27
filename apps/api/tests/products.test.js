import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { merchantImage } from '../src/product-image.js';

const secret = 'product-test-secret'.repeat(2);
const actor = '9007199254740993';
const tenant = '9007199254740995';
const store = '9007199254740997';
const productId = '18446744073709551615';
const path = (t = tenant, s = store) => `/api/tenants/${t}/stores/${s}/products`;
const item = `${path()}/${productId}`;
const token = jwt.sign({}, secret, { subject: actor, expiresIn: '1h' });
const error = (code, message = code) => Object.assign(new Error(message), { code });

const query = (pattern, params, result = []) => ({ pattern, params, result });
const user = (status = 'active', platformRole = 'customer') =>
  query(/^SELECT id, full_name .* FROM users WHERE id = \?$/, [actor], [{ id: actor, status, platformRole }]);
const member = (role = 'seller', status = 'active', t = tenant) =>
  query(/FROM tenant_memberships m JOIN tenants t .*WHERE m.tenant_id = \? AND m.user_id = \?$/, [t, actor], role ? [{ role, status }] : []);
const lockUser = (status = 'active') => query(/^SELECT status FROM users WHERE id = \? FOR UPDATE$/, [actor], [{ status }]);
const lockTenant = (status = 'active') => query(/^SELECT status FROM tenants WHERE id = \? FOR UPDATE$/, [tenant], [{ status }]);
const lockMember = (role = 'seller') => query(/^SELECT role FROM tenant_memberships WHERE tenant_id = \? AND user_id = \? FOR UPDATE$/, [tenant, actor], role ? [{ role }] : []);
async function run({ reads = [user(), member()], transactions = [], requests, afterResponse, searchOutbox = false }) {
  const unexpected = [];
  const events = [];
  const committedAudits = [];
  const committedEvents = [];
  let acquired = 0;
  function verify(fn) {
    try { return fn(); } catch (e) {
      unexpected.push(e);
      throw e;
    }
  }
  async function execute(queue, channel, sql, params = []) {
    const expected = verify(() => {
      const step = queue.shift();
      assert.ok(step, `Unexpected ${channel} SQL: ${sql}`);
      assert.match(sql.replace(/\s+/g, ' ').trim(), step.pattern);
      if (typeof step.params === 'function') step.params(params);
      else assert.deepEqual(params, step.params);
      return step;
    });
    if (expected.result instanceof Error) throw expected.result;
    return [expected.result];
  }
  const db = {
    execute: (sql, params) => execute(reads, 'pool', sql, params),
    async getConnection() {
      const index = acquired++;
      const tx = verify(() => {
        assert.ok(transactions[index], 'Unexpected transaction');
        return transactions[index];
      });
      let pendingAudit;
      let pendingEvent;
      events.push([index, 'acquire']);
      return {
        async beginTransaction() { events.push([index, 'begin']); },
        async execute(sql, params) {
          const result = await execute(tx.steps, `connection ${index}`, sql, params);
          if (sql.startsWith('INSERT INTO audit_logs')) pendingAudit = params;
          if (sql.startsWith('INSERT INTO product_search_outbox')) pendingEvent = params;
          return result;
        },
        async commit() {
          events.push([index, 'commit']);
          if (tx.commitError) throw tx.commitError;
          if (pendingAudit) committedAudits.push(pendingAudit);
          if (pendingEvent) committedEvents.push(pendingEvent);
        },
        async rollback() { events.push([index, 'rollback']); pendingAudit = undefined; pendingEvent = undefined; },
        release() { events.push([index, 'release']); },
      };
    },
  };
  const server = createApp({ db, jwtSecret: secret, searchOutbox }).listen(0, '127.0.0.1');
  try {
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    for (const req of requests) {
      const { method = 'GET', url = path(), jwt: auth = token, body, raw, status, expected } = req;
      const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
        method,
        headers: {
          ...(auth ? { authorization: `Bearer ${auth}` } : {}),
          ...(body !== undefined || raw !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      });
      assert.equal(response.status, status, `${method} ${url} ${JSON.stringify(body)}`);
      if (status === 204) assert.equal(await response.text(), '');
      else if (expected !== undefined) {
        assert.deepEqual(await response.json(), typeof expected === 'function' ? expected() : expected);
      }
      else assert.equal(typeof (await response.json()).error, 'string');
    }
    assert.deepEqual(unexpected, []);
    assert.deepEqual(reads, []);
    assert.equal(acquired, transactions.length);
    transactions.forEach(({ steps }) => assert.deepEqual(steps, []));
    assert.deepEqual(events, transactions.flatMap((tx, index) => [
      [index, 'acquire'], [index, 'begin'],
      ...(tx.commitError ? [[index, 'commit'], [index, 'rollback']] : [[index, tx.end ?? 'commit']]),
      [index, 'release'],
    ]));
    assert.equal(committedAudits.length, transactions.filter(tx => tx.audited).length);
    afterResponse?.(committedAudits, committedEvents);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

const categoryId = '9007199254740999';
const key = [tenant, store, productId];
const current = { id: productId, name: 'Tea', sku: 'TEA-1', price: '0.10', currency: 'EUR',
  description: null, categoryId: null, active: 0 };
const stock = { quantityOnHand: 0, reservedQuantity: 0 };
const result = (fields = {}, inventory = stock) => ({ product: {
  ...current, active: false, tenantId: tenant, storeId: store, ...fields,
  inventory: inventory && { quantityOnHand: inventory.quantityOnHand, reservedQuantity: inventory.reservedQuantity,
    availableQuantity: inventory.quantityOnHand - inventory.reservedQuantity },
} });
const create = (body = {}) => ({ method: 'POST', body: { name: 'Tea', sku: 'tea-1', price: '0.1', ...body } });
const patch = body => ({ method: 'PATCH', url: item, body });
const remove = { method: 'DELETE', url: item };
const lockStore = (rows = [{ currency: 'EUR', status: 'suspended' }]) =>
  query(/^SELECT currency FROM stores WHERE tenant_id = \? AND id = \? FOR UPDATE$/, [tenant, store], rows);
const locks = () => [lockUser(), lockTenant(), lockMember(), lockStore()];
const lockProduct = (rows = [current]) => query(
  /^SELECT CAST\(p.id AS CHAR\).*FROM products p WHERE tenant_id = \? AND store_id = \? AND id = \? FOR UPDATE$/, key, rows);
const categoryLock = (rows = [{ id: categoryId }]) =>
  query(/^SELECT id FROM categories WHERE tenant_id = \? AND store_id = \? AND id = \? FOR SHARE$/, [tenant, store, categoryId], rows);
const insert = (overrides = {}, output = []) => {
  const p = { ...current, ...overrides };
  return query(/^INSERT INTO products \(tenant_id, store_id, category_id, sku, name, description, price, currency, active\) VALUES \(\?, \?, \?, \?, \?, \?, \?, \?, \?\)$/,
    [tenant, store, p.categoryId, p.sku, p.name, p.description, p.price, p.currency, p.active], output);
};
const lastId = () => query(/^SELECT CAST\(LAST_INSERT_ID\(\) AS CHAR\) AS id$/, [], [{ id: productId }]);
const init = (quantity = 0, output = []) =>
  query(/^INSERT INTO inventory \(tenant_id, store_id, product_id, quantity_on_hand, reserved_quantity\) VALUES \(\?, \?, \?, \?, 0\)$/,
    [...key, quantity], output);
const movement = (quantity, output = []) =>
  query(/^INSERT INTO inventory_movements \(tenant_id, store_id, product_id, actor_user_id, movement_type, quantity_delta, note\) VALUES \(\?, \?, \?, \?, 'restock', \?, 'Initial stock'\)$/,
    [...key, actor, quantity], output);
const audit = (action, details = {}, output = []) => query(
  /^INSERT INTO audit_logs \(actor_user_id, tenant_id, entity_type, entity_id, action, details\) VALUES \(\?, \?, \?, \?, \?, \?\)$/,
  [actor, tenant, 'product', productId, `product_${action}`, JSON.stringify({ storeId: store, ...details })], output);
const inventory = (rows = [stock], locked = false) => query(
  new RegExp(`^SELECT quantity_on_hand AS quantityOnHand, reserved_quantity AS reservedQuantity FROM inventory WHERE tenant_id = \\? AND store_id = \\? AND product_id = \\?${locked ? ' FOR UPDATE' : ''}$`),
  key, rows);
const update = (overrides, output = []) => {
  const p = { ...current, ...overrides };
  return query(/^UPDATE products SET category_id = \?, sku = \?, name = \?, description = \?, price = \?, active = \? WHERE tenant_id = \? AND store_id = \? AND id = \?$/,
    [p.categoryId, p.sku, p.name, p.description, p.price, p.active, ...key], output);
};
const reference = (table, rows = []) => query(
  new RegExp(`^SELECT id FROM ${table} WHERE tenant_id = \\? AND store_id = \\? AND product_id = \\? LIMIT 1 FOR UPDATE$`), key, rows);
const deleteInventory = () =>
  query(/^DELETE FROM inventory WHERE tenant_id = \? AND store_id = \? AND product_id = \?$/, key);
const deleteProduct = (output = []) =>
  query(/^DELETE FROM products WHERE tenant_id = \? AND store_id = \? AND id = \?$/, key, output);
const deletable = () => [...locks(), lockProduct(), inventory([stock], true),
  ...['inventory_movements', 'order_items', 'cart_items'].map(table => reference(table))];

function scopedRead(rows, bindings = [], limit = 21, conditions = '') {
  const scope = /^SELECT s.id AS scopedStoreId, CAST\(p.id AS CHAR\).*LEFT JOIN stores s ON s.tenant_id = m.tenant_id AND s.id = \? LEFT JOIN products p ON p.tenant_id = s.tenant_id AND p.store_id = s.id /;
  const suffix = `${conditions}LEFT JOIN inventory i ON i.tenant_id = p.tenant_id AND i.store_id = p.store_id AND i.product_id = p.id WHERE m.tenant_id = ? AND m.user_id = ? ORDER BY p.id LIMIT ?`;
  const pattern = new RegExp(scope.source + suffix.replace(/[?()]/g, '\\$&') + '$');
  return query(pattern, [store, ...bindings, tenant, actor, limit], rows);
}

for (const [name, reads, request] of [
  ['missing JWT', [], { jwt: null, status: 401 }],
  ['invalid JWT', [], { jwt: 'bad', status: 401 }],
  ['inactive user', [user('disabled')], { status: 401 }],
  ['inactive tenant', [user(), member('seller', 'suspended')], { status: 403 }],
  ['platform admin without membership', [user('active', 'platform_admin'), member(null)], { status: 403 }],
]) {
  test(`authorization rejects ${name}`, () => run({ reads, requests: [request] }));
}

test('revoked membership rolls back before store or product lookup', () => run({
  transactions: [{ steps: [lockUser(), lockTenant(), lockMember(null)], end: 'rollback' }],
  requests: [{ ...create(), status: 403 }],
}));

test('invalid route IDs stop before membership or product SQL', () => {
  const requests = ['0', '-1', '1x', '18446744073709551616'].flatMap(id => [
    { url: path(id), status: 400 }, { url: path(tenant, id), status: 400 },
    { url: `${path()}/${id}`, status: 400 },
  ]);
  return run({ reads: requests.map(() => user()), requests });
});

test('owner lists products using scoped keyset pagination and bound filters', () => {
  const id = '18446744073709551614';
  const image = { storeStatus: 'active', primaryImageKey: '91:7' };
  const primaryImage = { id: '91', url: `/api/products/${id}/media/91?v=7` };
  const rows = [{ ...current, id, active: 1, categoryId, quantityOnHand: 15, reservedQuantity: 4, scopedStoreId: store, ...image },
    { ...current, scopedStoreId: store }];
  return run({
    reads: [user(), member('owner'), scopedRead(rows, ['9007199254740993', 1, categoryId], 2,
      'AND p.id > CAST(? AS UNSIGNED) AND p.active = ? AND p.category_id = CAST(? AS UNSIGNED) ')],
    requests: [{ url: `${path()}?limit=1&cursor=9007199254740993&active=true&categoryId=${categoryId}`,
      status: 200, expected: { products: [{ ...result({ id, active: true, categoryId }, rows[0]).product, primaryImage }], nextCursor: id } }],
  });
});

test('C-13 list images use the public address only when shoppers can open it', async () => {
  const image = { primaryImageKey: '91:7' };
  const member91 = `${path()}/${productId}/media/91?v=7`;
  for (const [fields, url] of [
    [{ active: 1, storeStatus: 'active' }, `/api/products/${productId}/media/91?v=7`],
    [{ active: 0, storeStatus: 'active' }, member91], [{ active: 1, storeStatus: 'suspended' }, member91],
  ]) assert.deepEqual(merchantImage({ id: productId, ...image, ...fields }, tenant, store), { id: '91', url });
  assert.equal(merchantImage({ id: productId, active: 1, storeStatus: 'active', primaryImageKey: null }, tenant, store), null);
});

test('seller can filter uncategorized inactive products and receives an empty page for an existing store', () => run({
  reads: [user(), member(), scopedRead([{ scopedStoreId: store, id: null }], [0], 101,
    'AND p.active = ? AND p.category_id IS NULL ')],
  requests: [{ url: `${path()}?active=false&categoryId=none&limit=100`, status: 200,
    expected: { products: [], nextCursor: null } }],
}));

test('invalid filters and cursors stop before product SQL', () => {
  const params = ['limit=0', 'limit=101', 'limit=1&limit=2', 'cursor=-1', 'cursor=18446744073709551616',
    'active=1', 'categoryId=0', 'categoryId=bad', 'offset=10'];
  return run({ reads: params.flatMap(() => [user(), member()]),
    requests: params.map(q => ({ url: `${path()}?${q}`, status: 400 })) });
});

test('detail preserves full BIGINT, decimal string and available inventory', () => run({
  reads: [user(), member(), scopedRead([{ ...current, ...stock, scopedStoreId: store }], [productId], 1,
    'AND p.id = CAST(? AS UNSIGNED) ')],
  requests: [{ url: item, status: 200, expected: result() }],
}));

for (const [name, rows, url, bindings, filter, status] of [
  ['store outside tenant', [{ scopedStoreId: null, id: null }], path(), [], '', 404],
  ['product outside store', [{ scopedStoreId: store, id: null }], item, [productId], 'AND p.id = CAST(? AS UNSIGNED) ', 404],
  ['authorization revoked before read', [], path(), [], '', 403],
]) {
  test(`GET rejects ${name}`, () => run({
    reads: [user(), member(), scopedRead(rows, bindings, url === item ? 1 : 21, filter)],
    requests: [{ url, status }],
  }));
}

test('POST defaults to inactive, uses locked store currency and initializes zero stock without a movement', () => run({
  transactions: [{ steps: [...locks(), insert(), lastId(), init(), audit('created', { initialQuantity: 0 })], audited: true }],
  requests: [{ ...create(), status: 201, expected: result() }],
}));

test('POST accepts a same-store category and records full-range initial stock and restock movement', () => {
  const quantity = 4294967295;
  const price = '99999999999.99';
  return run({
    transactions: [{ steps: [...locks(), categoryLock(), insert({ categoryId, price, active: 1 }), lastId(), init(quantity),
      movement(quantity), audit('created', { initialQuantity: quantity })], audited: true }],
    requests: [{ ...create({ categoryId, price, initialQuantity: quantity, active: true, currency: 'EUR' }),
      status: 201, expected: result({ categoryId, price, active: true }, { ...stock, quantityOnHand: quantity }) }],
  });
});

test('POST rejects malformed or unsupported product inputs before opening a transaction', () => {
  const invalid = [
    { name: ' ' }, { name: 'a'.repeat(221) }, { name: '\ud800' }, { name: 1 }, { sku: '' },
    { sku: 'a b' }, { sku: 'é' }, { sku: 'a'.repeat(81) }, { sku: 'A\n' },
    { price: 0.1 }, { price: '-1' }, { price: '1e2' }, { price: '1.001' }, { price: '100000000000' },
    { price: ' 1' }, { price: '1\n' }, { price: '1.' }, { description: 4 },
    { description: '\ud800' }, { currency: 'eur' }, { active: 0 }, { active: null }, { categoryId: 5 },
    { categoryId: '18446744073709551616' }, { initialQuantity: '1' }, { initialQuantity: 1.5 },
    { initialQuantity: -1 }, { initialQuantity: 4294967296 }, { tenantId: tenant }, { imageUrl: 'url' },
    { reservedQuantity: 0 },
  ];
  const requests = invalid.map(body => ({ ...create(body), status: 400 }));
  return run({ reads: requests.flatMap(() => [user(), member()]), requests });
});

for (const [label, steps, status] of [
  ['mismatched currency', locks(), 400],
  ['category outside the store', [...locks(), categoryLock([])], 400],
  ['missing scoped store', [...locks().slice(0, -1), lockStore([])], 404],
]) {
  const body = label === 'mismatched currency' ? { currency: 'USD' } : { categoryId };
  test(`POST rejects ${label}`, () => run({
    transactions: [{ steps, end: 'rollback' }], requests: [{ ...create(body), status }],
  }));
}

const duplicate = error('ER_DUP_ENTRY', "Duplicate entry 'tea' for key 'products.uq_products_store_sku'");
const categoryFk = error('ER_NO_REFERENCED_ROW_2', 'CONSTRAINT `fk_products_category` FOREIGN KEY');
for (const [label, values, steps, status] of [
  ['duplicate SKU', {}, [...locks(), insert({}, duplicate)], 409],
  ['category FK race', { categoryId }, [...locks(), categoryLock(), insert({ categoryId }, categoryFk)], 400],
  ['unexpected unique key', {}, [...locks(), insert({}, error('ER_DUP_ENTRY', "Duplicate entry for key 'PRIMARY'"))], 500],
]) {
  test(`POST maps ${label}`, () => run({
    transactions: [{ steps, end: 'rollback' }], requests: [{ ...create(values), status }],
  }));
}

for (const [label, writes] of [
  ['product insert', [insert({}, error('ER_QUERY_INTERRUPTED'))]],
  ['inventory insert', [insert(), lastId(), init(3, error('ER_QUERY_INTERRUPTED'))]],
  ['movement insert', [insert(), lastId(), init(3), movement(3, error('ER_QUERY_INTERRUPTED'))]],
  ['audit insert', [insert(), lastId(), init(3), movement(3), audit('created', { initialQuantity: 3 }, error('ER_QUERY_INTERRUPTED'))]],
]) {
  test(`POST rolls back when required ${label} fails`, () => run({
    transactions: [{ steps: [...locks(), ...writes], end: 'rollback' }],
    requests: [{ ...create({ initialQuantity: 3 }), status: 500 }],
  }));
}

for (const [label, body, changes, locked = current] of [
  ['activates and edits SKU and price', { active: true, sku: 'new_sku', price: '0002.5' },
    { active: 1, sku: 'NEW_SKU', price: '2.50' }],
  ['deactivates an active product', { active: false }, { active: 0 }, { ...current, active: 1 }],
  ['assigns a same-store category', { categoryId }, { categoryId }],
  ['clears its category', { categoryId: null }, { categoryId: null }, { ...current, categoryId }],
]) {
  test(`PATCH ${label}`, () => run({
    transactions: [{ steps: [...locks(), lockProduct([locked]), ...(body.categoryId ? [categoryLock()] : []),
      update(changes), audit('updated', { changedFields: Object.keys(changes) }), inventory()], audited: true }],
    requests: [{ ...patch(body), status: 200, expected: result({ ...changes, active: Boolean(changes.active) }) }],
  }));
}

test('PATCH no-op does not write or audit, including canonical price and SKU', () => run({
  transactions: [{ steps: [...locks(), lockProduct(), inventory()] }],
  requests: [{ ...patch({ sku: 'tea-1', price: '00.1', active: false }), status: 200, expected: result() }],
}));

test('PATCH rejects immutable stock fields, unsupported fields and currency-only edits', () => {
  const bodies = [{}, { currency: 'EUR' }, { initialQuantity: 2 }, { quantityOnHand: 2 }, { id: productId },
    { storeId: store }, { tenantId: tenant }, { slug: 'tea' }, { name: null }, []];
  return run({ reads: bodies.flatMap(() => [user(), member()]), requests: bodies.map(body => ({ ...patch(body), status: 400 })) });
});

for (const [label, body, steps, status] of [
  ['out-of-store category', { categoryId }, [...locks(), lockProduct(), categoryLock([])], 400],
  ['duplicate SKU', { sku: 'new' }, [...locks(), lockProduct(), update({ sku: 'NEW' }, duplicate)], 409],
  ['missing or out-of-scope product', { active: true }, [...locks(), lockProduct([])], 404],
  ['currency mismatch', { price: '1', currency: 'USD' }, [...locks(), lockProduct()], 400],
  ['currency drift on repricing', { price: '1' }, [...locks(), lockProduct([{ ...current, currency: 'USD' }])], 409],
  ['audit failure', { active: true }, [...locks(), lockProduct(), update({ active: 1 }),
    audit('updated', { changedFields: ['active'] }, error('ER_QUERY_INTERRUPTED'))], 500],
]) {
  test(`PATCH handles ${label} without committing a mutation`, () => run({
    transactions: [{ steps, end: 'rollback' }], requests: [{ ...patch(body), status }],
  }));
}

test('DELETE removes only empty inventory and product, then audits and returns 204', () => run({
  transactions: [{ steps: [...deletable(), deleteInventory(), deleteProduct(), audit('deleted')], audited: true }],
  requests: [{ ...remove, status: 204 }],
}));

for (const [label, rows] of [
  ['missing inventory', []], ['positive on-hand', [{ ...stock, quantityOnHand: 1 }]],
  ['reserved stock', [{ quantityOnHand: 1, reservedQuantity: 1 }]],
]) {
  test(`DELETE rejects ${label}`, () => run({
    transactions: [{ steps: [...locks(), lockProduct(), inventory(rows, true)], end: 'rollback' }],
    requests: [{ ...remove, status: 409 }],
  }));
}
const references = ['inventory_movements', 'order_items', 'cart_items'];
for (const [index, table] of references.entries()) {
  test(`DELETE protects ${table} without deleting it`, () => run({
    transactions: [{ steps: [...locks(), lockProduct(), inventory([stock], true),
      ...references.slice(0, index).map(name => reference(name)), reference(table, [{ id: '4' }])], end: 'rollback' }],
    requests: [{ ...remove, status: 409 }],
  }));
}

for (const [label, writes, status] of [
  ['concurrent protected FK', [deleteProduct(error('ER_ROW_IS_REFERENCED_2', 'CONSTRAINT `fk_order_items_product` FOREIGN KEY'))], 409],
  ['unexpected FK', [deleteProduct(error('ER_ROW_IS_REFERENCED_2', 'CONSTRAINT `unrelated` FOREIGN KEY'))], 500],
  ['audit failure', [deleteProduct(), audit('deleted', {}, error('ER_QUERY_INTERRUPTED'))], 500],
]) {
  test(`DELETE rolls back inventory removal on ${label}`, () => run({
    transactions: [{ steps: [...deletable(), deleteInventory(), ...writes], end: 'rollback' }],
    requests: [{ ...remove, status }],
  }));
}

test('deadlock retries the whole transaction and commits a single audit', () => {
  const steps = () => [...locks(), insert(), lastId(), init(), audit('created', { initialQuantity: 0 })];
  return run({
    transactions: [{ steps: steps(), commitError: error('ER_LOCK_DEADLOCK') }, { steps: steps(), audited: true }],
    requests: [{ ...create(), status: 201, expected: result() }],
  });
});

test('deadlock retry exhausts after three attempts without committing', () => run({
  transactions: Array.from({ length: 3 }, () => ({
    steps: [...locks(), insert({}, error('ER_LOCK_DEADLOCK'))], end: 'rollback',
  })),
  requests: [{ ...create(), status: 500 }],
}));

test('a legacy missing inventory row is exposed as unknown, rather than zero stock', () => run({
  reads: [user(), member(), scopedRead([{ ...current, quantityOnHand: null, scopedStoreId: store }],
    [productId], 1, 'AND p.id = CAST(? AS UNSIGNED) ')],
  requests: [{ url: item, status: 200, expected: result({}, null) }],
}));

test('currency drift still permits deactivation without relabeling the existing price', () => run({
  transactions: [{ steps: [...locks(), lockProduct([{ ...current, active: 1, currency: 'USD' }]),
    update({ active: 0 }), audit('updated', { changedFields: ['active'] }), inventory()], audited: true }],
  requests: [{ ...patch({ active: false }), status: 200, expected: result({ currency: 'USD' }) }],
}));

test('DELETE commit failure prevents a successful response and committed audit', () => run({
  transactions: [{ steps: [...deletable(), deleteInventory(), deleteProduct(), audit('deleted')],
    commitError: error('COMMIT_FAILED') }],
  requests: [{ ...remove, status: 500 }],
}));

for (const failedAt of [null, 'audit', 'outbox', 'commit']) {
  test(`search-enabled creation commits product, audit and outbox together (${failedAt ?? 'success'})`, () => {
    const createRequest = { ...create({ active: true }), status: failedAt ? 500 : 201, expected: failedAt ? undefined : result({ active: true }) };
    const steps = [...locks(), insert({ active: 1 }), lastId(), init(),
      audit('created', { initialQuantity: 0 }, failedAt === 'audit' ? error('AUDIT_FAILURE') : [])];
    if (failedAt !== 'audit') steps.push(
      query(/^UPDATE products SET search_revision = search_revision \+ 1, updated_at = updated_at WHERE/, key),
      query(/^SELECT CAST\(id AS CHAR\) AS productId.*FROM products WHERE/, key, [{
        ...current, price: '99999999999.99', productId, tenantId: tenant, storeId: store, revision: '1',
        createdAt: '2026-12-11T01:02:03.004Z',
      }]),
      query(/^INSERT INTO product_search_outbox /, params => {
        assert.deepEqual(params.slice(0, 5), [...key, '1', 'upsert']);
        const payload = JSON.parse(params[5]);
        assert.equal(payload.productId, productId);
        assert.equal(payload.price, '99999999999.99');
        assert.equal(payload.priceMinor, 9999999999999);
        assert.equal(payload.sku, undefined);
      }, failedAt === 'outbox' ? error('OUTBOX_FAILURE') : []),
    );
    return run({ searchOutbox: true, requests: [createRequest], transactions: [{
      steps, audited: !failedAt, ...(failedAt && { end: 'rollback' }),
      ...(failedAt === 'commit' && { commitError: error('COMMIT_FAILURE') }),
    }], afterResponse: (audits, events) => assert.equal(events.length, audits.length) });
  });
}
