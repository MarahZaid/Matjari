// S6A only. Opaque in-memory handles and fixed row projections, no SQL client.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createReader} from '../routed.mjs';
import {shardForTenant} from '../router.mjs';

const tenants = ['18446744073709551614', '18446744073709551615'];
const customerId = '9007199254740993';
const day = '2026-04-01';
const dates = {from: day, to: day};
const totals = {currency: 'USD', n: '3', gross: '10.01'};
const status = 'delivered';
const eventType = 'purchase';

function projections(i) {
  const scope = {tenantId: tenants[i], storeId: String(10+i)};
  const orderId = ['9007199254740992', '9007199254740993'][i];
  const key = {...scope, orderId};
  const product = {...scope, productId: String(20+i), currency: 'USD', name: 'Item '+i};
  const money = {currency: 'USD', n: i ? '2' : '1', gross: i ? '8.00' : '2.01'};
  const total = i ? '4.00' : '2.01';
  const order = {...key, customerId, status, paymentStatus: 'paid', currency: 'USD',
    total, placedAt: day+' 12:00:00.000'};
  return {
    scope: [scope], merchantHistory: [order], orderDetail: [order],
    items: [{...key, itemId: String(30+i), productId: product.productId, quantity: '1',
      currency: 'USD', price: total, total}],
    payments: [{...key, paymentId: String(40+i), method: 'cash', paymentState: 'paid',
      currency: 'USD', amount: total}],
    merchantSales: [{...money, status, paid: money.gross}],
    products: [{...product, price: total, active: '1', onHand: '7', reserved: '1', available: '6'}],
    tenantEvents: [{eventType, n: money.n}],
    orderCounts: [{status, n: money.n}], revenue: [money], averageOrder: [money],
    daily: [{...money, orderDay: day}], distinctBuyers: [{customerId}],
    customerHistory: [order], topProducts: [{...product, units: money.n, gross: money.gross}],
    eventCounts: [{ownership: 'tenant', eventType, n: money.n},
      ...i ? [] : [{ownership: 'global', eventType: 'visit', n: '1'}]],
  };
}
const data = [projections(0), projections(1)];

function local(i) {
  const d = data[i];
  const auth = {...d.scope[0], userId: String(50+i)};
  return [
    ['merchantHistory', auth, {rows: d.merchantHistory, nextCursor: null}],
    ['merchantSales', {...auth, ...dates}, d.merchantSales],
    ['products', auth, {rows: d.products, nextCursor: null}],
    ['orderDetail', {...auth, orderId: d.orderDetail[0].orderId},
      {order: d.orderDetail[0], items: d.items, payments: d.payments}],
    ['tenantEvents', {tenantId: auth.tenantId, userId: auth.userId, ...dates}, d.tenantEvents],
  ];
}
const globalCases = [
  ['orderCounts', dates, {total: '3', byStatus: [{status, n: '3'}]}],
  ['revenue', dates, [totals]],
  ['daily', dates, [{orderDay: day, ...totals}]],
  ['distinctBuyers', dates, {count: '1'}],
  ['averageOrder', dates, [{currency: 'USD', n: '3', average: '3.34'}]],
  ['eventCounts', dates, [{ownership: 'global', eventType: 'visit', n: '1'},
    {ownership: 'tenant', eventType, n: '3'}]],
  ['topProducts', {...dates, limit: 2}, [data[1].topProducts[0], data[0].topProducts[0]]],
  ['customerHistory', {customerId, limit: 1},
    {rows: data[1].customerHistory, nextCursor: '9007199254740993'}],
];

function pair() {
  const calls = [];
  const handles = [Symbol('even'), Symbol('odd')];
  const state = {fault: null, calls};
  function identify(handle) {
    const shard = handles.indexOf(handle);
    assert.ok(shard >= 0, 'Unexpected handle or stale session');
    return {shard, identity: shard ? state.oddIdentity : 'even', verified: true,
      database: shard ? 't06_lab_odd' : 't06_lab_even', transport: 'private-unix'};
  }
  state.oddIdentity = 'odd-original';
  state.reader = () => createReader({
    sessions: new Map(handles.flatMap((h,i) => i && state.fault === 'missing' ? [] : [[i,h]])),
    verify(handle) {
      const claim = identify(handle);
      if (claim.shard && state.fault === 'connect') throw new Error('Shard 1 unavailable');
      return claim;
    },
    async execute(handle, stmt, signal) {
      const {shard, identity} = identify(handle);
      calls.push([shard, stmt.key]);
      if (shard && state.fault === 'disconnect') throw new Error('Shard 1 disconnected');
      if (shard && state.fault === 'timeout') {
        signal.addEventListener('abort', () => { state.aborted = true; }, {once: true});
        state.stalled();
        return new Promise(() => {});
      }
      let rows = structuredClone(data[shard][stmt.key]);
      if (stmt.key === 'scope' && stmt.params.length === 2) rows = [{tenantId: tenants[shard]}];
      if (shard && state.fault === 'foreign' && stmt.key === 'products') rows[0].tenantId = '3';
      if (shard && state.fault === 'partial') {
        await state.evenDone;
        throw new Error('Shard 1 lost after even response');
      }
      if (shard && stmt.key === 'orderDetail') {
        state.afterHeader?.();
        state.afterHeader = null;
      }
      if (!shard) state.returned?.();
      return {shard, identity, key: stmt.key, complete: true, rowCount: rows.length, rows};
    },
  });
  state.recover = () => {
    state.fault = null;
    handles[1] = Symbol('recovered');
    state.oddIdentity = 'odd-recovered';
    return state.reader();
  };
  return state;
}

