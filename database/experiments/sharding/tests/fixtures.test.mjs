import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fixtures } from '../fixtures.mjs';
import { plan, destinations } from '../placement.mjs';

const report = JSON.parse(readFileSync(new URL('../../../../docs/db102/sharding/evidence/s3b.json',
  import.meta.url), 'utf8'));

function* changed(table, patch) {
  let edited = false;
  for (const [name, row] of fixtures(20)) {
    if (table === name && !edited) {
      edited = true;
      yield [name, { ...row, ...patch }];
    } else yield [name, row];
  }
}

test('two complete independent streams match every checked-in count and digest', () => {
  assert.deepEqual(plan(), report);
  assert.deepEqual(plan(), report);
  assert.equal(report.baseline.tables.orders.rows, 1000);
  assert.equal(report.baseline.tables.events.rows, 4000);
  assert.equal(report.physicalShardRows, report.baseline.rows + report.sharedRows);
  assert.equal(report.singleOwnerRows, 8011);
  assert.equal(report.sharedRows, 774);
  for (const table of ['carts', 'cart_items', 'checkout_requests']) {
    assert.equal(report.baseline.tables[table].rows, 0);
  }
});

test('shared snapshots match, membership spans shards and shoppers cross stores', () => {
  for (const table of report.sharedTables) {
    for (const target of [report.shard0, report.shard1]) {
      assert.deepEqual(target.tables[table], report.baseline.tables[table]);
    }
  }
  assert.equal(report.multiShardUsers, 1);
  assert.equal(report.crossShardCustomers, 192);
  const loads = Object.values(report.ordersByTenant).sort((a, b) => b - a);
  assert.equal(loads[0] + loads[1], 702);
  assert.ok(loads.at(-1) > 0);
});

test('payments follow the parent even when both IDs suggest the other shard', () => {
  let order, contrary = 0, globals = 0;
  for (const [table, row] of fixtures()) {
    if (row.id) assert.ok(BigInt(row.id) > 9007199254740991n);
    if (table === 'orders') order = row;
    if (table === 'payments') {
      const owner = BigInt(order.tenant_id) % 2n;
      assert.deepEqual(destinations(table, row, order), [owner === 0n ? 0 : 1]);
      if (BigInt(row.id) % 2n !== owner && BigInt(row.order_id) % 2n !== owner) contrary++;
    }
    if (table === 'events' && row.tenant_id === null) {
      globals++;
      assert.deepEqual(destinations(table, row), [0]);
    }
  }
  assert.ok(contrary > 0);
  assert.equal(globals, 10);
});

test('reject missing, duplicated and incorrectly routed rows', () => {
  for (const [target, bad] of [['users', [0]], ['orders', []], ['orders', [0, 0]],
    ['orders', [0]], ['payments', [0]], ['events', [1]]]) {
    assert.throws(() => plan(fixtures(20), (t, r, order) =>
      t === target ? bad : destinations(t, r, order)), /Invalid placement/);
  }
});

test('reject duplicate IDs, broken references, scoped keys and duplicate unique keys', () => {
  for (const [table, patch, error] of [
    ['users', { id: '9007199254740993' }, /unordered ID/],
    ['customers', { user_id: '1' }, /Foreign key/],
    ['products', { category_id: '2' }, /Foreign key/],
    ['inventory', { store_id: '3' }, /Foreign key/],
    ['order_items', { order_id: '4' }, /Foreign key/],
    ['payments', { order_id: '1' }, /Payment parent/],
    ['tenants', { slug: 'merchant-1' }, /Duplicate key/],
  ]) assert.throws(() => plan(changed(table, patch)), error);
});

test('reject invalid types, constraints, amounts and global-event scope', () => {
  for (const [table, patch, error] of [
    ['orders', { status: 'unknown' }, /Invalid orders.status/],
    ['orders', { currency: 'US' }, /Currency/],
    ['products', { price: '123456789012.00' }, /Invalid products.price/],
    ['products', { sku: 'bad sku' }, /SKU/],
    ['inventory', { reserved_quantity: 999 }, /Stock/],
    ['events', { store_id: '1' }, /Global event scope/],
    ['payments', { amount: '0.00' }, /Payment amount/],
    ['order_items', { quantity: 0 }, /Line amount/],
    ['stores', { tenant_id: null }, /Invalid stores.tenant_id/],
    ['tenants', { id: '18446744073709551616' }, /Invalid tenants.id/],
  ]) assert.throws(() => plan(changed(table, patch)), error);
});

test('lazy generation, immutable rows and no residual fixture files after abort', () => {
  const root = new URL('../', import.meta.url);
  const before = readdirSync(root, { recursive: true });
  const stream = fixtures(200000);
  assert.equal(stream.next().value[0], 'tenants');
  assert.ok(stream.return().done);
  let closed = false;
  function* interrupted() {
    try { yield* fixtures(20); } finally { closed = true; }
  }
  assert.throws(() => plan(interrupted(), (t, row, order) => {
    if (t === 'users') row.email = 'changed';
    return destinations(t, row, order);
  }), TypeError);
  assert.ok(closed);
  assert.deepEqual(readdirSync(root, { recursive: true }), before);
});
