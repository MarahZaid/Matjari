// T02/T05: what each index of migrations 016, 017 and 019 gives and costs, and what applying them does to running writes.
// node tradeoffs.mjs --commit=<commit before the change>
//  1. Online build: every migration is applied while one client keeps writing. Records the longest wait.
//  2. Deploy order: the earlier API code against each new schema.
//  3. Leave one out: with everything in place, each index is removed alone (its old version restored) and put back.
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { applyFile, copyInstance, round, saveJson, sleep, sourceAt, startApp, startServer, stats, steady } from './lab.mjs';

const commit = /^--commit=(.+)$/.exec(process.argv[2] ?? '')?.[1]; assert(commit, 'Give --commit');
copyInstance('golden', 'tradeoffs'); const server = await startServer('tradeoffs'), pool = server.pool(6), conn = await server.connect(), writer = await server.connect(), apps = [];
const N = 5000, dates = 'from=2026-09-30&to=2026-12-28', owner = 50001, admin = 50201;
const pages = { home: ['/api/products?limit=20'], 'search, common word': ['/api/products?q=Lamp&limit=20'], 'price filter': ['/api/products?currency=USD&minPrice=100&maxPrice=150&sort=price-asc&limit=20'],
  'merchant orders by status': ['/api/tenants/100/stores/300/orders?status=confirmed&limit=20', 50100], 'admin overview, 90 days': [`/api/admin/analytics/overview?${dates}`, admin], 'admin events, 90 days': [`/api/admin/analytics/events?${dates}`, admin],
  'merchant sales, store 1, 90 days': [`/api/tenants/1/stores/1/analytics/sales?${dates}`, owner] };
