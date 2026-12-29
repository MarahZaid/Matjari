// What the check of the triggers costs: per report, and per inserted order item.
//   node database/experiments/advanced-report-optimization/guard-cost.mjs
// The check reads the data dictionary, not orders, so a small server is enough. "before" is the readiness query without the function.
import './env.mjs';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { labDir, saveJson, stats, steady } from '../t01-t05/lab.mjs';
import { rebuildOrderTotals } from '../../../apps/api/src/order-totals.js';
import { addWhole, world } from './world.mjs';

const w = await world('guard-cost'), out = {};
try {
  for (let i = 0; i < 200; i++) await addWhole(w); await rebuildOrderTotals(w.conn);
  const queries = { before: 'SELECT id FROM order_totals_state WHERE id = 1', after: 'SELECT id FROM order_totals_state WHERE id = 1 AND fingerprint = order_totals_guard()' };
  const run = async (clients, count, work) => { const ms = []; let next = 0; await Promise.all(Array.from({ length: clients }, async () => { const c = await w.server.connect(); while (next < count) { const i = next++, t = performance.now(); await work(c, i); ms.push(performance.now() - t); } await c.end(); })); return ms; };
  for (const clients of [1, 8]) out[`readiness query, ${clients} client${clients > 1 ? 's' : ''}`] = await steady(async () => { const ms = { before: [], after: [] }; for (const kind of ['before', 'after', 'after', 'before', 'before', 'after']) ms[kind].push(...await run(clients, 4000, async c => { assert.equal((await c.execute(queries[kind]))[0].length, 1); })); return { beforeMs: stats(ms.before), afterMs: stats(ms.after) }; });
  // Order items are inserted into one order, each in its own transaction, with and without the two triggers on order_items.
  const [[o]] = await w.pool.query('SELECT order_id AS id,tenant_id AS t,store_id AS s,product_id AS p FROM order_items LIMIT 1'), names = ['order_items_totals_update', 'order_items_totals_delete'], text = []; for (const n of names) text.push((await w.pool.query(`SHOW CREATE TRIGGER ${n}`))[0][0]['SQL Original Statement']);
  out['insert one order item, 1 client'] = await steady(async () => { const ms = { without: [], with: [] }; for (const kind of ['without', 'with', 'with', 'without', 'without', 'with']) { for (const n of names) await w.pool.query(`DROP TRIGGER IF EXISTS ${n}`); if (kind === 'with') for (const t of text) await w.pool.query(t); ms[kind].push(...await run(1, 1500, c => c.execute("INSERT INTO order_items (order_id,tenant_id,store_id,product_id,product_name_snapshot,sku_snapshot,unit_price,currency,quantity,line_total) VALUES (?,?,?,?,'n','s',1,'USD',1,1)", [o.id, o.t, o.s, o.p]))); } return { withoutTriggersMs: stats(ms.without), withTriggersMs: stats(ms.with) }; });
  console.log(JSON.stringify(out, null, 1)); saveJson('guard-cost.json', { mysql: '8.0.46', order: 'alternating, three runs of each kind', result: out });
} finally { await w.close(); rmSync(join(labDir, 'guard-cost'), { recursive: true, force: true }); }
