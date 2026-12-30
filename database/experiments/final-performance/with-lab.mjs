// Runs a benchmark against a private MySQL server of the T01-T05 lab (own files, own socket, no network), and stops the server afterwards.
//   MATJARI_DB102_LAB=<folder> node with-lab.mjs --instance=golden|<new name> [--with=018,020] -- node api.mjs --label=... --out=...
// "golden" is the dataset made by ../t01-t05/load.mjs; the run uses a copy, so that golden stays as it was loaded.
// Any other name starts empty and gets the small fixtures of the T04/T05 tests. 018 and 020 are applied to that private server only.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyFile, applyMigrations, copyInstance, removeInstance, schema, startServer } from '../t01-t05/lab.mjs';
import { applyProposal, releaseB } from '../advanced-report-optimization/arms.mjs';
import { checkout, fillCart, seed } from '../t01-t05/fixtures.mjs';
import { startApp } from '../t01-t05/lab.mjs';
import { rebuildEventRollup } from '../../../apps/api/src/event-rollup.js';
import { rebuildOrderTotals } from '../../../apps/api/src/order-totals.js';

const args = process.argv.slice(2), at = args.indexOf('--'), opt = Object.fromEntries(args.slice(0, at).map(a => /^--([a-z]+)=(.+)$/.exec(a).slice(1))), command = args.slice(at + 1);
if (at < 0 || !command.length || !opt.instance) throw new Error('Usage: with-lab.mjs --instance=<name> [--with=018,020] -- <command>');
const wanted = (opt.with ?? '').split(',').filter(Boolean); if (!wanted.every(x => ['018', '020'].includes(x))) throw new Error('--with accepts 018 and 020');
const golden = opt.instance === 'golden', name = golden ? 'final-performance' : opt.instance;
if (golden) copyInstance('golden', name);
const server = await startServer(name, { fresh: !golden, options: ['--innodb-buffer-pool-size=512M', '--innodb-redo-log-capacity=128M'] }); let code = 1;
try {
  if (!golden) await applyMigrations(server, 11);
  if (wanted.length) for (const file of releaseB) await applyFile(server, file);
  const pool = server.pool(8);
  if (!golden) {
    const world = await seed(pool, { tenants: 3, storesPerTenant: 2, productsPerStore: 12, customers: 40, stock: 100000 }), app = await startApp(pool);
    for (let i = 0; i < 60; i++) { const c = world.customers[i % 40], s = world.stores[i % 7 % 6]; await fillCart(pool, c, [[s.products[i % 12], 1 + i % 3]]); const r = await checkout(app, c, `fixture-${i}`); if (r.status !== 201) throw new Error('Fixture order failed'); }
    await app.close(); await pool.query("UPDATE orders SET status='cancelled' WHERE id%9=0"); await pool.query("UPDATE payments SET status='failed' WHERE order_id%9=0");
  }
  const c = await server.connect(); if (wanted.length) await rebuildEventRollup(c); if (wanted.includes('020')) { await applyProposal(server); await rebuildOrderTotals(c); }
  await c.query('ANALYZE TABLE orders, order_items, products, events'); const [[id]] = await c.query('SELECT @@server_uuid AS uuid'); await c.end(); await pool.end();
  const authorization = join(server.base, 'authorization.json');
  writeFileSync(authorization, JSON.stringify({ approvedBy: 'with-lab.mjs, for the server it started itself', data: 'generated', originals: [], serverUuid: id.uuid, database: schema, expires: new Date(Date.now() + 864e5).toISOString() }));
  code = await new Promise(done => spawn(command[0], command.slice(1), { stdio: 'inherit', env: { ...process.env, PERF_DB_SOCKET: server.socket, PERF_DB_USER: 'root', PERF_AUTHORIZATION: authorization } }).once('exit', c => done(c ?? 1)));
} finally { await server.stop(); removeInstance(name); }
process.exitCode = code;
