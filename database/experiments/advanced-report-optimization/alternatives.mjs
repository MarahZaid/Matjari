// Which way of answering each part of the two reports is worth building? All candidates exist side by side in one
// instance (arm C plus experiment tables). Every variant must return the same rows as the SQL of the application at commit b268c58.
//   node database/experiments/advanced-report-optimization/alternatives.mjs
import { range } from './env.mjs';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyFile, evidenceDir, removeInstance, round, rowsRead, saveJson, saveText, stats, steady } from '../t01-t05/lab.mjs';
import { ensure, ensureC, experiment, start } from './arms.mjs';
import { orderTotals, productSales } from '../../../apps/api/src/order-totals.js';

await ensureC();
await ensure('arm-x', 'arm-c', async s => {
  const c = await s.connect(); await c.query('ALTER TABLE order_items ADD INDEX ix_order_items_report (tenant_id, store_id, order_id, product_id, currency, quantity, line_total) INVISIBLE');
  await applyFile(s, experiment('platform-daily')); await c.query('ANALYZE TABLE order_items, order_platform_daily'); await c.end(); });
const { largestStore: big } = JSON.parse(readFileSync(join(evidenceDir, 'dataset.json'))), { from, to } = range;
const scope = [big.tenant, big.store, from, to], all = [from, to];
const placed = 'o.placed_at >= ? AND o.placed_at < DATE_ADD(?, INTERVAL 1 DAY)', mine = 'o.tenant_id=CAST(? AS UNSIGNED) AND o.store_id=CAST(? AS UNSIGNED)';

// --- admin overview. One row per status and one per currency.
const adminFrom = source => `WITH cells AS (${source}) SELECT 1 AS part, FIELD(status,'pending','confirmed','processing','shipped','delivered','cancelled') AS position, status AS name, SUM(n) AS n, NULL AS amount FROM cells GROUP BY position, status
  UNION ALL SELECT 2, 0, currency, NULL, CAST(SUM(amount) AS CHAR) FROM cells WHERE status<>'cancelled' GROUP BY currency ORDER BY part, position, name`;
const admin = {
  'current: two statements': [["SELECT 1 AS part, status AS name, COUNT(*) AS n, NULL AS amount FROM orders o WHERE " + placed + " GROUP BY status ORDER BY status", all],
    [`SELECT 2 AS part, currency AS name, NULL AS n, CAST(SUM(total_amount) AS CHAR) AS amount FROM orders o WHERE status <> 'cancelled' AND ${placed} GROUP BY currency ORDER BY currency`, all]],
  'rewrite: one scan for both': [[adminFrom(`SELECT status, currency, COUNT(*) AS n, SUM(total_amount) AS amount FROM orders o WHERE ${placed} GROUP BY status, currency`), all]],
  'hybrid: totals, last 7 days from orders': [[adminFrom(`SELECT status, currency, SUM(n) AS n, SUM(amount) AS amount FROM (SELECT status, currency, order_count AS n, amount FROM order_daily_totals WHERE order_date >= ? AND order_date < '2026-12-21'
    UNION ALL SELECT status, currency, COUNT(*), SUM(total_amount) FROM orders o WHERE o.placed_at >= '2026-12-21' AND o.placed_at < DATE_ADD(?, INTERVAL 1 DAY) GROUP BY status, currency) h GROUP BY status, currency`), all]],
  'totals per store and day (proposal)': [[adminFrom(orderTotals({ from, to }).sql), orderTotals({ from, to }).params]],
  'separate totals for the platform': [[adminFrom('SELECT status, currency, SUM(order_count) AS n, SUM(amount) AS amount FROM order_platform_daily WHERE order_date BETWEEN ? AND ? GROUP BY status, currency'), all]],
};
// --- merchant sales without the products: totals, by status, daily.
const merchantRead = (source, params) => [
  [`SELECT currency, SUM(n) AS orders, SUM(IF(status='cancelled',n,0)) AS cancelled, CAST(SUM(CASE WHEN status<>'cancelled' THEN amount ELSE 0 END) AS CHAR) AS gross, CAST(SUM(CASE WHEN payment_status='paid' THEN amount ELSE 0 END) AS CHAR) AS paid,
    CAST(CAST(SUM(CASE WHEN status<>'cancelled' THEN amount END)/SUM(CASE WHEN status<>'cancelled' THEN n END) AS DECIMAL(25,2)) AS CHAR) AS average FROM (${source}) t GROUP BY currency ORDER BY currency`, params],
  [`SELECT status, SUM(n) AS n FROM (${source}) t GROUP BY position, status ORDER BY position`, params],
  [`SELECT DATE_FORMAT(order_date,'%Y-%m-%d') AS date, currency, SUM(n) AS orders, CAST(SUM(CASE WHEN status<>'cancelled' THEN amount ELSE 0 END) AS CHAR) AS gross FROM (${source}) t GROUP BY order_date, currency ORDER BY order_date, currency`, params]];
