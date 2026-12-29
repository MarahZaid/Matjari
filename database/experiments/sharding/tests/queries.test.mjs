import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtures } from '../fixtures.mjs';
import { queryPlan, statuses } from '../queries.mjs';
import { createReader } from '../routed.mjs';
import { shardForTenant } from '../router.mjs';

const data = {};
for (const [table, row] of fixtures()) (data[table] ??= []).push(row);
const local = i => ({
  tenantId: data.tenants[i].id, storeId: data.stores[i].id, userId: data.tenant_memberships[i].user_id,
});
const date = {from: '2026-01-01', to: '2026-12-31'};
const header = o => ({tenantId: o.tenant_id, storeId: o.store_id, orderId: o.id, customerId: o.customer_id,
  status: o.status, paymentStatus: o.payment_status, currency: o.currency, total: o.total_amount, placedAt: o.placed_at});
const scope = ({tenantId, storeId}) => ({tenantId, storeId});
const shardOf = r => r.tenant_id === null ? 0 : shardForTenant(r.tenant_id);

// Fake attestations are issued only for these opaque handles. No database client is involved.
function fake(answer, mutate = r => r, changeIdentity = v => v) {
  const sessions = new Map([[0, Symbol()], [1, Symbol()]]);
  const claims = new Map([...sessions].map(([shard, handle]) => [handle, {shard,
    database: shard ? 't06_lab_odd' : 't06_lab_even', transport: 'private-unix',
    verified: true, identity: 'fake-' + shard}]));
  const calls = [];
  const read = createReader({sessions, verify: handle => changeIdentity(claims.get(handle)),
    execute: async (handle, stmt) => {
      const {shard, identity} = claims.get(handle);
      calls.push({shard, ...stmt});
      assert.ok(Object.isFrozen(stmt.params));
      const rows = await answer(shard, stmt);
      return mutate({shard, identity, key: stmt.key, complete: true, rowCount: rows.length, rows});
    }});
  return {read, calls};
}

test('local history uses only one shard, scoped membership, bound cursor and status', async () => {
  for (const i of [0, 1]) {
    const args = local(i);
    const order = header(data.orders[i]);
    const cursor = '18446744073709551615';
    const {read, calls} = fake((_, stmt) => stmt.key === 'scope' ? [scope(args)] : [order]);
    const {result, trace} = await read('merchantHistory', {...args, cursor, status: order.status, limit: 5});
    assert.deepEqual(result.rows, [order]);
    assert.deepEqual(trace.map(t => t.shard), [1 - i, 1 - i]);
    assert.deepEqual(calls[0].params, [args.tenantId, args.userId, args.storeId]);
    assert.deepEqual(calls[1].params, [args.tenantId, args.storeId, cursor, order.status, 6]);
    assert.match(calls[0].sql, /tenant_memberships.*status='active'/);
    for (const c of calls) {
      assert.match(c.sql, /tenant_id=CAST\(\? AS UNSIGNED\)/);
      assert.ok(!c.sql.includes(args.tenantId));
    }
  }
});

test('invalid identifiers and SQL fragments never dispatch', async () => {
  const {read, calls} = fake(() => []);
  for (const tenantId of [undefined, '0', -1, 9007199254740992, '2 OR 1', '18446744073709551616']) {
    await assert.rejects(read('products', {...local(0), tenantId}));
  }
  for (const args of [{storeId: '2;DROP'}, {status: "paid' OR 1"}, {limit: 101}, {sql: 'SELECT 1'}]) {
    await assert.rejects(read('merchantHistory', {...local(0), ...args}));
  }
  await assert.rejects(read('raw'));
  await assert.rejects(read('orderDetail', local(0)));
  await assert.rejects(read('revenue', {from: '2026-02-29'}));
  await assert.rejects(read('daily', {from: date.to, to: date.from}));
  assert.equal(calls.length, 0);
});

