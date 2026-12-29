// What the reporting indexes and the order totals cost when orders are written.
//   node database/experiments/advanced-report-optimization/writes.mjs --part=statements|api|mixed [--arms=A,B,C] [--rounds=6]
// All arms start from copies of the same files and replay the same seeded work. Their servers run at the same time, but only one
// works at any moment; the order changes every round. The first round is a warm-up and is not counted.
import { needSpace, sharedSettings, range } from './env.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyFile, copyInstance, evidenceDir, removeInstance, round, saveJson, sleep, sourceAt, startApp, startServer, stats, watchCpu } from '../t01-t05/lab.mjs';
import { random } from '../t01-t05/workload.mjs';
import { fillCart } from '../t01-t05/fixtures.mjs';
import { applyProposal, ensureB, ensureC, experiment, proposal } from './arms.mjs';
import { refreshOrderTotals, verifyOrderTotals } from '../../../apps/api/src/order-totals.js';

const opt = Object.fromEntries(process.argv.slice(2).map(a => /^--([a-z]+)=(.+)$/.exec(a).slice(1))), rounds = Number(opt.rounds ?? 6), part = opt.part; assert(['statements', 'api', 'mixed'].includes(part));
const old = sourceAt('b268c58'), definitions = {
  A: ['before the optimizations: 001-011', 'golden', [], old], B: ['deployed: 017, reduced 016, 018', 'arm-b', [], old], C: ['proposal on top of B', 'arm-c', [], sourceAt()],
  noplaced: ['B without ix_orders_placed_report', 'arm-b', ['ALTER TABLE orders DROP INDEX ix_orders_placed_report'], old],
  nostore: ['B with ix_orders_store_time instead of ix_orders_store_report', 'arm-b', ['ALTER TABLE orders ADD INDEX ix_orders_store_time (tenant_id,store_id,placed_at), DROP INDEX ix_orders_store_report'], old],
  triggers: ['B with the tables and triggers of the proposal only', 'arm-b', proposal, old], items: ['B with the covering index on order_items only', 'arm-b', [experiment('items-covering')], old] };
const names = (opt.arms ?? 'A,B,C').split(','), arms = {}, largest = JSON.parse(readFileSync(join(evidenceDir, 'dataset.json'))).largestStore;
await ensureB(); await ensureC(); needSpace(2e9);
for (const name of names) { const [label, from, changes, source] = definitions[name]; copyInstance(from, `write-${name.toLowerCase()}`);
  const server = await startServer(`write-${name.toLowerCase()}`, { options: [...sharedSettings, '--innodb-buffer-pool-size=640M'] }), pool = server.pool(24); arms[name] = { label, server, pool, app: await startApp(pool, { source }), ops: {} };
  for (const c of changes) if (proposal.includes(c)) await applyProposal(server); else if (c.endsWith('.sql')) await applyFile(server, c); else await pool.query(c); }
const counters = async a => { const [s] = await a.pool.query("SHOW GLOBAL STATUS WHERE Variable_name IN ('Innodb_os_log_written','Innodb_row_lock_waits','Innodb_row_lock_time','Innodb_rows_inserted','Innodb_rows_updated','Innodb_rows_read','Innodb_data_written')"), [[m]] = await a.pool.query("SELECT count AS n FROM information_schema.innodb_metrics WHERE name='lock_deadlocks'"), [logs] = await a.pool.query('SHOW BINARY LOGS');
  return { ...Object.fromEntries(s.map(x => [x.Variable_name, Number(x.Value)])), deadlocks: Number(m.n), binlogBytes: logs.reduce((n, l) => n + Number(l.File_size), 0) }; };
// Runs one operation many times. work(i) must be the same in every arm.
async function measure(a, op, count, clients, work, keep, unit = 1) {
  const before = await counters(a), ms = []; let next = 0; const started = performance.now();
  await Promise.all(Array.from({ length: clients }, async () => { while (next < count) { const i = next++, t = performance.now(); await work(i); ms.push(performance.now() - t); } })); const seconds = (performance.now() - started) / 1000, after = await counters(a);
  if (!keep) return; const o = a.ops[op] ??= { ms: [], perSecond: [], delta: {}, count: 0 }; o.ms.push(...ms); o.perSecond.push(count * unit / seconds); o.count += count * unit; for (const k in after) o.delta[k] = (o.delta[k] ?? 0) + after[k] - before[k]; }
