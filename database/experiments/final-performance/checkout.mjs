// Complete checkouts through the real API, on a disposable database (see target.mjs). It creates orders and does not remove them.
//   PERF_DB_SOCKET=… PERF_AUTHORIZATION=… node checkout.mjs --label=<name> --out=<folder> [--clients=1,4,8] [--samples=100] [--seconds=5]
//     [--connections=10] [--source=<apps/api/src of another commit>]
// Timed: only POST /api/checkout. Filling the cart is not. Afterwards every order is compared with what was in the cart, with stock,
// stock movements, payment and purchase event, in exact cents. A run with one difference fails, whatever its speed.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fillCart, setStock } from '../t01-t05/fixtures.mjs';
import { context, drive, numbers, options, reserve, root } from './run.mjs';
import { recorded, serve } from './record.mjs';
import { summary, verdict } from './stats.mjs';
import { closeTarget, openTarget } from './target.mjs';

const jwt = createRequire(join(root, 'apps/api/package.json'))('jsonwebtoken'), secret = `${randomUUID()}${randomUUID()}`, STOCK = 1_000_000, targetMs = 1000;
const rows = async (db, sql, p) => (await db.query(sql, p))[0], cents = x => BigInt(String(x).replace('.', ''));

export async function measureCheckout({ target, source, clients, samples, seconds, log = console.log }) {
  const { admin } = target, { createApp } = await import(pathToFileURL(join(source, 'app.js'))), db = recorded(target.api), server = await serve(createApp({ db, jwtSecret: secret, logError: () => {} }));
  try {
    const most = Math.max(...clients), shoppers = await rows(admin, "SELECT CAST(c.id AS CHAR) AS customerId, CAST(c.user_id AS CHAR) AS userId, CAST(MIN(a.id) AS CHAR) AS addressId FROM customers c JOIN users u ON u.id=c.user_id AND u.status='active' JOIN customer_addresses a ON a.customer_id=c.id GROUP BY c.id, c.user_id ORDER BY c.id LIMIT ?", [most + 1]);
    assert(shoppers.length > most, 'Too few customers with an address'); const stranger = shoppers.pop();
    const products = await rows(admin, `SELECT CAST(p.id AS CHAR) AS id, CAST(p.store_id AS CHAR) AS store, CAST(p.tenant_id AS CHAR) AS tenant, CAST(p.price AS CHAR) AS price FROM (SELECT p.*, ROW_NUMBER() OVER (PARTITION BY p.store_id ORDER BY p.id) AS n FROM products p JOIN stores s ON s.id=p.store_id AND s.status='active' JOIN tenants t ON t.id=s.tenant_id AND t.status='active' JOIN inventory i ON i.product_id=p.id WHERE p.active=1 AND p.store_id<=(SELECT id FROM stores ORDER BY id LIMIT 1 OFFSET 5)) p WHERE n<=4 ORDER BY n, store_id`);
    const stores = [...new Set(products.map(p => p.store))]; assert(stores.length >= 3 && products.length >= 10, 'Too few products to sell');
    for (const p of products) await setStock(admin, p.id, STOCK);
    const sold = new Map(), orders = [], results = [], token = id => `Bearer ${jwt.sign({}, secret, { subject: id, expiresIn: '6h' })}`;
    const call = async (path, user, { key, body, id = randomUUID() } = {}) => { const r = await fetch(server.url + path, { method: body ? 'POST' : 'GET', headers: { authorization: token(user), 'x-measure-id': id, ...(body && { 'content-type': 'application/json', 'idempotency-key': key }) }, body: body && JSON.stringify(body) }), text = await r.text(); return { status: r.status, body: JSON.parse(text), trace: server.take(id) }; };
    const pay = (c, key) => call('/api/checkout', c.userId, { key, body: { addressId: c.addressId, paymentMethod: 'cash_on_delivery' } });
    // "same products" makes every client want the same rows; otherwise clients still share stores, as real ones do.
    for (const [name, items, shared] of [['1 item', 1, false], ['3 items from 3 stores', 3, false], ['10 items', 10, false], ['3 items, all clients the same products', 3, true]]) for (const n of clients) {
      if (shared && n === 1) continue;
      const seen = [], failures = {}; let failed = 0, turn = 0;
      const spent = await drive(n, { samples, seconds }, async client => {
        const c = shoppers[client], at = shared ? 0 : turn++, cart = Array.from({ length: items }, (_, i) => [products[(at + i) % products.length], 1 + i % 2]); await fillCart(admin, c, cart.map(([p, q]) => [p.id, q]));
        const key = randomUUID(), began = performance.now(), r = await pay(c, key).catch(e => ({ status: 0, body: { error: e.message } })), ms = performance.now() - began;
        try {
          if (r.status !== 201) throw new Error(`HTTP ${r.status}: ${r.body.error}`);
          const wanted = {}; for (const [p, q] of cart) (wanted[p.store] ??= []).push([p, q]);
          assert.equal(r.body.orders.length, Object.keys(wanted).length, 'not one order for each store');
          for (const o of r.body.orders) orders.push({ id: String(o.orderId), reference: r.body.checkoutReference, customer: c.customerId, store: String(o.storeId), lines: wanted[o.storeId] });
          for (const [p, q] of cart) sold.set(p.id, (sold.get(p.id) ?? 0) + q);
          seen.push({ ms, sqlMs: r.trace.sqlMs, waitedMs: r.trace.waitedMs, roundTrips: r.trace.roundTrips, key, c, reference: r.body.checkoutReference });
        } catch (e) { failed++; failures[e.message] = (failures[e.message] ?? 0) + 1; }
      });
      const times = summary(seen.map(v => v.ms)), trips = seen.map(v => v.roundTrips), result = { name, clients: n, targetMs, verdict: verdict(targetMs, times, failed), responseMs: times, sqlMs: summary(seen.map(v => v.sqlMs)), databaseRoundTrips: trips.length ? { min: Math.min(...trips), max: Math.max(...trips) } : null, checkoutsPerSecond: Number((seen.length / spent).toFixed(1)), failed, failures };
      results.push(result); log(`${result.verdict.padEnd(15)} Checkout, ${name}, ${n} client${n > 1 ? 's' : ''}: median ${times.median} ms, p95 ${times.p95 ?? '-'}, round trips ${trips[0]}, n ${times.n}, failed ${failed}`); for (const f of Object.keys(failures)) log(`                ${f}`);
      // Asking again with the same key gives the same orders and sells nothing. The stock comparison below would show it.
      for (const v of seen.slice(-3)) { const again = await pay(v.c, v.key); assert.equal(again.status, 200); assert.equal(again.body.replayed, true); assert.equal(again.body.checkoutReference, v.reference); }
    }
    const checks = await verify({ admin, orders, sold, products, call, stranger, shoppers, pay }); log(`Checked ${checks.orders} orders: stock, movements, lines, totals, payments, events, replays, isolation`);
    return { results, checks };
  } finally { await server.close(); }
}
async function verify({ admin, orders, sold, products, call, stranger, shoppers, pay }) {
  // Eight equal requests at the same moment: one sale.
  const c = shoppers[0], p = products[0]; await fillCart(admin, c, [[p.id, 1]]); const key = randomUUID(), many = await Promise.all(Array.from({ length: 8 }, () => pay(c, key)));
  assert.equal(new Set(many.map(r => r.body.checkoutReference)).size, 1, 'equal requests made different orders'); assert.equal(many.filter(r => r.status === 201).length, 1);
  sold.set(p.id, (sold.get(p.id) ?? 0) + 1); orders.push({ id: String(many[0].body.orders[0].orderId), reference: many[0].body.checkoutReference, customer: c.customerId, store: p.store, lines: [[p, 1]] });
  for (const x of products) { const [[s]] = [await rows(admin, 'SELECT quantity_on_hand AS q, reserved_quantity AS r FROM inventory WHERE product_id=?', [x.id])]; assert.equal(Number(s.q), STOCK - (sold.get(x.id) ?? 0), `stock of product ${x.id}`); assert(Number(s.r) >= 0); }
  for (let at = 0; at < orders.length; at += 500) {
    const part = orders.slice(at, at + 500), ids = part.map(o => o.id), by = list => { const m = new Map(); for (const r of list) { if (!m.has(String(r.id))) m.set(String(r.id), []); m.get(String(r.id)).push(r); } return m; };
    const head = by(await rows(admin, 'SELECT id, customer_id, store_id, checkout_reference, status, payment_status, total_amount, subtotal FROM orders WHERE id IN (?)', [ids])), lines = by(await rows(admin, 'SELECT order_id AS id, product_id, store_id, tenant_id, quantity, unit_price, line_total FROM order_items WHERE order_id IN (?)', [ids]));
    const paid = by(await rows(admin, 'SELECT order_id AS id, amount, status FROM payments WHERE order_id IN (?)', [ids])), moved = by(await rows(admin, "SELECT SUBSTRING(note,7) AS id, SUM(quantity_delta) AS d FROM inventory_movements WHERE movement_type='sale' AND note IN (?) GROUP BY note", [ids.map(i => `Order ${i}`)]));
    for (const o of part) {
      const [h, ...more] = head.get(o.id) ?? []; assert(h && !more.length, `order ${o.id} is missing`); assert.equal(String(h.customer_id), o.customer); assert.equal(String(h.store_id), o.store); assert.equal(h.checkout_reference, o.reference); assert.equal(h.status, 'pending'); assert.equal(h.payment_status, 'unpaid');
      const l = lines.get(o.id) ?? []; assert.equal(l.length, o.lines.length, `lines of order ${o.id}`); let total = 0n;
      for (const [x, q] of o.lines) { const line = l.find(y => String(y.product_id) === x.id); assert(line, `order ${o.id} lacks product ${x.id}`); assert.equal(Number(line.quantity), q); assert.equal(String(line.tenant_id), x.tenant); assert.equal(line.unit_price, x.price); assert.equal(cents(line.line_total), cents(x.price) * BigInt(q)); total += cents(x.price) * BigInt(q); }
      assert.equal(cents(h.subtotal), total); const pays = paid.get(o.id) ?? []; assert.equal(pays.length, 1, `payments of order ${o.id}`); assert.equal(cents(pays[0].amount), cents(h.total_amount)); assert.equal(pays[0].status, 'pending');
      assert.equal(Number(moved.get(o.id)?.[0].d), -o.lines.reduce((n, [, q]) => n + q, 0), `stock movements of order ${o.id}`);
    }
  }
  const events = await rows(admin, "SELECT COUNT(*) AS n, COUNT(DISTINCT metadata->'$.orderId') AS d FROM events WHERE event_type='purchase' AND event_time>=NOW()-INTERVAL 1 DAY AND JSON_UNQUOTE(metadata->'$.orderId') IN (?)", [orders.slice(-2000).map(o => o.id)]); assert.equal(Number(events[0].n), Math.min(orders.length, 2000)); assert.equal(events[0].n, events[0].d);
  // Another customer, and the owner of another tenant, see nothing.
  const o = orders[0], x = o.lines[0][0]; assert.equal((await call(`/api/customer/orders/${o.id}`, c.userId)).status, 200); assert.equal((await call(`/api/customer/orders/${o.id}`, stranger.userId)).status, 404);
  const [other] = await rows(admin, "SELECT CAST(m.user_id AS CHAR) AS id FROM tenant_memberships m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.tenant_id<>? AND m.role='owner' AND m.user_id NOT IN (SELECT user_id FROM tenant_memberships WHERE tenant_id=?) LIMIT 1", [x.tenant, x.tenant]);
  assert.equal((await call(`/api/tenants/${x.tenant}/stores/${x.store}/orders/${o.id}`, other.id)).status, 403);
  return { orders: orders.length, unitsSold: [...sold.values()].reduce((a, b) => a + b, 0), equalRequests: 8, purchaseEventsChecked: Number(events[0].n), otherCustomer: 404, otherTenant: 403 };
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const o = options(process.argv.slice(2), { label: '', out: '', clients: '1,4,8', samples: 100, seconds: 5, connections: 10, source: join(root, 'apps/api/src') }), clients = numbers(o.clients, [1, 2, 4, 8, 16]), target = await openTarget(process.env, { connections: o.connections });
  try {
    const save = reserve(o.out, `checkout-${o.label}`), about = await context(target), r = await measureCheckout({ target, source: resolve(o.source), clients, samples: o.samples, seconds: o.seconds });
    save({ label: o.label, ...about, source: resolve(o.source), finishedAt: new Date().toISOString(), ...r }); const bad = r.results.filter(x => x.verdict !== 'passed'); console.log(`${r.results.length - bad.length} of ${r.results.length} cases passed`); process.exitCode = bad.length ? 1 : 0;
  } finally { await closeTarget(target); }
}
