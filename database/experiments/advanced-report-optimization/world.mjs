// The small private MySQL 8.0.46 server on which correctness.mjs and safety.mjs compare both versions of the API.
// The authority is the API code of commit b268c58, which reads only orders and order_items.
import './env.mjs';
import { applyProposal, releaseB } from './arms.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { applyFile, applyMigrations, sourceAt, startApp, startServer } from '../t01-t05/lab.mjs';
import { seed } from '../t01-t05/fixtures.mjs';
import { random } from '../t01-t05/workload.mjs';
import { verifyOrderTotals } from '../../../apps/api/src/order-totals.js';

export const authority = sourceAt('b268c58'), statuses = ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled'], payments = ['unpaid', 'paid', 'failed', 'refunded'];
export const rollback = 'database/releases/advanced-report-optimization/020_rollback.sql', r = random(20261229), pick = list => list[Math.floor(r() * list.length)];

export async function world(name, { deploy = true, server } = {}) {
  server ??= await startServer(name, { fresh: true }); await applyMigrations(server, 11); for (const f of releaseB) await applyFile(server, f);
  if (deploy) await applyProposal(server);
  const w = { server, pool: server.pool(24) }; w.data = await seed(w.pool, { tenants: 3, storesPerTenant: 3, productsPerStore: 6, customers: 16 });
  await w.pool.query("UPDATE stores SET currency=ELT(1+id%3,'USD','ILS','JOD')"); await w.pool.query("UPDATE products p JOIN stores s ON s.id=p.store_id SET p.currency=IF(p.id%5=0,'USD',s.currency)");
  await w.pool.query('INSERT INTO users (id,full_name,email,password_hash) VALUES (9001,\'Seller\',\'seller@lab.invalid\',\'x\'),(9002,\'Removed\',\'removed@lab.invalid\',\'x\')');
  await w.pool.query("INSERT INTO tenant_memberships (tenant_id,user_id,role) VALUES (?,9001,'seller')", [w.data.tenants[0].id]);
  w.old = await startApp(w.pool, { source: authority }); w.app = await startApp(w.pool); w.conn = await server.connect();
  w.close = async () => { await w.old.close(); await w.app.close(); await w.conn.end().catch(() => {}); await w.pool.end(); await server.stop(); };
  return w;
}
// An order as any program could write it, with any state the schema allows.
export const moments = ['2026-01-31 23:59:59.999', '2026-02-01 00:00:00.000', '2026-02-28 23:59:59.999', '2026-03-01 00:00:00.000', '2025-12-31 23:59:59.999', '2026-01-01 00:00:00.000', '2024-02-29 12:00:00.000'];
export const moment = () => r() < .3 ? pick(moments) : `2026-0${1 + Math.floor(r() * 4)}-${String(1 + Math.floor(r() * 28)).padStart(2, '0')} ${String(Math.floor(r() * 24)).padStart(2, '0')}:${String(Math.floor(r() * 60)).padStart(2, '0')}:00.${String(Math.floor(r() * 1000)).padStart(3, '0')}`;
export async function addOrder(db, w, given = {}) {
  const store = given.store ?? pick(w.data.stores), amount = () => (r() * (r() < .05 ? 9e12 : 900)).toFixed(2);
  const [{ insertId }] = await db.query('INSERT INTO orders (checkout_reference,tenant_id,store_id,customer_id,status,payment_status,currency,subtotal,total_amount,placed_at) VALUES (UUID(),?,?,?,?,?,?,?,?,?)',
    [store.tenantId, store.id, pick(w.data.customers).customerId, pick(statuses), pick(payments), pick(['USD', 'ILS', 'JOD']), '1.00', amount(), given.at ?? moment()]);
  for (let i = Math.floor(r() * 4); i > 0; i--) await db.query("INSERT INTO order_items (order_id,tenant_id,store_id,product_id,product_name_snapshot,sku_snapshot,unit_price,currency,quantity,line_total) VALUES (?,?,?,?,'n','s',1,?,?,?)",
    [insertId, store.tenantId, store.id, pick(store.products), pick(['USD', 'ILS']), 1 + Math.floor(r() * 5), amount()]);
  return insertId;
}
export async function change(db, w) {
  const [[row]] = await db.query('SELECT id FROM orders WHERE id>=? ORDER BY id LIMIT 1', [1 + Math.floor(r() * w.data.last)]); if (!row) return;
  const kind = r();
  if (kind < .5) await db.query('UPDATE orders SET status=?, payment_status=? WHERE id=?', [pick(statuses), pick(payments), row.id]);
  else if (kind < .6) await db.query('UPDATE orders SET total_amount=total_amount+? WHERE id=?', ['0.01', row.id]);
  else if (kind < .7) await db.query('UPDATE orders SET placed_at=? WHERE id=?', [moment(), row.id]);
  else if (kind < .75) await db.query('UPDATE orders SET currency=? WHERE id=?', [pick(['USD', 'ILS', 'JOD']), row.id]);
  else if (kind < .8) await db.query("UPDATE orders SET shipping_name='unchanged totals' WHERE id=?", [row.id]);
  else if (kind < .9) { const [[{ items }]] = await db.query('SELECT COUNT(*) AS items FROM order_items WHERE order_id=?', [row.id]); if (!Number(items)) await db.query('DELETE FROM orders WHERE id=?', [row.id]); }
  else w.data.last = await addOrder(db, w);
}
// The application writes an order and its items in one transaction.
export async function addWhole(w, given) { const c = await w.pool.getConnection(); try { await c.beginTransaction(); const id = await addOrder(c, w, given); await c.commit(); return id; } finally { c.release(); } }
export const ranges = ['', 'from=2026-02-01&to=2026-02-28', 'from=2026-01-31&to=2026-01-31', 'from=2026-02-01&to=2026-02-01', 'from=2025-12-31&to=2026-01-01', 'from=2026-03-01', 'to=2026-02-28', 'from=2024-02-29&to=2024-02-29', 'from=2030-01-01&to=2030-01-31', 'from=9999-12-31&to=9999-12-31', 'to=9999-12-31', 'from=2025-12-31&to=2026-12-31'];
export let compared = 0;
export async function same(w, list = ranges) {
  const ask = [['/api/admin/analytics/overview', w.data.admins[0]], ...w.data.stores.map(s => [`/api/tenants/${s.tenantId}/stores/${s.id}/analytics/sales`, w.data.tenants.find(t => t.id === s.tenantId).owners[0]])];
  await Promise.all(ask.map(async ([path, user]) => { for (const q of list) {
    const [a, b] = await Promise.all([w.old, w.app].map(app => app.request(`${path}?${q}`, { user })));
    assert.equal(b.status, a.status, `${path}?${q}`); assert.deepEqual(b.body, a.body, `${path}?${q}`); compared++; } }));
}
export const answers = async w => { const all = []; for (const s of [null, ...w.data.stores]) for (const q of ranges) all.push((await w.app.request(s ? `/api/tenants/${s.tenantId}/stores/${s.id}/analytics/sales?${q}` : `/api/admin/analytics/overview?${q}`, { user: s ? w.data.tenants.find(t => t.id === s.tenantId).owners[0] : w.data.admins[0] })).body); return createHash('sha256').update(JSON.stringify(all)).digest('hex'); };
export const correct = async w => { const v = await verifyOrderTotals(w.conn); assert.equal(v.ready, true); assert.deepEqual(v.differences, []); return v.comparedRows; };
export const pending = async w => Number((await w.conn.query('SELECT COUNT(*) AS n FROM order_total_changes'))[0][0].n);
