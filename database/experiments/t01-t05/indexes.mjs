// T02: the application's own SQL, old and new code, with and without migration 016, on identical data.
// Also index size, build time and write cost. node indexes.mjs --commit=<commit before the change>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { applyFile, copyInstance, round, rowsRead, saveJson, saveText, sourceAt, startApp, startServer, stats, steady } from './lab.mjs';

const opt = Object.fromEntries(process.argv.slice(2).map(a => /^--([a-z]+)=(.+)$/.exec(a).slice(1))); assert(opt.commit, 'Give --commit');
const migration = 'database/migrations/016_proposed_t02_workload_indexes.sql';
copyInstance('golden', 'indexes'); const server = await startServer('indexes');
const pool = server.pool(4), conn = await server.connect(), apps = [];
try {
  const customers = 50000, admin = customers + 201, owner = s => customers + (s - 1) % 200 + 1, seller = s => `/api/tenants/${(s - 1) % 200 + 1}/stores/${s}`, dates = 'from=2026-09-30&to=2026-12-28';
  // name, path, user, how to recognise the statement
  const queries = [
    ['home: newest products', '/api/products?limit=20', null, /^WITH page/], ['search, common word', '/api/products?q=Lamp&limit=20', null, /^WITH page/], ['search, rare word', '/api/products?q=Rug%201234&limit=20', null, /^WITH page/],
    ['price filter', '/api/products?currency=USD&minPrice=100&maxPrice=150&sort=price-asc&limit=20', null, /^WITH page/],
    ['merchant orders by status (store 300)', `${seller(300)}/orders?status=confirmed&limit=20`, owner(300), /FROM orders o/],
    ['admin orders by status, 90 days', `/api/admin/analytics/overview?${dates}`, admin, /SELECT status, COUNT/], ['admin sales by currency, 90 days', `/api/admin/analytics/overview?${dates}`, admin, /AS totalSales/],
    ['admin events by type, 90 days', `/api/admin/analytics/events?${dates}`, admin, /AS eventType/], ['admin events by day, 90 days', `/api/admin/analytics/trends?${dates}`, admin, /AS eventDate/],
    ['merchant sales totals (store 1), 90 days', `${seller(1)}/analytics/sales?${dates}`, owner(1), /AS cancelledOrders/], ['merchant top products (store 1), 90 days', `${seller(1)}/analytics/sales?${dates}`, owner(1), /AS productId/],
    ['control: store page', '/api/stores/lab-store-1/products?limit=20', null, /^WITH eligible_store/], ['control: merchant orders', `${seller(1)}/orders?limit=20`, owner(1), /FROM orders o/], ['control: order history', '/api/customer/orders?limit=20', 77, /FROM orders o/],
  ];
  // Statements are captured from the running application at the start of every arm, because a rare
  // search may need a second statement. An attempt = all of them until one succeeds.
  const versions = {}, captures = {};
  for (const [code, commit] of [['old code', opt.commit], ['new code', null]]) {
    let seen = []; const note = (s, p) => { seen.push([s, p ?? []]); };
    const db = { execute: (s, p) => { note(s, p); return pool.execute(s, p); }, query: (s, p) => pool.query(s, p), async getConnection() { const c = await pool.getConnection(); return { execute: (s, p) => { note(s, p); return c.execute(s, p); }, query: (s, p) => c.query(s, p), beginTransaction: () => c.beginTransaction(), commit: () => c.commit(), rollback: () => c.rollback(), release: () => c.release() }; } };
    const app = await startApp(db, { source: sourceAt(commit), publicEvents: false }); apps.push(app); versions[code] = {};
    captures[code] = async () => { for (const [name, path, user, match] of queries) { seen = []; const r = await app.request(path, { user }); assert.equal(r.status, 200, name); const hit = seen.filter(([s]) => match.test(s.trim())); assert(hit.length, name); versions[code][name] = hit; } };
  }
  const results = Object.fromEntries(queries.map(([n]) => [n, {}])), plans = [];
  async function measure(code, indexes) {
    await captures[code]();
    for (const [name] of queries) {
      const list = versions[code][name], [sql, params] = list.at(-1); if (code === 'new code' && sql === versions['old code'][name].at(-1)[0]) continue;
      const attempt = async () => { for (const [s, p] of list) try { return await conn.execute(s, p); } catch (e) { if (e.code !== 'ER_QUERY_TIMEOUT') throw e; } throw new Error(`${name} timed out`); };
      const [rows] = await attempt(), ms = await steady(async () => { const times = [], began = performance.now(); while (times.length < 15 && (times.length < 3 || performance.now() - began < 5000)) { const t = performance.now(); await attempt(); times.push(performance.now() - t); } return stats(times); });
      const [tree] = await conn.query(`EXPLAIN ANALYZE ${sql}`, params);
      // A second search attempt also reads up to 1,001 matches for the total. The page uses the first 21.
      const used = /^WITH page/.test(sql.trim()) ? rows.slice(0, 21) : rows;
      results[name][`${code}, ${indexes}`] = { ms, rowsRead: await rowsRead(conn, sql, params), statements: list.length, rows: used.length, resultSha256: createHash('sha256').update(JSON.stringify(used)).digest('hex') };
      plans.push(`${name} | ${code}, ${indexes}\nparams ${JSON.stringify(params)}\n${sql.trim()}\n\n${Object.values(tree[0])[0]}`);
    }
  }
  const sizes = async () => Object.fromEntries((await conn.query("SELECT CONCAT(table_name,'.',index_name) k, stat_value*@@innodb_page_size b FROM mysql.innodb_index_stats WHERE database_name=DATABASE() AND stat_name='size' AND table_name IN ('products','orders','events')"))[0].map(r => [r.k, Number(r.b)]));
  // The same rows are inserted and removed in every arm. Only the INSERT/UPDATE and its commit are timed.
  const N = 5000, writes = {
    [`insert ${N} orders`]: [`INSERT INTO orders (checkout_reference,tenant_id,store_id,customer_id,status,payment_status,currency,subtotal,total_amount,placed_at) SELECT 'lab-write',tenant_id,store_id,customer_id,'pending','unpaid',currency,subtotal,total_amount,'2026-12-28 13:00:00' FROM orders WHERE id<=${N}`, "DELETE FROM orders WHERE checkout_reference='lab-write'"],
    [`change status of ${N} orders`]: [`UPDATE orders SET status=IF(status='shipped','delivered','shipped'),updated_at=updated_at WHERE id<=${N}`, null],
    [`insert ${N} events`]: [`INSERT INTO events (id,tenant_id,store_id,event_type,event_time) SELECT id+900000000,tenant_id,store_id,event_type,'2026-12-28 13:00:00' FROM events WHERE id<=${N}`, 'DELETE FROM events WHERE id>900000000'],
    [`insert ${N} products`]: [`INSERT INTO products (id,tenant_id,store_id,sku,name,description,price,currency,active,created_at) SELECT id+900000000,tenant_id,store_id,CONCAT('W-',id),name,description,price,currency,active,created_at FROM products WHERE id<=${N}`, 'DELETE FROM products WHERE id>900000000'],
  }, writeResults = Object.fromEntries(Object.keys(writes).map(k => [k, {}]));
  async function measureWrites(label) { for (const [name, [sql, undo]] of Object.entries(writes)) writeResults[name][label] = await steady(async () => { const t = []; for (let i = 0; i < 7; i++) { const s = performance.now(); await conn.query(sql); if (i) t.push(performance.now() - s); if (undo) await conn.query(undo); } return stats(t); }); }

  await conn.query('SELECT COUNT(*) FROM orders'); await conn.query('SELECT COUNT(*) FROM events FORCE INDEX(PRIMARY)');
  await measure('old code', 'old indexes'); await measure('new code', 'old indexes'); await measureWrites('without 016');
  const before = await sizes(), t = performance.now(); await applyFile(server, migration); const buildSeconds = round((performance.now() - t) / 1000, 1);
  await conn.query('ANALYZE TABLE products, orders, events'); const after = await sizes();
  await measure('old code', 'new indexes'); await measure('new code', 'new indexes'); await measureWrites('with 016');
  for (const [name, arms] of Object.entries(results)) assert.equal(new Set(Object.values(arms).map(a => a.resultSha256)).size, 1, `${name}: results differ between arms`);
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])], sizeTable = Object.fromEntries(names.map(k => [k, { before: before[k] ?? 0, after: after[k] ?? 0 }]));
  const added = names.filter(k => !before[k]), dropped = names.filter(k => !after[k]);
  const summary = Object.fromEntries(Object.entries(results).map(([n, a]) => { const o = a['old code, old indexes'], f = a['new code, new indexes'] ?? a['old code, new indexes']; return [n, { beforeMs: o.ms.median, afterMs: f.ms.median, speedup: round(o.ms.median / f.ms.median, 1), rowsReadBefore: o.rowsRead, rowsReadAfter: f.rowsRead }]; }));
  saveText('t02-plans.txt', plans.join(`\n\n${'='.repeat(100)}\n`));
  saveJson('t02-indexes.json', { mysql: server.version, options: opt, buildSeconds, summary, identicalResultsInEveryArm: true, addedBytes: added.reduce((n, k) => n + after[k], 0), droppedBytes: dropped.reduce((n, k) => n + before[k], 0), added, dropped, sizeTable, writes: writeResults, results });
  console.table(summary); console.table(Object.fromEntries(Object.entries(writeResults).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([l, s]) => [l, s.median]))]))); console.table(Object.fromEntries([...added, ...dropped].map(k => [k, sizeTable[k]]))); console.log('build seconds', buildSeconds);
} finally { for (const a of apps) await a.close(); await conn.end(); await pool.end(); await server.stop(); rmSync(server.base, { recursive: true, force: true }); }