const [products] = await arms[names[0]].pool.query('SELECT CAST(id AS CHAR) AS id, CAST(tenant_id AS CHAR) AS t, CAST(store_id AS CHAR) AS s, name, sku, CAST(price AS CHAR) AS price, currency FROM products ORDER BY id');
const [waiting] = await arms[names[0]].pool.query("SELECT CAST(id AS CHAR) AS id FROM orders WHERE status='pending' ORDER BY MD5(id) LIMIT 40000");
// The store distribution of the dataset: 70% of the orders in 20 stores.
const store = r => { const p = r(); return p < .7 ? Math.floor(r() * 20) : p < .9 ? 20 + Math.floor(r() * 40) : 60 + Math.floor(r() * 140); }, product = r => products[store(r) * 60 + Math.floor(r() * 60)];
const orderSql = "INSERT INTO orders (checkout_reference,tenant_id,store_id,customer_id,status,payment_status,currency,subtotal,total_amount,shipping_name,shipping_address) VALUES (UUID(),?,?,?,'pending','unpaid',?,?,?,'Shopper','1 Example Street, Nablus, Palestine')";
const itemSql = 'INSERT INTO order_items (order_id,tenant_id,store_id,product_id,product_name_snapshot,sku_snapshot,unit_price,currency,quantity,line_total) VALUES (?,?,?,?,?,?,?,?,1,?)', paySql = "INSERT INTO payments (order_id,method,status,amount,currency,reference_code) VALUES (?,'cash_on_delivery','pending',?,?,UUID())";
// Writes out the changed pages of every server, so that no arm pays for the disk work of the one before it. Not timed.
async function settle() { for (const { pool } of Object.values(arms)) { const [[old]] = await pool.query('SELECT @@innodb_io_capacity AS io, @@innodb_max_dirty_pages_pct AS pct, @@innodb_max_dirty_pages_pct_lwm AS low'), set = async (io, pct, low) => { for (const x of [`innodb_io_capacity=${io}`, `innodb_max_dirty_pages_pct=${pct}`, `innodb_max_dirty_pages_pct_lwm=${low}`]) await pool.query(`SET GLOBAL ${x}`); };
  const max = (await pool.query('SELECT @@innodb_io_capacity_max AS n'))[0][0].n; await set(max, 0, 0); for (let i = 0; i < 150; i++) { const [[d]] = await pool.query("SHOW GLOBAL STATUS LIKE 'Innodb_buffer_pool_pages_dirty'"); if (Number(d.Value) < 100) break; await sleep(200); } await set(old.io, Number(old.pct), Number(old.low)); } }