const own = orderTotals({ tenant: big.tenant, store: big.store, from, to });
const merchant = {
  'current: three statements': [
    [`SELECT o.currency, COUNT(*) AS orders, SUM(o.status='cancelled') AS cancelled, CAST(SUM(CASE WHEN o.status <> 'cancelled' THEN o.total_amount ELSE 0 END) AS CHAR) AS gross, CAST(SUM(CASE WHEN o.payment_status='paid' THEN o.total_amount ELSE 0 END) AS CHAR) AS paid,
      CAST(CAST(AVG(CASE WHEN o.status <> 'cancelled' THEN o.total_amount END) AS DECIMAL(25,2)) AS CHAR) AS average FROM orders o WHERE ${mine} AND ${placed} GROUP BY o.currency ORDER BY o.currency`, scope],
    [`SELECT o.status, COUNT(*) AS n FROM orders o WHERE ${mine} AND ${placed} GROUP BY o.status ORDER BY o.status`, scope],
    [`SELECT DATE_FORMAT(o.placed_at,'%Y-%m-%d') AS date, o.currency, COUNT(*) AS orders, CAST(SUM(CASE WHEN o.status <> 'cancelled' THEN o.total_amount ELSE 0 END) AS CHAR) AS gross FROM orders o WHERE ${mine} AND ${placed} GROUP BY date,o.currency ORDER BY date,o.currency`, scope]],
  'totals per store and day (proposal)': merchantRead(own.sql, own.params),
};
// --- top products
const names = 'JOIN products p ON p.tenant_id=CAST(? AS UNSIGNED) AND p.store_id=CAST(? AS UNSIGNED) AND p.id=top.product_id ORDER BY top.units DESC,top.product_id,top.currency';
const top = (body, hint = '', join = 'orders o JOIN order_items i ON i.tenant_id=o.tenant_id AND i.store_id=o.store_id AND i.order_id=o.id') => `SELECT CAST(top.product_id AS CHAR) AS productId, p.name, top.currency, top.units, CAST(top.gross AS CHAR) AS grossSales
  FROM (SELECT ${hint} i.product_id, i.currency, SUM(i.quantity) AS units, SUM(i.line_total) AS gross FROM ${join} WHERE ${body} GROUP BY i.product_id,i.currency ORDER BY units DESC,i.product_id,i.currency LIMIT 10) top ${names}`;
const sold = `${mine} AND ${placed} AND o.status <> 'cancelled'`, tail = [big.tenant, big.store];
const hashJoin = '/*+ JOIN_ORDER(o, i) BNL(i) NO_INDEX(i ix_order_items_order) INDEX(i ix_order_items_report) */', itemsOfStore = ' AND i.tenant_id=CAST(? AS UNSIGNED) AND i.store_id=CAST(? AS UNSIGNED)';
const unkeyed = 'orders o JOIN order_items i ON i.order_id=o.id+0';
const bounds = ` AND i.order_id BETWEEN (SELECT MIN(o.id) FROM orders o WHERE ${mine} AND ${placed}) AND (SELECT MAX(o.id) FROM orders o WHERE ${mine} AND ${placed})`;
const sales = productSales({ tenant: big.tenant, store: big.store, from, to });
const products = {
  'current': [[top(sold), [...scope, ...tail]]],
  'covering index on order_items': [[top(sold), [...scope, ...tail], true]],
  'covering index, hash join over all items of the store': [[top(sold + itemsOfStore, hashJoin, unkeyed), [...scope, ...tail, ...tail], true]],
  'covering index, hash join over the ID range of the orders': [[top(sold + itemsOfStore + bounds, hashJoin, unkeyed), [...scope, ...tail, ...scope, ...scope, ...tail], true]],
  'daily product sales (proposal)': [[`SELECT CAST(top.product_id AS CHAR) AS productId, p.name, top.currency, top.n AS units, CAST(top.amount AS CHAR) AS grossSales FROM (${sales.sql} ORDER BY n DESC,product_id,currency LIMIT 10) top ${names.replace('top.units', 'top.n')}`, [...sales.params, ...tail]]],
};

