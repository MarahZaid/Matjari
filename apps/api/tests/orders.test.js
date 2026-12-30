import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { registerOrders } from '../src/orders.js';

const order = (id, storeId = '10') => ({ id, tenantId: '1', storeId, status: 'pending', total: '50.00' });
const product = { active: 1, storeStatus: 'active', tenantStatus: 'active', primaryImageKey: '9:20261229' };

async function start(t, { orders = [order('8'), order('7')], items = [], member = true } = {}) {
  const queries = [];
  const conn = {
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql, params) => {
      queries.push({ sql, params });
      if (/FROM customers\s+WHERE user_id/.test(sql)) return [[{ id: '5' }]];
      if (/FROM tenant_memberships/.test(sql)) return [member ? [{ storeId: '10' }] : []];
      if (/FROM order_items/.test(sql)) return [items];
      if (/FROM payments/.test(sql)) return [[]];
      if (/image_data/.test(sql)) return [[]];
      return [orders.map(entry => ({ ...entry }))];
    },
  };
  const app = express();
  registerOrders(app, { ...conn, getConnection: async () => conn }, (req, _res, next) => { req.user = { id: '3', platformRole: 'customer' }; next(); });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const get = async path => { const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`); return { status: response.status, body: await response.json() }; };
  return { get, queries, itemQueries: () => queries.filter(({ sql }) => /FROM order_items/.test(sql)) };
}

test('a list reads the products of all its orders in one query and keeps their order', async t => {
  const items = [
    { orderId: '7', productId: '1', name: 'Old name', itemCount: 4, ...product },
    { orderId: '7', productId: '2', name: 'No photo', itemCount: 4, ...product, primaryImageKey: null },
    { orderId: '8', productId: '1', name: 'New name', itemCount: '1', ...product, active: 0 },
  ];
  const { get, itemQueries } = await start(t, { items });
  const { body } = await get('/customer/orders');
  assert.deepEqual(body.orders, [
    { ...order('8'), itemCount: 1, itemPreview: [{ productId: '1', name: 'New name', primaryImage: { id: '9', url: '/api/customer/orders/8/products/1/media/9?v=20261229' } }] },
    { ...order('7'), itemCount: 4, itemPreview: [{ productId: '1', name: 'Old name', primaryImage: { id: '9', url: '/api/products/1/media/9?v=20261229' } }, { productId: '2', name: 'No photo', primaryImage: null }] },
  ]);
  assert.equal(body.nextCursor, null);
  assert.equal(itemQueries().length, 1);
  assert.deepEqual(itemQueries()[0].params, ['1', '10', '8', '1', '10', '7']);
});

test('an empty list asks for no products, and an order without items is not an error', async t => {
  const empty = await start(t, { orders: [] });
  assert.deepEqual((await empty.get('/customer/orders')).body, { orders: [], nextCursor: null });
  assert.equal(empty.itemQueries().length, 0);
  const bare = await start(t, { orders: [order('7')] });
  assert.deepEqual((await bare.get('/customer/orders')).body.orders, [{ ...order('7'), itemCount: 0, itemPreview: [] }]);
});

test('details add only the photo; the merchant gets a member address when shoppers cannot open it', async t => {
  const line = { productId: '1', name: 'Recorded name', sku: 'A-1', unitPrice: '25.00', currency: 'USD', quantity: 2, lineTotal: '50.00' };
  for (const [change, customer, merchant] of [
    [{}, '/api/products/1', '/api/products/1'],
    [{ active: 0 }, '/api/customer/orders/7/products/1', '/api/tenants/1/stores/10/products/1'],
    [{ storeStatus: 'suspended' }, '/api/customer/orders/7/products/1', '/api/tenants/1/stores/10/products/1'],
    [{ tenantStatus: 'suspended' }, '/api/customer/orders/7/products/1', '/api/tenants/1/stores/10/products/1'],
  ]) {
    const { get } = await start(t, { orders: [order('7')], items: [{ ...line, ...product, ...change }] });
    for (const [path, base] of [['/customer/orders/7', customer], ['/tenants/1/stores/10/orders/7', merchant]]) {
      assert.deepEqual((await get(path)).body.order.items, [{ ...line, primaryImage: { id: '9', url: `${base}/media/9?v=20261229` } }]);
    }
  }
});

test('photos of ordered products are limited to the buyer', async t => {
  const { get, queries } = await start(t);
  assert.equal((await get('/customer/orders/7/products/1/media/x')).status, 400);
  assert.equal((await get('/customer/orders/7/products/1/media/9')).status, 404);
  const { sql, params } = queries.at(-1);
  assert.match(sql, /c\.user_id = CAST\(\? AS UNSIGNED\)/); assert.match(sql, /EXISTS/);
  assert.deepEqual(params, ['7', '1', '9', '3']);
  const outsider = await start(t, { member: false });
  assert.equal((await outsider.get('/tenants/1/stores/10/orders')).status, 403);
  assert.equal(outsider.itemQueries().length, 0);
});

test('the number of orders with one status is counted in the store of a member, up to 100, without reading the orders', async t => {
  for (const [found, body] of [['0', { count: 0, more: false }], ['100', { count: 100, more: false }], ['101', { count: 100, more: true }]]) {
    const { get, queries, itemQueries } = await start(t, { orders: [{ found }] });
    assert.deepEqual(await get('/tenants/1/stores/10/orders/count?status=pending'), { status: 200, body });
    const { sql, params } = queries.at(-1);
    assert.match(sql, /o\.tenant_id = CAST\(\? AS UNSIGNED\)\s+AND o\.store_id = CAST\(\? AS UNSIGNED\)\s+AND o\.status = \?\s+LIMIT 101/);
    assert.deepEqual(params, ['1', '10', 'pending']); assert.equal(itemQueries().length, 0);
  }
  const { get, queries } = await start(t);
  for (const query of ['', '?status=', '?status=unknown', '?status=pending&status=shipped', '?status=pending&limit=5', '?limit=5']) assert.equal((await get(`/tenants/1/stores/10/orders/count${query}`)).status, 400, query);
  assert.equal((await get('/tenants/x/stores/10/orders/count?status=pending')).status, 400); assert.equal(queries.length, 0);
  const outsider = await start(t, { member: false });
  assert.equal((await outsider.get('/tenants/1/stores/10/orders/count?status=pending')).status, 403); assert.equal(outsider.queries.length, 1);
});
