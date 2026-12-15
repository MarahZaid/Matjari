import test from 'node:test';
import assert from 'node:assert/strict';
import { batches, counts } from '../generators/feature4-data.mjs';

// Only materialize small test fixtures. The loader consumes one batch at a time.
function collect(options) {
  const data = {};
  for (const { table, rows } of batches(options)) (data[table] ??= []).push(...rows);
  return data;
}
const data = collect();
const unique = (rows, field) => assert.equal(new Set(rows.map(row => row[field])).size, rows.length);

test('seed 42 produces the exact 449 rows in dependency order', () => {
  const expected = { tenants: 3, stores: 6, users: 20, customers: 20, customer_addresses: 40, orders: 60, events: 300 };
  assert.deepEqual(counts, expected);
  assert.deepEqual(Object.keys(data), Object.keys(expected));
  for (const [table, n] of Object.entries(expected)) {
    assert.equal(data[table].length, n);
    assert.deepEqual(data[table].map(row => row.id), Array.from({ length: n }, (_, i) => i + 1));
  }
  assert.equal(Object.values(data).flat().length, 449);
});

test('seed and configuration are reproducible independent of batch boundaries', () => {
  assert.deepEqual(collect({ seed: 42, batchSize: 7 }), data);
  assert.deepEqual(collect(), data);
  const other = collect({ seed: 43 });
  assert.notDeepEqual(other.orders, data.orders);
  assert.notDeepEqual(other.events, data.events);
});

test('small uneven counts stream in bounded batches, including partial final batches', () => {
  const config = { tenants: 2, stores: 5, users: 7, customers: 4, customer_addresses: 9, orders: 7, events: 11 };
  const observed = {};
  for (const { table, rows } of batches({ ...config, batchSize: 3 })) {
    assert.ok(rows.length > 0 && rows.length <= 3);
    observed[table] = (observed[table] ?? 0) + rows.length;
  }
  assert.deepEqual(observed, config);
  const addresses = collect(config).customer_addresses;
  for (let id = 1; id <= config.customers; id++) {
    assert.equal(addresses.filter(row => row.customer_id === id && row.is_default === 1).length, 1);
  }
});

test('invalid counts, unsafe batch sizes and unknown options fail before generation', () => {
  for (const config of [{ seed: -1 }, { seed: 2 ** 32 }, { users: 1 }, { stores: 2 },
    { customer_addresses: 19 }, { events: 0 }, { orders: 1.5 }, { batchSize: 0 },
    { batchSize: 1001 }, { tenants: NaN }, { unknown: 1 }]) {
    assert.throws(() => batches(config).next(), RangeError);
  }
});

test('unique slugs, accounts and addresses preserve global customer ownership', () => {
  unique(data.tenants, 'slug');
  unique(data.stores, 'slug');
  unique(data.users, 'email');
  unique(data.customers, 'user_id');
  for (const store of data.stores) assert.ok(data.tenants[store.tenant_id - 1]);
  for (const user of data.users) {
    assert.match(user.email, /@example\.invalid$/);
    assert.doesNotMatch(user.password_hash, /^\$2/);
  }
  for (const customer of data.customers) {
    assert.equal(data.users[customer.user_id - 1].platform_role, 'customer');
    assert.ok(!('tenant_id' in customer));
    const addresses = data.customer_addresses.filter(row => row.customer_id === customer.id);
    assert.equal(addresses.length, 2);
    assert.equal(addresses.filter(row => row.is_default === 1).length, 1);
  }
  assert.ok(data.customers.some(customer =>
    new Set(data.orders.filter(order => order.customer_id === customer.id).map(order => order.tenant_id)).size > 1));
});

test('orders and events reference existing customers and matching tenant/store pairs', () => {
  for (const row of [...data.orders, ...data.events]) {
    const customer = data.customers[row.customer_id - 1];
    assert.equal(customer.id, row.customer_id);
    assert.equal(data.stores[row.store_id - 1].tenant_id, row.tenant_id);
    const time = row.placed_at ?? row.event_time;
    assert.ok(time >= customer.created_at && time >= '2026-01-01' && time < '2026-07-01');
    assert.equal(new Date(time.replace(' ', 'T') + 'Z').toISOString(), time.replace(' ', 'T') + 'Z');
  }
});

test('orders cover all statuses and both currencies with exact cent arithmetic', () => {
  unique(data.orders, 'checkout_reference');
  const cents = amount => {
    assert.match(amount, /^\d+\.\d{2}$/);
    return BigInt(amount.replace('.', ''));
  };
  const sales = new Map();
  for (const order of data.orders) {
    assert.equal(order.checkout_reference.length, 36);
    assert.equal(order.currency, data.stores[order.store_id - 1].currency);
    assert.equal(cents(order.subtotal) + cents(order.shipping_amount), cents(order.total_amount));
    assert.equal(order.payment_status, ['pending', 'cancelled'].includes(order.status) ? 'unpaid' : 'paid');
    if (order.status !== 'cancelled') {
      sales.set(order.currency, (sales.get(order.currency) ?? 0n) + cents(order.total_amount));
    }
  }
  assert.deepEqual(new Set(data.orders.map(order => order.status)),
    new Set(['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled']));
  assert.deepEqual(sales, new Map([['ILS', 794786n], ['USD', 541776n]]));
});

test('events cover all six categories and leave gaps for the daily chart', () => {
  const types = {};
  for (const row of data.events) types[row.event_type] = (types[row.event_type] ?? 0) + 1;
  assert.deepEqual(types, {
    page_view: 59, product_view: 93, search: 55, add_to_cart: 32, checkout_started: 32, purchase: 29
  });
  const dates = new Set(data.events.map(row => row.event_time.slice(0, 10)));
  assert.equal(dates.size, 132);
});