// [change, undo], repeated on the same rows, so that every arm does the same work.
const writes = {
  'insert orders': [`INSERT INTO orders (checkout_reference,tenant_id,store_id,customer_id,status,payment_status,currency,subtotal,total_amount,placed_at) SELECT 'lab-write',tenant_id,store_id,customer_id,'pending','unpaid',currency,subtotal,total_amount,'2026-12-28 13:00:00' FROM orders WHERE id<=${N}`, "DELETE FROM orders WHERE checkout_reference='lab-write'"],
  'change order status': [`UPDATE orders SET status=IF(status='shipped','delivered','shipped'),updated_at=updated_at WHERE id<=${N}`],
  'insert events': [`INSERT INTO events (id,tenant_id,store_id,event_type,event_time) SELECT id+900000000,tenant_id,store_id,event_type,'2026-12-28 13:00:00' FROM events WHERE id<=${N}`, 'DELETE FROM events WHERE id>900000000'],
  'insert products': [`INSERT INTO products (id,tenant_id,store_id,sku,name,description,price,currency,active,created_at) SELECT id+900000000,tenant_id,store_id,CONCAT('W-',id),name,description,price,currency,active,created_at FROM products WHERE id<=${N}`, 'DELETE FROM products WHERE id>900000000'],
  'change product price': [`UPDATE products SET price=price+IF(MOD(FLOOR(price),2),1,-1),updated_at=NOW(3) WHERE id<=${N}`],
  'insert users': [`INSERT INTO users (id,full_name,email,password_hash,platform_role) SELECT id+900000000,full_name,CONCAT('w-',email),password_hash,platform_role FROM users WHERE id<=${N}`, 'DELETE FROM users WHERE id>900000000'],
};
const read = (app, name) => steady(async () => { const times = [], began = performance.now(); while (times.length < 15 && (times.length < 3 || performance.now() - began < 3000)) { const t = performance.now(), r = await app.request(pages[name][0], { user: pages[name][1] }); assert.equal(r.status, 200, name); times.push(performance.now() - t); } return stats(times); });
const write = name => steady(async () => { const times = [], [sql, undo] = writes[name]; for (let i = 0; i < 9; i++) { const t = performance.now(); await conn.query(sql); if (i > 1) times.push(performance.now() - t); if (undo) await conn.query(undo); } return stats(times); });
const analyze = () => conn.query('ANALYZE TABLE products, orders, events, users');
const size = async (table, index) => { await conn.query(`ANALYZE TABLE ${table}`); const [[r]] = await conn.query("SELECT stat_value*@@innodb_page_size AS b FROM mysql.innodb_index_stats WHERE database_name=DATABASE() AND table_name=? AND index_name=? AND stat_name='size'", [table, index]); return round((r?.b ?? 0) / 1048576, 1); };
// One small transaction after another, on the tables that the migrations change.
const small = ["UPDATE orders SET updated_at=NOW(3) WHERE id=?", "UPDATE products SET price=price WHERE id=?", "INSERT INTO events (tenant_id,store_id,event_type,event_time) SELECT tenant_id,id,'page_view',NOW(3) FROM stores WHERE id=1+MOD(?,1000)", "UPDATE users SET updated_at=NOW(3) WHERE id=?"];
async function writing(during) { let running = true; const times = [], loop = (async () => { for (let i = 1; running; i++) { const t = performance.now(); await writer.query(small[i % small.length], [i % N + 1]); times.push(performance.now() - t); await sleep(2); } })(); const value = await during(); running = false; await loop; return { ...stats(times), value }; }
try {
  const old = await startApp(pool, { source: sourceAt(commit), publicEvents: false }), now = await startApp(pool, { publicEvents: false }); apps.push(old, now);
  const oldPages = async () => { const o = {}; for (const name of ['home', 'search, common word', 'price filter', 'admin events, 90 days']) o[name] = await read(old, name); return o; };
  const seconds = async f => { const t = performance.now(); await applyFile(server, `database/migrations/${f}`); return round((performance.now() - t) / 1000, 1); };
  const quiet = await writing(() => sleep(5000)), onlineBuild = { 'no migration running': quiet }, earlierCode = { 'migrations 001-011': await oldPages() };
  // 018 and 019 first, then 016 and 017, so that the effect of 016 on the earlier code is seen separately.
  for (const f of ['018_proposed_event_daily_counts.sql', '019_proposed_product_search_words.sql', '017_proposed_users_role_lock_index.sql', '016_proposed_t02_workload_indexes.sql']) {
    const { value: built, ...waits } = await writing(() => seconds(f)); onlineBuild[f.slice(0, 3)] = { buildSeconds: built, ...waits }; console.log(f.slice(0, 3), `built in ${built} s, longest write ${waits.max} ms`);
    if (/^01[69]/.test(f)) { await analyze(); earlierCode[f.startsWith('019') ? '018, 019 and no 016' : 'all of 016-019'] = await oldPages(); }
  }
  delete quiet.value;
  // [table, index, definition, index it replaced, pages, writes]
  const indexes = [
    ['products', 'ix_products_active_newest', '(active, created_at DESC, id DESC)', null, ['home', 'search, common word'], ['insert products', 'change product price']],
    ['products', 'ix_products_active_price', '(active, currency, price, id)', null, ['price filter'], ['insert products', 'change product price']],
    ['products', 'ix_products_updated', '(updated_at)', null, [], ['insert products', 'change product price']],
    ['orders', 'ix_orders_store_status', '(tenant_id, store_id, status, id)', null, ['merchant orders by status'], ['insert orders', 'change order status']],
    ['orders', 'ix_orders_placed_report', '(placed_at, status, currency, total_amount)', null, ['admin overview, 90 days'], ['insert orders', 'change order status']],
    ['orders', 'ix_orders_store_report', '(tenant_id, store_id, placed_at, status, payment_status, currency, total_amount)', 'ix_orders_store_time (tenant_id, store_id, placed_at)', ['merchant sales, store 1, 90 days'], ['insert orders', 'change order status']],
    ['events', 'ix_events_time_type', '(event_time, event_type)', 'ix_events_time (event_time)', ['admin events, 90 days'], ['insert events']],
    ['users', 'ix_users_platform_role', '(platform_role, id)', null, [], ['insert users']],
  ];
  const withAll = {}, leaveOneOut = {}, measure = async (p, w) => { const o = {}; for (const x of p) o[x] = await read(now, x); for (const x of w) o[`${x} ×${N}`] = await write(x); return o; };
  for (const [table, index, definition, replaced, p, w] of indexes) {
    const mb = await size(table, index); withAll[index] = await measure(p, w);
    await conn.query(`ALTER TABLE ${table} DROP INDEX ${index}${replaced ? `, ADD INDEX ${replaced}` : ''}`); await conn.query(`ANALYZE TABLE ${table}`); const without = await measure(p, w), oldMb = replaced ? await size(table, replaced.split(' ')[0]) : 0;
    await conn.query(`ALTER TABLE ${table} ADD INDEX ${index} ${definition}${replaced ? `, DROP INDEX ${replaced.split(' ')[0]}` : ''}`); await conn.query(`ANALYZE TABLE ${table}`);
    leaveOneOut[index] = { table, replaced: replaced?.split(' ')[0] ?? null, sizeMB: mb, replacedMB: oldMb, effects: Object.fromEntries(Object.keys(without).map(k => [k, { withoutMs: without[k], withMs: withAll[index][k] }])) };
    console.log(index, `${mb} MB`, Object.entries(leaveOneOut[index].effects).map(([k, v]) => `${k}: ${v.withoutMs.median} -> ${v.withMs.median} ms`).join('; '));
  }
  // What 017 is for: rows locked by the administrators' FOR UPDATE.
  const lockedRows = async () => {
    await conn.beginTransaction(); await conn.query("SELECT id, status FROM users WHERE platform_role='platform_admin' ORDER BY id FOR UPDATE");
    const [[r]] = await writer.query("SELECT COUNT(DISTINCT lock_data) AS n FROM performance_schema.data_locks WHERE object_name='users' AND lock_type='RECORD' AND index_name='PRIMARY'"); await conn.rollback(); return Number(r.n); };
  const locks = { with017: await lockedRows() }; await conn.query('ALTER TABLE users DROP INDEX ix_users_platform_role'); locks.without017 = await lockedRows();
  saveJson('t02-tradeoffs.json', { mysql: server.version, commit, rowsPerWrite: N, onlineBuild, earlierCode, leaveOneOut, adminLockRows: locks });
  console.log(locks); console.table(Object.fromEntries(Object.keys(earlierCode['migrations 001-011']).map(n => [n, Object.fromEntries(Object.entries(earlierCode).map(([k, v]) => [k, v[n].median]))])));
} finally { for (const a of apps) await a.close(); await writer.end(); await conn.end(); await pool.end(); await server.stop(); rmSync(server.base, { recursive: true, force: true }); }
