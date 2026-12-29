// How should the totals follow the orders? The same order transactions run on one server under each strategy.
//   none      deployed schema
//   append    the proposal: a trigger appends the change
//   counter   a trigger updates the total itself
//   dirty     a trigger records only that this store and day changed
// Eight clients write to the largest store on the same day, the worst case for shared rows. "Pause" is time that a transaction
// spends elsewhere after its order was inserted, as the checkout does with its other statements over the network.
import { needSpace } from './env.mjs';
import { applyFile, copyInstance, removeInstance, round, saveJson, sleep, stats, watchCpu } from '../t01-t05/lab.mjs';
import { applyProposal, ensureB, experiment, start } from './arms.mjs';

await ensureB(); needSpace(1.5e9); copyInstance('arm-b', 'strategies'); const server = await start('strategies'), pool = server.pool(9), out = {};
const drop = async () => { for (const t of ['orders_totals_insert', 'orders_totals_update', 'orders_totals_delete', 'order_items_totals_update', 'order_items_totals_delete']) await pool.query(`DROP TRIGGER IF EXISTS ${t}`); await pool.query('DROP FUNCTION IF EXISTS order_totals_guard'); };
const strategies = { none: drop, append: async () => { await drop(); await pool.query('DROP TABLE IF EXISTS order_daily_totals, order_total_changes, order_totals_state, product_daily_sales'); await applyProposal(server); },
  counter: async () => { await drop(); await applyFile(server, experiment('counter-triggers')); }, dirty: async () => { await drop(); await pool.query('DROP TABLE IF EXISTS order_dirty_days'); await applyFile(server, experiment('dirty-day-triggers')); } };
const waits = async () => Object.fromEntries((await pool.query("SHOW GLOBAL STATUS WHERE Variable_name IN ('Innodb_row_lock_waits','Innodb_row_lock_time')"))[0].map(x => [x.Variable_name, Number(x.Value)]));
try {
  await applyProposal(server); const stop = watchCpu();
  for (let n = 0; n < 4; n++) for (const name of n % 2 ? Object.keys(strategies).reverse() : Object.keys(strategies)) { await strategies[name](); for (const pause of [0, 10]) {
    const before = await waits(), ms = [], errors = {}, end = performance.now() + 1500;
    await Promise.all(Array.from({ length: 8 }, async (_, k) => { const c = await pool.getConnection(); while (performance.now() < end) { const t = performance.now(); try { await c.beginTransaction();
      const [{ insertId }] = await c.execute("INSERT INTO orders (checkout_reference,tenant_id,store_id,customer_id,currency,subtotal,total_amount) VALUES (UUID(),5,5,?,'ILS',10,10)", [1 + k]);
      if (pause) await sleep(pause); await c.execute("INSERT INTO order_items (order_id,tenant_id,store_id,product_id,product_name_snapshot,sku_snapshot,unit_price,currency,quantity,line_total) VALUES (?,5,5,241,'n','s',10,'ILS',1,10)", [insertId]);
      await c.commit(); await c.beginTransaction(); await c.execute("UPDATE orders SET status='confirmed' WHERE id=?", [insertId]); if (pause) await sleep(pause); await c.commit(); ms.push(performance.now() - t); } catch (e) { await c.rollback(); errors[e.code] = (errors[e.code] ?? 0) + 1; } } c.release(); }));
    if (!n) continue; const after = await waits(), o = out[`${name}, pause ${pause} ms`] ??= { ms: [], ordersPerSecond: [], lockWaits: 0, lockWaitMs: 0, errors: {} };
    o.ms.push(...ms); o.ordersPerSecond.push(round(ms.length / 1.5, 0)); o.lockWaits += after.Innodb_row_lock_waits - before.Innodb_row_lock_waits; o.lockWaitMs += after.Innodb_row_lock_time - before.Innodb_row_lock_time; for (const k in errors) o.errors[k] = (o.errors[k] ?? 0) + errors[k]; } }
  const cpu = stop(), result = Object.fromEntries(Object.entries(out).map(([k, o]) => [k, { ...o, ms: stats(o.ms) }]));
  for (const [k, o] of Object.entries(result)) console.log(k.padEnd(24), `${o.ordersPerSecond} orders/s, median ${o.ms.median} ms, p95 ${o.ms.p95} ms, lock waits ${o.lockWaits} (${o.lockWaitMs} ms)`, o.errors);
  saveJson('strategies.json', { clients: 8, transaction: 'insert order and item, commit; confirm it, commit', store: 'one store, one day', cpu, result });
} finally { await pool.end(); await server.stop(); removeInstance('strategies'); }
