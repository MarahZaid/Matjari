// Tries single statements against an empty schema and compares the outcome with what the design promises.
// "accept" on a statement that looks wrong records a rule the database does not enforce (see DESIGN-REVIEW.md).
import assert from 'node:assert/strict';

const fixtures = `
INSERT INTO tenants (id, name, slug) VALUES (1,'A','a'),(2,'B','b');
INSERT INTO users (id, full_name, email, password_hash) VALUES (1,'U','u@fixture.invalid','x');
INSERT INTO stores (id, tenant_id, name, slug, currency) VALUES (1,1,'SA','sa','USD'),(2,2,'SB','sb','USD');
INSERT INTO categories (id, tenant_id, store_id, name, slug) VALUES (1,1,1,'C','c'),(2,2,2,'C','c');
INSERT INTO products (id, tenant_id, store_id, sku, name, price) VALUES (1,1,1,'P-1','P',10),(2,2,2,'P-1','P',10);
INSERT INTO inventory (product_id, tenant_id, store_id, quantity_on_hand) VALUES (1,1,1,5);
INSERT INTO customers (id, user_id) VALUES (1,1);
INSERT INTO carts (id, customer_id) VALUES (1,1);
INSERT INTO orders (id, checkout_reference, tenant_id, store_id, customer_id, currency, subtotal, total_amount) VALUES (1,'r',1,1,1,'USD',10,10);`;

const order = 'INSERT INTO orders (checkout_reference, tenant_id, store_id, customer_id, currency, subtotal, shipping_amount, total_amount) VALUES';
const item = 'INSERT INTO order_items (order_id, tenant_id, store_id, product_id, product_name_snapshot, sku_snapshot, unit_price, currency, quantity, line_total) VALUES';
const probes = [
  ['reject', 1452, 'Product placed in a store of another tenant', "INSERT INTO products (tenant_id, store_id, sku, name, price) VALUES (1,2,'X','X',1)"],
  ['reject', 1452, 'Product linked to a category of another tenant', 'UPDATE products SET category_id = 2 WHERE id = 1'],
  ['reject', 1452, 'Cart item that names the wrong tenant for a product', 'INSERT INTO cart_items (cart_id, tenant_id, store_id, product_id, quantity) VALUES (1,1,1,2,1)'],
  ['reject', 1452, 'Order line with a product of another tenant', `${item} (1,1,1,2,'P','P-1',10,'USD',1,10)`],
  ['reject', 1452, 'Stock row that names the wrong tenant', 'INSERT INTO inventory (product_id, tenant_id, store_id) VALUES (2,1,1)'],
  ['reject', 1451, 'Deleting a store that has orders', 'DELETE FROM stores WHERE id = 1'],
  ['reject', 1062, 'Two stores with the same slug', "INSERT INTO stores (tenant_id, name, slug) VALUES (2,'S','sa')"],
  ['reject', 1062, 'The same SKU twice in one store', "INSERT INTO products (tenant_id, store_id, sku, name, price) VALUES (1,1,'P-1','X',1)"],
  ['reject', 1062, 'A second cart for one customer', 'INSERT INTO carts (customer_id) VALUES (1)'],
  ['reject', 3819, 'Negative price', 'UPDATE products SET price = -1 WHERE id = 1'],
  ['reject', 3819, 'More stock reserved than on hand', 'UPDATE inventory SET reserved_quantity = 6 WHERE product_id = 1'],
  ['reject', 3819, 'Lower-case SKU', "UPDATE products SET sku = 'abc' WHERE id = 1"],
  ['reject', 3819, 'Event with a store but no tenant', "INSERT INTO events (store_id, event_type) VALUES (1,'x')"],
  ['reject', 3819, 'A second row of the event rollup state', 'INSERT INTO event_rollup_state (id) VALUES (2)'],
  ['reject', 1062, 'Two totals for the same day and event type', "INSERT INTO event_daily_counts VALUES ('2026-01-01','x',1),('2026-01-01','x',2)"],
  ['reject', 1452, 'Event with a store of another tenant', "INSERT INTO events (tenant_id, store_id, event_type) VALUES (1,2,'x')", ['events', 'fk_events_store']],
  ['accept', 'D1', 'Event of a tenant that does not exist, without a store', "INSERT INTO events (tenant_id, event_type) VALUES (999,'x')"],
  ['accept', 'D2', 'Order whose total is not subtotal plus shipping', `${order} ('r',1,1,1,'USD',10,5,99)`],
  ['accept', 'D2', 'Order line whose total is not price times quantity', `${item} (1,1,1,1,'P','P-1',10,'USD',2,1)`],
  ['accept', 'D3', 'Order line in another currency than its order', `${item} (1,1,1,1,'P','P-1',10,'EUR',1,10)`],
  ['accept', 'D3', 'Payment in another currency and amount than its order', "INSERT INTO payments (order_id, amount, currency) VALUES (1,999,'EUR')"],
  ['accept', 'D4', 'Two default addresses for one customer', "INSERT INTO customer_addresses (customer_id, recipient_name, line1, city, country, is_default) VALUES (1,'a','b','c','d',1),(1,'a','b','c','d',1)"],
  ['accept', 'D5', 'Two orders for the same store and currency in one checkout', `${order} ('same',1,1,1,'USD',1,0,1),('same',1,1,1,'USD',1,0,1)`],
  ['accept', 'D6', 'Currency code that is not a currency', "UPDATE stores SET currency = '1?' WHERE id = 1"],
];

// One session for all probes. Every probe is on its own line, so an error's line number names the probe.
// The fifth value names a foreign key the probe depends on. Partitioning a table removes its foreign keys, and then
// the same statement is accepted; the report says so.
export function runProbes(server, database, model) {
  const setup = ['START TRANSACTION;', ...fixtures.trim().split('\n')], step = setup.length + 2;
  const { error, out } = server.attempt(probes.map(([, , , sql], i) => [...setup, `${sql};`, `ROLLBACK; SELECT 'done ${i}';`].join('\n')).join('\n'), database, ['--force']);
  assert.equal(out.match(/^done \d+$/gm)?.length, probes.length, `Not every probe ran on ${server.version}: ${error}`);
  const errors = new Map([...error.matchAll(/^ERROR (\d+) .*? at line (\d+): .*$/gm)].map(m => [Number(m[2]), { code: Number(m[1]), text: m[0] }]));
  const seen = new Set();
  const results = probes.map(([normal, code, what, , key], i) => {
    const lost = key && !model.tables[key[0]].fks.some(f => f.name === key[1]), expected = lost ? 'accept' : normal;
    const line = i * step + setup.length + 1, hit = errors.get(line), got = hit ? 'reject' : 'accept';
    seen.add(line);
    assert.equal(got, expected, `${what}: expected ${expected}, got ${got} on ${server.version} (${hit?.text ?? 'no error'})`);
    if (hit) assert.equal(hit.code, code, `${what}: ${hit.text}`);
    return { what, result: hit ? `rejected, error ${code}` : `accepted, not enforced by the database (${lost ? `foreign key ${key[1]} no longer exists` : code})` };
  });
  for (const [line, e] of errors) assert(seen.has(line), `Fixture failed on ${server.version}: ${e.text}`);
  return results;
}