test('store, membership, order and product scope fail closed even on the same shard', async () => {
  const a = local(0), other = local(2);
  const missing = fake(() => []);
  await assert.rejects(missing.read('merchantHistory', {...a, storeId: other.storeId}), /foreign/);
  assert.equal(missing.calls.length, 1);
  await assert.rejects(fake(() => [scope(other)]).read('products', a), /Foreign/);
  const guarded = fake((_, stmt) => stmt.key === 'scope' ? [scope(a)] : []);
  await assert.rejects(guarded.read('products', {...a, productId: data.products[24].id}), /foreign/);
  await assert.rejects(guarded.read('orderDetail', {...a, orderId: data.orders[1].id}), /foreign/);
  assert.ok(!guarded.calls.some(c => c.key === 'payments'));
  const leak = fake((_, stmt) => stmt.key === 'scope' ? [scope(a)] : [header(data.orders[1])]);
  await assert.rejects(leak.read('merchantHistory', a), /Foreign/);
});

test('detail uses separate scoped item and payment queries without a join fanout', async () => {
  const a = local(0), o = header(data.orders[0]), i = data.order_items[0], p = data.payments[0];
  const key = {...scope(a), orderId: o.orderId};
  const rows = {scope: [scope(a)], orderDetail: [o], items: [{...key, itemId: i.id, productId: i.product_id,
    quantity: String(i.quantity), currency: i.currency, price: i.unit_price, total: i.line_total}],
    payments: [{...key, paymentId: p.id, method: p.method, paymentState: p.status, currency: p.currency, amount: p.amount}]};
  const {read, calls} = fake((_, s) => rows[s.key]);
  const {result} = await read('orderDetail', {...a, orderId: o.orderId});
  assert.equal(result.payments[0].amount, o.total);
  assert.equal(result.items[0].itemId, i.id);
  for (const q of calls.slice(1)) {
    assert.deepEqual(q.params, [a.tenantId, a.storeId, o.orderId]);
    assert.match(q.sql, /WHERE o.tenant_id=.*o.store_id=.*o.id=/);
  }
  assert.match(calls.at(-1).sql, /payments p ON p.order_id=o.id/);
});

test('inventory SQL has scoped left join, ascending cursor and stock arithmetic', async () => {
  const a = local(0), p = data.products[1];
  const {read, calls} = fake((_, s) => s.key === 'scope' ? [scope(a)] : [{...scope(a), productId: p.id,
    name: p.name, currency: p.currency, price: p.price, active: '1', onHand: '101', reserved: '1', available: '100'}]);
  const {result} = await read('products', {...a, cursor: data.products[0].id});
  assert.equal(result.rows[0].available, '100');
  assert.match(calls[1].sql, /LEFT JOIN inventory i ON i.tenant_id=p.tenant_id AND i.store_id=p.store_id AND i.product_id=p.id/);
  assert.match(calls[1].sql, /quantity_on_hand-i.reserved_quantity/);
  assert.match(calls[1].sql, /p.id>CAST.*ORDER BY p.id LIMIT/);
});

test('bound inclusive stored dates, maximum day, paid and gross are distinct filters', async () => {
  const a = local(0), {read, calls} = fake((_, s) => s.key === 'scope' ? [scope(a)] : []);
  await read('merchantSales', {...a, ...date});
  assert.deepEqual(calls[1].params, [a.tenantId, a.storeId, date.from, date.to]);
  assert.match(calls[1].sql, /status<>'cancelled'.*payment_status='paid'.*GROUP BY o.currency,o.status/);
  assert.match(calls[1].sql, /placed_at >= \? AND o.placed_at < DATE_ADD\(\?, INTERVAL 1 DAY\)/);
  await assert.rejects(read('merchantSales', {...a, from: '2024-01-01', to: date.to}));
  const events = queryPlan('tenantEvents', {tenantId: a.tenantId, userId: a.userId, from: date.from, to: '9999-12-31'});
  assert.deepEqual(events.statements[1].params, [a.tenantId, date.from]);
  assert.doesNotMatch(events.statements[1].sql, /DATE_ADD/);
  assert.match(events.statements[1].sql, /e.tenant_id=CAST.*event_time >=/);
});

const group = (rows, key) => Map.groupBy(rows, key);
const sold = o => o.status !== 'cancelled';
const cents = money => BigInt(money.replace('.', ''));
const money = n => String(n / 100n) + '.' + String(n % 100n).padStart(2, '0');
function summaries(orders, daily = false) {
  const groups = group(daily ? orders : orders.filter(sold), o => (daily ? o.placed_at.slice(0, 10) : '') + o.currency);
  return [...groups.keys()].sort().map(key => {
    const values = groups.get(key);
    const sum = values.filter(sold).reduce((n, o) => n + cents(o.total_amount), 0n);
    return {...(daily ? {orderDay: key.slice(0, 10)} : {}), currency: key.slice(-3), n: String(values.length), gross: money(sum)};
  });
}

