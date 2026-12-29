// What the maintenance costs, and how slow the reports get when nobody runs it.
//   node database/experiments/advanced-report-optimization/refresh.mjs
import { needSpace, range } from './env.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { copyInstance, evidenceDir, removeInstance, round, saveJson, startApp, stats, watchCpu } from '../t01-t05/lab.mjs';
import { ensureC, start } from './arms.mjs';
import { rebuildOrderTotals, refreshOrderTotals, verifyOrderTotals } from '../../../apps/api/src/order-totals.js';

await ensureC(); needSpace(1.5e9); copyInstance('arm-c', 'refresh'); const server = await start('refresh'), pool = server.pool(9), app = await startApp(pool), c = await server.connect();
const { largestStore: big } = JSON.parse(readFileSync(join(evidenceDir, 'dataset.json'))), q = `from=${range.from}&to=${range.to}`, seconds = async f => { const t = performance.now(), value = await f(); return { seconds: round((performance.now() - t) / 1000, 2), ...value }; };
const reports = { overview: [`/api/admin/analytics/overview?${q}`, '60001'], largestStore: [`/api/tenants/${big.tenant}/stores/${big.store}/analytics/sales?${q}`, big.tenant] }, out = { backlog: [] };
try {
  const stop = watchCpu(); let done = 0;
  for (const orders of [0, 500, 5000, 50000]) {
    // Each changed order leaves two changes. The orders are spread over all days, as late status changes are.
    if (orders) { await c.query('UPDATE orders JOIN (SELECT id FROM orders WHERE status=\'shipped\' ORDER BY MD5(id) LIMIT ? OFFSET ?) x USING (id) SET status=\'delivered\'', [orders, 0]); done += orders; }
    const row = { pendingChanges: orders * 2 };
    for (const [name, [path, user]] of Object.entries(reports)) { const ms = []; for (let i = 0; i < 12; i++) { const t = performance.now(), r = await app.request(path, { user }); if (r.status !== 200) throw new Error(JSON.stringify(r.body)); ms.push(performance.now() - t); } row[`${name}Ms`] = stats(ms.slice(2)); }
    row.refresh = await seconds(() => refreshOrderTotals(c)); out.backlog.push(row); console.log(JSON.stringify(row)); }
  out.rebuild = await seconds(() => rebuildOrderTotals(c)); out.verify = await seconds(() => verifyOrderTotals(c)); out.cpu = stop(); if (out.cpu.throttled) throw new Error(`CPU throttled: ${JSON.stringify(out.cpu)}`); console.log(out.rebuild, out.verify, out.cpu); saveJson('refresh.json', out);
} finally { await c.end(); await app.close(); await pool.end(); await server.stop(); removeInstance('refresh'); }