const run = {
  async statements(a, n, keep) {
    const r = random(1000 + n), c = await a.pool.getConnection(), N = 150, work = Array.from({ length: N }, () => ({ p: product(r), customer: 1 + Math.floor(r() * 50000) })), ids = [], bulk = 2000;
    try {
      const insert = async w => { w.id = (await c.execute(orderSql, [w.p.t, w.p.s, w.customer, w.p.currency, w.p.price, w.p.price]))[0].insertId; ids.push(w.id); };
      const item = w => c.execute(itemSql, [w.id, w.p.t, w.p.s, w.p.id, w.p.name, w.p.sku, w.p.price, w.p.currency, w.p.price]), pay = w => c.execute(paySql, [w.id, w.p.price, w.p.currency]);
      await measure(a, 'insert order', N, 1, i => insert(work[i]), keep); await measure(a, 'insert order item', N, 1, i => item(work[i]), keep); await measure(a, 'insert payment', N, 1, i => pay(work[i]), keep);
      await measure(a, 'confirm order', N, 1, i => c.execute("UPDATE orders SET status='confirmed', payment_status='unpaid' WHERE id=?", [work[i].id]), keep); await measure(a, 'cancel order', N, 1, i => c.execute("UPDATE orders SET status='cancelled', payment_status='failed' WHERE id=?", [work[i].id]), keep);
      await measure(a, 'update payment', N, 1, i => c.execute("UPDATE payments SET status='failed' WHERE order_id=?", [work[i].id]), keep);
      // Many rows in one transaction: the cost of the rows themselves, without a commit for each.
      const many = Array.from({ length: bulk }, () => ({ p: product(r), customer: 1 + Math.floor(r() * 50000) })), old = waiting.slice(n * bulk, (n + 1) * bulk).map(x => x.id), tx = f => async () => { await c.beginTransaction(); await f(); await c.commit(); };
      await measure(a, '2,000 orders in one transaction', 1, 1, tx(async () => { for (const w of many) await insert(w); }), keep, bulk); await measure(a, '2,000 items in one transaction', 1, 1, tx(async () => { for (const w of many) await item(w); }), keep, bulk);
      await measure(a, '2,000 status changes of older orders in one transaction', 1, 1, tx(async () => { for (const id of old) await c.execute("UPDATE orders SET status='confirmed' WHERE id=?", [id]); }), keep, bulk);
    } finally { c.release(); } },
  async api(a, n, keep) {
    const r = random(2000 + n), N = 200, orders = []; const work = Array.from({ length: N }, (_, i) => ({ userId: String(200 + 1 + n * N + i), customerId: String(1 + n * N + i), addressId: String(1 + n * N + i), lines: [...new Set(Array.from({ length: 1 + Math.floor(r() * 3) }, () => product(r).id))].map(p => [p, 1]) }));
    await Promise.all(Array.from({ length: 8 }, async (_, k) => { for (let i = k; i < N; i += 8) await fillCart(a.pool, work[i], work[i].lines); }));
    await measure(a, 'checkout', N, 8, async i => { const w = work[i], x = await a.app.request('/api/checkout', { user: w.userId, method: 'POST', key: `w-${n}-${i}`, body: { addressId: w.addressId, paymentMethod: 'cash_on_delivery' } }); assert.equal(x.status, 201, JSON.stringify(x.body)); orders[i] = x.body.orders[0]; }, keep);
    const status = value => async i => { const o = orders[i], x = await a.app.request(`/api/tenants/${o.tenantId}/stores/${o.storeId}/orders/${o.orderId}/status`, { user: o.tenantId, method: 'PATCH', body: { status: value } }); assert.equal(x.status, 200, JSON.stringify(x.body)); };
    await measure(a, 'confirm order', N, 8, status('confirmed'), keep); await measure(a, 'cancel order', N / 2, 8, status('cancelled'), keep); },
  async mixed(a, n, keep) {
    const seconds = 6, end = performance.now() + seconds * 1000, r = random(3000 + n), before = await counters(a), ms = { checkout: [], status: [], overview: [], sales: [] }; let next = 0, running = true, refreshes = 0;
    const timed = async (kind, f, ok) => { const t = performance.now(), x = await f(); assert.equal(x.status, ok, JSON.stringify(x.body)); ms[kind].push(performance.now() - t); return x.body; };
    const writer = async () => { while (performance.now() < end) { const i = next++, id = String(1 + (n * 4000 + i) % 50000), w = { userId: String(200 + Number(id)), customerId: id, addressId: id }; await fillCart(a.pool, w, [...new Set([product(r).id, product(r).id])].map(p => [p, 1]));
      const { orders } = await timed('checkout', () => a.app.request('/api/checkout', { user: w.userId, method: 'POST', key: `m-${n}-${i}`, body: { addressId: id, paymentMethod: 'cash_on_delivery' } }), 201), o = orders[0]; await timed('status', () => a.app.request(`/api/tenants/${o.tenantId}/stores/${o.storeId}/orders/${o.orderId}/status`, { user: o.tenantId, method: 'PATCH', body: { status: i % 5 ? 'confirmed' : 'cancelled' } }), 200); } };
    const q = `from=${range.from}&to=2026-12-31`, reader = async (kind, path, user) => { while (performance.now() < end) await timed(kind, () => a.app.request(path, { user }), 200); };
    const refresher = async () => { if (!a.label.startsWith('proposal')) return; const c = await a.server.connect(); while (running) { await refreshOrderTotals(c); refreshes++; for (let i = 0; i < 10 && running; i++) await sleep(100); } await c.end(); }, background = refresher();
    await Promise.all([...Array.from({ length: 6 }, writer), reader('overview', `/api/admin/analytics/overview?${q}`, '60001'), reader('sales', `/api/tenants/${largest.tenant}/stores/${largest.store}/analytics/sales?${q}`, largest.tenant)]); running = false; await background; const after = await counters(a);
    if (!keep) return; for (const [k, v] of Object.entries(ms)) { const o = a.ops[k] ??= { ms: [], perSecond: [], delta: {}, count: 0 }; o.ms.push(...v); o.count += v.length; o.perSecond.push(v.length / seconds); } const o = a.ops.checkout; for (const k in after) o.delta[k] = (o.delta[k] ?? 0) + after[k] - before[k]; a.refreshes = (a.refreshes ?? 0) + refreshes; },
};
try {
  const storage = {}; for (const name of names) { await arms[name].pool.query('ANALYZE TABLE orders, order_items'); const [s] = await arms[name].pool.query("SELECT CONCAT(table_name,'.',index_name) AS n, stat_value*@@innodb_page_size/1048576 AS mb FROM mysql.innodb_index_stats WHERE database_name=DATABASE() AND stat_name='size' AND (table_name IN ('orders','order_items','payments') OR table_name LIKE 'order\\_%total%' OR table_name='product_daily_sales')"); storage[name] = Object.fromEntries(s.map(x => [x.n, round(x.mb, 1)])); }
  // A round in which the CPU was throttled is discarded for all arms and replaced by a new one, whatever its results were.
  const cpu = []; let rejected = 0;
  for (let n = 0; cpu.length < rounds; n++) {
    const shift = n % names.length, order = [...names.slice(shift), ...names.slice(0, shift)]; if (n % 2) order.reverse(); needSpace(8e8);
    const saved = names.map(name => structuredClone([arms[name].ops, arms[name].refreshes])), stop = watchCpu();
    for (const name of order) { await settle(); await run[part](arms[name], n, n > 0); }
    const state = stop(); console.log(`round ${n}: ${order.join(' ')}${state.throttled ? ' throttled' : ''}`); if (!n) continue;
    if (!state.throttled) { cpu.push(state); continue; }
    names.forEach((name, k) => { [arms[name].ops, arms[name].refreshes] = saved[k]; }); assert(++rejected < 10, 'The CPU stayed throttled; let the computer cool down'); await sleep(10000);
  }
  const out = Object.fromEntries(names.map(name => [name, { label: arms[name].label, ...(arms[name].refreshes && { refreshes: arms[name].refreshes }), operations: Object.fromEntries(Object.entries(arms[name].ops).map(([op, o]) => { const d = o.delta, per = k => round((d[k] ?? 0) / o.count, 1); return [op, { count: o.count, medianPerSecond: round(stats(o.perSecond).median, 1), perSecondByRound: o.perSecond.map(x => round(x, 1)), ms: stats(o.ms),
    ...(d.Innodb_os_log_written !== undefined && { perOperation: { redoBytes: per('Innodb_os_log_written'), binlogBytes: per('binlogBytes'), rowsInserted: per('Innodb_rows_inserted'), rowsUpdated: per('Innodb_rows_updated'), rowsRead: per('Innodb_rows_read') }, rowLockWaits: d.Innodb_row_lock_waits, rowLockWaitMs: d.Innodb_row_lock_time, deadlocks: d.deadlocks }) }]; })) }]));
  for (const op of Object.keys(arms[names[0]].ops)) console.log(op.padEnd(58), names.map(n => { const o = out[n].operations[op]; return `${n}: ${o.medianPerSecond}/s ${o.ms.median} ms p95 ${o.ms.p95}`; }).join(' | '));
  let verified; if (arms.C) { const c = await arms.C.server.connect(); await refreshOrderTotals(c); verified = await verifyOrderTotals(c); await c.end(); assert.deepEqual(verified.differences, []); }
  saveJson(`writes-${part}${opt.arms ? `-${names.join('-')}` : ''}.json`, { part, rounds, warmupRounds: 1, clients: part === 'statements' ? 1 : part === 'api' ? 8 : '6 writers, 2 report readers', bufferPool: '640M for each of the simultaneous servers', rejectedRounds: rejected, cpu, storageMB: storage, totalsVerifiedAfterwards: verified, arms: out });
} finally { for (const [name, a] of Object.entries(arms)) { await a.app.close(); await a.pool.end(); await a.server.stop(); removeInstance(`write-${name.toLowerCase()}`); } }