async function correct(state, read, cases, owners) {
  for (const [name, args, expected] of cases) {
    state.calls.length = 0;
    const {result, trace} = await read(name, args);
    assert.deepEqual(result, expected, name);
    assert.deepEqual([...new Set(state.calls.map(([i]) => i))].sort(), owners);
    assert.deepEqual(trace.map(r => [r.shard,r.key]), [...state.calls].sort((a,b) => a[0]-b[0]));
  }
}

async function healthy(state, read) {
  for (const i of [0,1]) await correct(state, read, local(i), [i]);
  await correct(state, read, globalCases, [0,1]);
}

for (const fault of ['connect', 'missing', 'disconnect']) {
  test('shard1 '+fault+' isolates odd tenants and recovery restores all contracts', async () => {
    const state = pair();
    const initial = state.reader();
    await healthy(state, initial);
    state.fault = fault;
    const read = fault === 'missing' ? state.reader() : initial;
    const error = {connect: /Shard 1 unavailable/, missing: /Missing shard 1/,
      disconnect: /Shard 1 disconnected/}[fault];
    await correct(state, read, local(0), [0]);
    for (const [name, args] of [...local(1), ...globalCases]) {
      state.calls.length = 0;
      await assert.rejects(read(name, args), error);
      const expected = fault !== 'disconnect' ? [] : args.tenantId ? [1] : [0,1];
      assert.deepEqual(state.calls.map(([i]) => i).sort(), expected);
    }
    await correct(state, read, local(0), [0]);
    const recovered = state.recover();
    await assert.rejects(initial('orderCounts', dates), /stale session/);
    await healthy(state, recovered);
  });
}

test('all global contracts reject even after a good shard0 response', async () => {
  const state = pair();
  const read = state.reader();
  state.fault = 'partial';
  for (const [name,args] of globalCases) {
    state.calls.length = 0;
    state.evenDone = new Promise(resolve => { state.returned = resolve; });
    await assert.rejects(read(name,args), /lost after even response/);
    assert.deepEqual(state.calls.map(([i]) => i).sort(), [0,1]);
  }
});

for (const entry of [local(1)[0], globalCases[1]]) {
  test('mock deadline expires only shard1 during '+entry[0], async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    const state = pair();
    const read = state.reader();
    state.fault = 'timeout';
    const stalled = new Promise(resolve => { state.stalled = resolve; });
    const failed = assert.rejects(read(entry[0],entry[1]), /Timeout on shard 1/);
    await stalled;
    // Drain the healthy peer’s promise chain before advancing the shared fake clock.
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(10000);
    await failed;
    assert.equal(state.aborted, true);
    assert.deepEqual(state.calls.map(([i]) => i).sort(), entry[1].tenantId ? [1] : [0,1]);
    state.calls.length = 0;
    await assert.rejects(read('revenue',dates), /Expired shard session 1/);
    assert.deepEqual(state.calls, []);
    await correct(state, read, local(0), [0]);
    await healthy(state, state.recover());
  });
}

test('maximum unsigned IDs retain exact scope even for same-parity substitutions', async () => {
  assert.deepEqual(tenants.map(shardForTenant), [0,1]);
  const state = pair();
  const read = state.reader();
  const args = local(1)[2][1];
  state.fault = 'foreign';
  await assert.rejects(read('products', args), /Foreign tenantId/);
  state.calls.length = 0;
  for (const tenantId of [Number.MAX_SAFE_INTEGER+1, '18446744073709551616', '01']) {
    await assert.rejects(read('products', {...args, tenantId}));
  }
  assert.deepEqual(state.calls, []);
});

test('failure during order detail suppresses the partially assembled order', async () => {
  const state = pair();
  const read = state.reader();
  const [,args] = local(1)[3];
  // Drop the odd connection after the order header has been returned.
  state.afterHeader = () => { state.fault = 'disconnect'; };
  await assert.rejects(read('orderDetail', args), /Shard 1 disconnected/);
  assert.deepEqual(state.calls, [[1,'scope'], [1,'orderDetail'], [1,'items']]);
  await correct(state, read, local(0), [0]);
  await healthy(state, state.recover());
});