const server = await start('arm-x'), pool = server.pool(9, { dateStrings: true }), out = { mysql: server.version, range, largestStore: big, reports: {} }, plans = [];
try {
  const visible = (c, on) => c.query(`SET SESSION optimizer_switch='use_invisible_indexes=${on ? 'on' : 'off'}'`);
  const answer = async (c, statements) => { const rows = []; for (const [sql, params, extra] of statements) { await visible(c, extra); rows.push(...(await c.query({ sql, values: params }))[0]); }
    return rows.map(r => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'position').map(([k, v]) => [k, v === null ? null : String(v)]))); };
  for (const [report, variants] of Object.entries({ 'Admin overview: orders and sales, 90 days': admin, 'Merchant sales, largest store: totals, status, daily': merchant, 'Merchant sales, largest store: top products': products })) {
    let expected; out.reports[report] = {};
    for (const [name, statements] of Object.entries(variants)) {
      const c = await pool.getConnection(), given = JSON.stringify(await answer(c, statements)); expected ??= given; assert.equal(given, expected, `${report} / ${name}: different answer`);
      let rows = 0; for (const [sql, params, extra] of statements) { await visible(c, extra); rows += await rowsRead(c, sql, params);
        const [tree] = await c.query(`EXPLAIN ANALYZE ${sql}`, params); plans.push(`${report}\n${name}\n\n${sql}\nparameters ${JSON.stringify(params)}\n\n${Object.values(tree[0])[0]}`); }
      const measured = await steady(async () => {
        const single = [], until = performance.now() + 2500; while (single.length < 5 || (single.length < 40 && performance.now() < until)) { const t = performance.now(); await answer(c, statements); single.push(performance.now() - t); }
        const many = [], end = performance.now() + 2500; const others = await Promise.all(Array.from({ length: 8 }, (_, i) => i ? pool.getConnection() : c));
        await Promise.all(others.map(async o => { do { const t = performance.now(); await answer(o, statements); many.push(performance.now() - t); } while (performance.now() < end); })); others.slice(1).forEach(o => o.release());
        return { oneClientMs: stats(single), eightClientsMs: stats(many) }; }, 3);
      c.release(); out.reports[report][name] = { rowsRead: rows, statements: statements.length, ...measured };
      console.log(`${report} | ${name}: rows ${rows}, 1 client ${measured.oneClientMs.median} ms, 8 clients ${measured.eightClientsMs.median} ms`);
    }
  }
  const [sizes] = await pool.query(`SELECT CONCAT(table_name,'.',index_name) AS name, stat_value*@@innodb_page_size/1048576 AS mb FROM mysql.innodb_index_stats WHERE database_name=DATABASE() AND stat_name='size' AND table_name IN ('orders','order_items','order_daily_totals','order_platform_daily','product_daily_sales') ORDER BY 1`);
  out.sizeMB = Object.fromEntries(sizes.map(s => [s.name, round(s.mb, 1)]));
  const [counts] = await pool.query('SELECT (SELECT COUNT(*) FROM order_daily_totals) AS order_daily_totals, (SELECT COUNT(*) FROM order_platform_daily) AS order_platform_daily, (SELECT COUNT(*) FROM product_daily_sales) AS product_daily_sales'); out.tableRows = counts[0]; console.log(out.sizeMB, out.tableRows);
  saveJson('alternatives.json', out); saveText('alternatives-plans.txt', plans.join(`\n\n${'='.repeat(100)}\n`));
} finally { await pool.end(); await server.stop(); removeInstance('arm-x'); }