test('all smoke orders reconcile by status, currency, day and distinct buyer', async () => {
  const {read, calls} = fake((shard, s) => {
    const orders = data.orders.filter(o => shardOf(o) === shard);
    if (s.key === 'orderCounts') return [...group(orders, o => o.status)].map(([status, a]) => ({status, n: String(a.length)}));
    if (s.key === 'distinctBuyers') return [...new Set(orders.filter(sold).map(o => o.customer_id))].map(customerId => ({customerId}));
    return summaries(orders, s.key === 'daily');
  });
  const counts = (await read('orderCounts')).result;
  assert.equal(counts.total, '1000');
  assert.deepEqual(counts.byStatus, statuses.map(status => ({status, n: String(data.orders.filter(o => o.status === status).length)})));
  for (const key of ['revenue', 'daily']) {
    const {result, trace} = await read(key, date);
    assert.deepEqual(result, summaries(data.orders, key === 'daily'));
    assert.deepEqual(trace.map(t => t.shard), [0, 1]);
  }
  assert.deepEqual((await read('distinctBuyers')).result, {count: '247'});
  assert.match(calls.at(-1).sql, /SELECT DISTINCT o.customer_id.*status<>'cancelled'/);
  assert.ok(calls.every(q => !q.sql.includes('FROM customers')));
});

test('weighted average uses exact cents, unequal populations and half-up rounding', async () => {
  const {read} = fake(shard => [
    {currency: 'USD', n: shard ? '10' : '100', gross: shard ? '2000.00' : '10000.00'},
    {currency: 'ILS', n: '1', gross: shard ? '0.01' : '0.00'},
    {currency: 'JOD', n: '10000000000000000', gross: '900719925474099200.00'},
  ]);
  assert.deepEqual((await read('averageOrder')).result, [
    {currency: 'ILS', n: '2', average: '0.01'}, {currency: 'JOD', n: '20000000000000000', average: '90.07'},
    {currency: 'USD', n: '110', average: '109.09'},
  ]);
  assert.deepEqual((await fake(() => []).read('averageOrder')).result, []);
});

test('customer ID cursor is applied on both shards before a single global page cut', async () => {
  const customerId = data.orders[0].customer_id;
  const all = data.orders.filter(o => o.customer_id === customerId).reverse().map(header);
  const {read} = fake((shard, s) => all.filter(o => shardForTenant(o.tenantId) === shard &&
    (s.params.length === 2 || BigInt(o.orderId) < BigInt(s.params[1]))).slice(0, s.params.at(-1)));
  const found = [];
  let cursor;
  do {
    const {result} = await read('customerHistory', {customerId, limit: 2, ...(cursor ? {cursor} : {})});
    found.push(...result.rows);
    cursor = result.nextCursor;
  } while (cursor && found.length <= all.length);
  assert.deepEqual(found, all);
  assert.equal(new Set(all.map(r => shardForTenant(r.tenantId))).size, 2);
});

test('global top products use numeric tie-breaks and offset plus limit on both shards', async () => {
  const {read, calls} = fake(shard => (shard ? ['9007199254740994', '9007199254740996'] :
    ['9007199254740993', '9007199254740995']).map(productId => ({
    ...scope(local(1 - shard)), productId, units: '20', name: 'X', gross: '9.00', currency: 'USD',
  })));
  const {result} = await read('topProducts', {offset: 1, limit: 2});
  assert.deepEqual(result.map(r => r.productId), ['9007199254740994', '9007199254740995']);
  for (const c of calls) {
    assert.deepEqual(c.params, [3]);
    assert.match(c.sql, /status<>'cancelled'.*ORDER BY SUM\(i.quantity\) DESC,i.product_id,i.currency LIMIT/);
  }
});

test('event ownership counts the ten global events once', async () => {
  const {read} = fake(shard => [...group(data.events.filter(e => shardOf(e) === shard),
    e => (e.tenant_id ? 'tenant' : 'global') + ':' + e.event_type)]
    .map(([id, events]) => {
      const [ownership, eventType] = id.split(':');
      return {ownership, eventType, n: String(events.length)};
    }));
  const {result} = await read('eventCounts');
  assert.equal(result.reduce((n, r) => n + BigInt(r.n), 0n), 4000n);
  assert.equal(result.find(r => r.ownership === 'global').n, '10');
  await assert.rejects(fake(() => [{ownership: 'global', eventType: 'x', n: '1'}]).read('eventCounts'));
});

