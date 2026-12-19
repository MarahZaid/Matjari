import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';

const jwtSecret = 'a'.repeat(40);
const token = jwt.sign({}, jwtSecret, { subject: '1', expiresIn: '1h' });

async function analytics(t, endpoint, { authorization, platformRole = 'platform_admin', status = 'active', results = [], query = '' }) {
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
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/analytics/${endpoint}?${query}`, {
    headers: authorization ? { authorization } : {}
  });
  return { status: response.status, body: await response.json(), queries };
}

async function trends(t, query, rows = []) {
  t.mock.method(Date, 'now', () => Date.parse('2025-01-05T00:01:00Z'));
  const adminToken = jwt.sign({}, jwtSecret, { subject: '1', expiresIn: '1h' });
  return analytics(t, 'trends', { authorization: `Bearer ${adminToken}`, query, results: [rows] });
}

test('trends groups stored dates in one bounded query and fills missing leap day activity', async t => {
  const { status, body, queries } = await trends(t, 'from=2024-02-28&to=2024-03-01', [
    { eventDate: '2024-03-01', count: '10', metadata: { private: true } },
    { eventDate: '2024-02-28', count: '2', customer_id: 7 }
  ]);
  assert.equal(status, 200);
  assert.deepEqual(queries, [{
    sql: "SELECT DATE_FORMAT(event_time, '%Y-%m-%d') AS eventDate, COUNT(*) AS count " +
      'FROM events WHERE event_time >= ? AND event_time < DATE_ADD(?, INTERVAL 1 DAY) ' +
      'GROUP BY eventDate ORDER BY eventDate ASC',
    params: ['2024-02-28', '2024-03-01']
  }]);
  assert.deepEqual(body, {
    from: '2024-02-28', to: '2024-03-01', totalEvents: 12,
    dailyEvents: [
      { date: '2024-02-28', count: 2 },
      { date: '2024-02-29', count: 0 },
      { date: '2024-03-01', count: 10 }
    ]
  });
});

for (const [query, from, to, days] of [
  ['', '2024-12-07', '2025-01-05', 30],
  ['to=2024-03-01', '2024-02-01', '2024-03-01', 30],
  ['from=2025-01-03', '2025-01-03', '2025-01-05', 3],
  ['from=2024-01-01&to=2024-03-30', '2024-01-01', '2024-03-30', 90],
  ['from=2024-02-29&to=2024-02-29', '2024-02-29', '2024-02-29', 1]
]) {
  test(`trends returns ${days} zero-filled days for ${query || 'the default UTC window'}`, async t => {
    const { status, body, queries } = await trends(t, query);
    assert.equal(status, 200);
    assert.equal(queries.length, 1);
    assert.deepEqual(queries[0].params, [from, to]);
    assert.equal(body.from, from);
    assert.equal(body.to, to);
    assert.equal(body.totalEvents, 0);
    assert.equal(body.dailyEvents.length, days);
    assert.equal(body.dailyEvents[0].date, from);
    assert.equal(body.dailyEvents.at(-1).date, to);
    assert.ok(body.dailyEvents.every(day => day.count === 0));
  });
}

test('trends handles the final MySQL day without overflowing the upper bound', async t => {
  const { status, queries, body } = await trends(t, 'from=9999-12-31&to=9999-12-31');
  assert.equal(status, 200);
  assert.deepEqual(body.dailyEvents, [{ date: '9999-12-31', count: 0 }]);
  assert.deepEqual(queries[0].params, ['9999-12-31']);
  assert.match(queries[0].sql, /WHERE event_time >= \? GROUP BY/);
});

for (const query of [
  'from=2024-01-01&to=2024-03-31', 'from=2024-01-01', 'from=2025-01-06', 'to=1000-01-01'
]) {
  test(`trends rejects out-of-bounds window ${query} before aggregation`, async t => {
    const { status, queries } = await trends(t, query);
    assert.equal(status, 400);
    assert.deepEqual(queries, []);
  });
}

test('events returns only aggregate counts from one ordered query', async t => {
  const { status, body, queries } = await analytics(t, 'events', {
    authorization: `Bearer ${token}`,
    results: [[
      { eventType: 'add_to_cart', count: '3', id: 1, tenant_id: 2, customer_id: 3 },
      { eventType: 'view', count: '10', store_id: 4, metadata: { private: true } }
    ]]
  });
  assert.equal(status, 200);
  assert.deepEqual(body, {
    totalEvents: 13,
    eventsByType: [{ eventType: 'add_to_cart', count: 3 }, { eventType: 'view', count: 10 }]
  });
  assert.deepEqual(queries, [{
    sql: 'SELECT event_type AS eventType, COUNT(*) AS count FROM events GROUP BY event_type ORDER BY event_type',
    params: []
  }]);
});

test('events returns zero and an empty list when no events match', async t => {
  const { status, body } = await analytics(t, 'events', {
    authorization: `Bearer ${token}`, results: [[]]
  });
  assert.equal(status, 200);
  assert.deepEqual(body, { totalEvents: 0, eventsByType: [] });
});

test('admin overview counts all orders and separates non-cancelled sales by currency', async t => {
  const sales = [
    { currency: 'ILS', totalSales: '9007199254740993.01' },
    { currency: 'USD', totalSales: '42.00' }
  ];
  const { status, body, queries } = await analytics(t, 'overview', {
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
  const { status, body } = await analytics(t, 'overview', {
    authorization: `Bearer ${token}`,
    results: [[{ totalCustomers: 0 }], [], []]
  });
  assert.equal(status, 200);
  assert.deepEqual(body, { totalCustomers: 0, totalOrders: 0, ordersByStatus: [], salesByCurrency: [] });
});

for (const [query, params] of [
  ['from=2024-02-01&to=2024-03-01', ['2024-02-01', '2024-03-01']],
  ['from=2000-02-29&to=2000-02-29', ['2000-02-29', '2000-02-29']],
  ['from=2026-01-01', ['2026-01-01']],
  ['to=2025-12-31', ['2025-12-31']],
  ['to=9999-12-31', []]
]) {
  test(`events filters event_time for ${query}`, async t => {
    const { status, queries } = await analytics(t, 'events', {
      authorization: `Bearer ${token}`, query, results: [[]]
    });
    assert.equal(status, 200);
    const conditions = [];
    if (query.includes('from=')) conditions.push('event_time >= ?');
    if (query.includes('to=') && params.length) conditions.push('event_time < DATE_ADD(?, INTERVAL 1 DAY)');
    const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
    assert.deepEqual(queries, [{
      sql: `SELECT event_type AS eventType, COUNT(*) AS count FROM events${where} GROUP BY event_type ORDER BY event_type`,
      params
    }]);
  });

  test(`overview filters registrations and order placements for ${query}`, async t => {
    const sales = [{ currency: 'USD', totalSales: '42.00' }, { currency: 'ILS', totalSales: '1.01' }];
    const { status, body, queries } = await analytics(t, 'overview', {
      authorization: `Bearer ${token}`,
      query,
      results: [[{ totalCustomers: 1 }], [{ status: 'pending', count: 2 }], sales]
    });
    assert.equal(status, 200);
    assert.deepEqual(body, {
      totalCustomers: 1, totalOrders: 2,
      ordersByStatus: [{ status: 'pending', count: 2 }], salesByCurrency: sales
    });
    assert.deepEqual(queries.map(q => q.params), [params, params, ['cancelled', ...params]]);
    for (const [index, column] of ['created_at', 'placed_at', 'placed_at'].entries()) {
      const conditions = index === 2 ? ['status <> ?'] : [];
      if (query.includes('from=')) conditions.push(`${column} >= ?`);
      if (query.includes('to=') && params.length) conditions.push(`${column} < DATE_ADD(?, INTERVAL 1 DAY)`);
      const where = queries[index].sql.split(' GROUP BY ')[0].split(' WHERE ')[1];
      assert.equal(where, conditions.join(' AND ') || undefined);
    }
  });
}

for (const query of [
  'from=', 'to=', 'from=2024-01-01&from=2024-01-01', 'to=2024-01-01&to=2024-02-01',
  'from=2024-2-01', 'to=2024-01-01T00:00:00Z', 'from=2023-02-29', 'to=1900-02-29',
  'from=2024-04-31', 'to=2024-13-01', 'from=0000-01-01', 'from=2025-01-01&to=2024-12-31'
]) {
  for (const endpoint of ['overview', 'events', 'trends']) {
    test(`${endpoint} rejects ${query} before querying analytics`, async t => {
      const { status, queries } = await analytics(t, endpoint, { authorization: `Bearer ${token}`, query });
      assert.equal(status, 400);
      assert.deepEqual(queries, []);
    });
  }
}

for (const [scenario, options, expected] of [
  ['missing token with invalid dates', { query: 'from=invalid' }, 401],
  ['customer with invalid dates', { authorization: `Bearer ${token}`, platformRole: 'customer', query: 'to=' }, 403],
  ['missing token', {}, 401],
  ['invalid token', { authorization: 'Bearer invalid' }, 401],
  ['disabled admin', { authorization: `Bearer ${token}`, status: 'disabled' }, 401],
  ['customer', { authorization: `Bearer ${token}`, platformRole: 'customer' }, 403]
]) {
  for (const endpoint of ['overview', 'events', 'trends']) {
    test(`${endpoint} rejects ${scenario} before querying analytics`, async t => {
      const { status, queries } = await analytics(t, endpoint, options);
      assert.equal(status, expected);
      assert.deepEqual(queries, []);
    });
  }
}
