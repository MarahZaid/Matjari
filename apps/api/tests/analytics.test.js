import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';

const jwtSecret = 'a'.repeat(40);
const token = jwt.sign({}, jwtSecret, { subject: '1', expiresIn: '1h' });

async function overview(t, { authorization, platformRole = 'platform_admin', status = 'active', results = [] }) {
  const queries = [];
  const db = {
    async execute(sql, params) {
      if (sql.includes('FROM users WHERE id = ?')) {
        assert.deepEqual(params, ['1']);
        return [[{ id: '1', platformRole, status }]];
      }
      queries.push({ sql: sql.replace(/\s+/g, ' '), params });
      return [results[queries.length - 1]];
    }
  };
  const server = createApp({ db, jwtSecret }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/analytics/overview`, {
    headers: authorization ? { authorization } : {}
  });
  return { status: response.status, body: await response.json(), queries };
}

test('admin overview counts all orders and separates non-cancelled sales by currency', async t => {
  const sales = [
    { currency: 'ILS', totalSales: '9007199254740993.01' },
    { currency: 'USD', totalSales: '42.00' }
  ];
  const { status, body, queries } = await overview(t, {
    authorization: `Bearer ${token}`,
    results: [
      [{ totalCustomers: '3' }],
      [{ status: 'pending', count: '4' }, { status: 'cancelled', count: '2' }],
      sales
    ]
  });
  assert.equal(status, 200);
  assert.deepEqual(body, {
    totalCustomers: 3,
    totalOrders: 6,
    ordersByStatus: [{ status: 'pending', count: 4 }, { status: 'cancelled', count: 2 }],
    salesByCurrency: sales
  });
  assert.equal(queries.length, 3);
  assert.match(queries[0].sql, /^SELECT COUNT\(\*\) AS totalCustomers FROM customers$/i);
  assert.match(queries[1].sql, /^SELECT status, COUNT\(\*\) AS count FROM orders GROUP BY status/i);
  assert.match(queries[2].sql, /^SELECT currency, CAST\(SUM\(total_amount\) AS CHAR\) AS totalSales FROM orders WHERE status <> \? GROUP BY currency/i);
  assert.deepEqual(queries[2].params, ['cancelled']);
});

test('admin overview returns zero counts and empty groups for an empty dataset', async t => {
  const { status, body } = await overview(t, {
    authorization: `Bearer ${token}`,
    results: [[{ totalCustomers: 0 }], [], []]
  });
  assert.equal(status, 200);
  assert.deepEqual(body, { totalCustomers: 0, totalOrders: 0, ordersByStatus: [], salesByCurrency: [] });
});

for (const [scenario, options, expected] of [
  ['missing token', {}, 401],
  ['invalid token', { authorization: 'Bearer invalid' }, 401],
  ['disabled admin', { authorization: `Bearer ${token}`, status: 'disabled' }, 401],
  ['customer', { authorization: `Bearer ${token}`, platformRole: 'customer' }, 403]
]) {
  test(`overview rejects ${scenario} before querying analytics`, async t => {
    const { status, queries } = await overview(t, options);
    assert.equal(status, expected);
    assert.deepEqual(queries, []);
  });
}