test('no baseline, TCP, unverified, shared, substituted or missing sessions', async () => {
  for (const altered of [{database: 't06_lab_baseline'}, {transport: 'tcp'}, {verified: false}, {identity: 'same'}]) {
    const {read, calls} = fake(() => [], r => r, claim => ({...claim, ...altered}));
    await assert.rejects(read('orderCounts'));
    assert.equal(calls.length, 0);
  }
  let i = 0;
  await assert.rejects(fake(() => [], r => r, c => ({...c, identity: String(i++)})).read('orderCounts'));
  const missing = createReader({sessions: new Map(), verify() {}, execute() { assert.fail(); }});
  await assert.rejects(missing('orderCounts'), /Missing shard/);
  assert.throws(() => createReader({sessions: new Map([['baseline', {}]])}));
});

test('errors, malformed values and truncated shard replies suppress global results', async () => {
  const answer = () => [{currency: 'USD', n: '1', gross: '1.00'}];
  for (const change of [{complete: false}, {rowCount: 2}, {identity: 'other'}, {key: 'wrong'},
    {shard: 0}, {rows: [{}]}, {rows: [{currency: 'USD', n: '1', gross: 1}]}]) {
    await assert.rejects(fake(answer, r => r.shard ? {...r, ...change} : r).read('revenue'));
  }
  await assert.rejects(fake(shard => {
    if (shard === 1) throw new Error('Unavailable');
    return answer();
  }).read('revenue'), /Unavailable/);
});

test('a stalled executor fails the whole request and its session cannot be reused', async () => {
  let aborted = false;
  const read = createReader({
    sessions: new Map([[0, {}], [1, {odd: true}]]), timeoutMs: 20,
    verify: h => ({identity: h.odd ? 'b' : 'a', shard: h.odd ? 1 : 0, verified: true,
      database: h.odd ? 't06_lab_odd' : 't06_lab_even', transport: 'private-unix'}),
    execute(h, statement, signal) {
      if (!h.odd) return {rows: [], rowCount: 0, complete: true, shard: 0, key: statement.key, identity: 'a'};
      signal.addEventListener('abort', () => { aborted = true; });
      return new Promise(() => {});
    },
  });
  await assert.rejects(read('daily'), /Timeout on shard 1/);
  assert.equal(aborted, true);
  await assert.rejects(read('daily'), /Expired shard session/);
});

test('foreign customer rows and repeated product candidates are rejected', async () => {
  const o = data.orders[0];
  await assert.rejects(fake(shard => shard ? [header(o)] : [])
    .read('customerHistory', {customerId: data.customers[1].id}), /Foreign customerId/);
  await assert.rejects(fake(shard => [{...scope(local(1 - shard)), productId: '123',
    name: 'Duplicate', currency: 'USD', units: '1', gross: '1.00'}]).read('topProducts'), /multiple shards/);
});

test('all catalog statements are read-only, fully bound and free of connection targets', () => {
  const a = local(0);
  for (const [key, args] of Object.entries({
    merchantHistory: a, products: a, orderDetail: {...a, orderId: data.orders[0].id},
    merchantSales: {...a, ...date}, tenantEvents: {tenantId: a.tenantId, userId: a.userId},
    customerHistory: {customerId: data.customers[0].id}, orderCounts: date, daily: date, revenue: date,
    topProducts: date, averageOrder: date, distinctBuyers: date, eventCounts: date,
  })) {
    for (const statement of queryPlan(key, args).statements) {
      assert.match(statement.sql, /^SELECT /);
      assert.doesNotMatch(statement.sql, /;|--|\/\*|\b(?:INTO|FOR UPDATE|USE|DELETE|UPDATE|INSERT|DROP)\b|matjari_|t06_lab_/i);
      assert.equal(statement.sql.split('?').length - 1, statement.params.length);
      assert.ok(statement.params.every(p => p !== undefined));
      assert.ok(!statement.sql.includes(date.from));
    }
  }
});
