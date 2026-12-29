// The compared schemas. Every arm starts from the same files as "golden".
//   A  001-011: before the reporting optimizations
//   B  A + 017, reduced 016, 018: the deployed release (never the original 016 or 019)
//   C  B + the proposal of this round
import { needSpace, repository, sharedSettings } from './env.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyFile, copyInstance, labDir, startServer } from '../t01-t05/lab.mjs';
import { rebuildEventRollup } from '../../../apps/api/src/event-rollup.js';
import { rebuildOrderTotals } from '../../../apps/api/src/order-totals.js';

export const releaseB = ['database/migrations/017_proposed_users_role_lock_index.sql', 'database/releases/final-50m/016_reduced_orders_report_indexes.sql', 'database/migrations/018_proposed_event_daily_counts.sql'];
export const proposal = ['database/releases/advanced-report-optimization/020_order_report_totals.sql'];
// One statement at a time, as the mysql client of release.sh does: see triggerProblem in order-totals.js.
export const statementsOf = file => readFileSync(join(repository, file), 'utf8').replace(/^--.*$/gm, '').split(/;\s*\n/).map(x => x.trim()).filter(x => x && !x.startsWith('SELECT DATABASE()'));
export async function applyProposal(server) { const c = await server.connect(); try { for (const f of proposal) for (const q of statementsOf(f)) await c.query(q); } finally { await c.end(); } }
export const experiment = file => `database/experiments/advanced-report-optimization/candidates/${file}.sql`;
export const start = (name, options = []) => startServer(name, { options: [...sharedSettings, ...options] });

// Built once and kept; working copies are made from it.
export async function ensure(name, from, build) {
  if (existsSync(join(labDir, name, 'READY'))) return;
  needSpace(2e9); copyInstance(from, name); const server = await startServer(name, { options: [...sharedSettings, '--innodb-buffer-pool-size=2G'] });
  try { await build(server); await server.stop(); server.ready(); } finally { await server.stop(); }
}
export const analyze = async server => { const c = await server.connect(); await c.query('ANALYZE TABLE orders, order_items, payments'); await c.end(); };
export const ensureB = () => ensure('arm-b', 'golden', async s => { for (const f of releaseB) await applyFile(s, f); const c = await s.connect(); await rebuildEventRollup(c); await c.end(); await analyze(s); });
export async function ensureC() {
  await ensureB();
  await ensure('arm-c', 'arm-b', async s => { await applyProposal(s); const c = await s.connect(); console.log(await rebuildOrderTotals(c)); await c.end(); await analyze(s); });
}
