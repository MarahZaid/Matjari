// Runs ../t01-t05/measure-readonly.mjs as it is, against a small private server (own files and socket, no network), and checks that nothing
// is missing: with the current and with earlier API code, and with and without 020.
//   MATJARI_DB102_LAB=<folder> node database/experiments/final-performance/check-measure-readonly.mjs
// The script accepts only a database called matjari_shared, so the tables of this private server get that name. 020 comes
// after that, because tables with triggers cannot be moved. To rename a real copy, follow README.md: one table at a time.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyFile, applyMigrations, removeInstance, root, schema, sourceAt, startApp, startServer } from '../t01-t05/lab.mjs';
import { proposal, releaseB, statementsOf } from '../advanced-report-optimization/arms.mjs';
import { checkout, fillCart, seed } from '../t01-t05/fixtures.mjs';
import { rebuildEventRollup } from '../../../apps/api/src/event-rollup.js';
import { rebuildOrderTotals } from '../../../apps/api/src/order-totals.js';

const name = 'measure-readonly', server = await startServer(name, { fresh: true, options: ['--innodb-buffer-pool-size=128M', '--innodb-redo-log-capacity=64M'] }), shared = 'matjari_shared';
try {
  await applyMigrations(server, 11); for (const f of releaseB) await applyFile(server, f);
  const pool = server.pool(8), w = await seed(pool), app = await startApp(pool), [large, small] = w.stores;
  for (let i = 0; i < 20; i++) { await fillCart(pool, w.customers[i], [[w.products[i % 16], 1], [w.products[(i + 5) % 16], 2]]); assert.equal((await checkout(app, w.customers[i], `k${i}`)).status, 201); }
  await app.close(); await pool.query("UPDATE orders SET placed_at='2026-12-20 10:00:00'-INTERVAL (id%60) DAY"); await pool.query("UPDATE events SET event_time='2026-12-20 10:00:00'-INTERVAL (id%60) DAY");
  await pool.query(`CREATE DATABASE ${shared}`); const [tables] = await pool.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema=? AND table_type='BASE TABLE'", [schema]);
  await pool.query(`RENAME TABLE ${tables.map(({ t }) => `${schema}.${t} TO ${shared}.${t}`).join(', ')}`); await pool.end();
  const c = await server.connect({ database: shared }); await rebuildEventRollup(c);
  const ids = s => ({ tenant: String(s.tenantId), store: String(s.id) }), parameters = join(server.base, 'parameters.json'), base = join(server.base, 'out'); mkdirSync(base);
  writeFileSync(parameters, JSON.stringify({ from: '2026-09-29', to: '2026-12-27', from30: '2026-11-28', largeStore: ids(large), smallStore: ids(small), search: { common: 'Product', twoWords: 'Product 1', few: '1-1-1', none: 'zzq' }, price: { currency: 'USD', min: '10', max: '150' } }));
  // Groups run at the same time, each in its own process. The times mean nothing here.
  const run = (group, label, original) => new Promise(done => { const p = spawn(process.execPath, [join(root, 'database/experiments/t01-t05/measure-readonly.mjs'), '--approved', `--group=${group}`, `--parameters=${parameters}`, `--out=${join(base, label)}`, '--clients=4', ...(original ? [`--original=${original}`] : [])], { env: { PATH: process.env.PATH, FINAL_DB_SOCKET: server.socket, FINAL_DB_USER: 'root', FINAL_DB_NAME: shared } }); let text = ''; for (const s of [p.stdout, p.stderr]) s.on('data', d => { text += d; }); p.once('exit', code => done({ code, text, file: join(base, label, `${group}-4-clients.json`) })); });
  const read = r => { assert.equal(r.code, 0, r.text); return JSON.parse(readFileSync(r.file)); }, names = (o, version) => o.statements.filter(s => s.uses.some(u => u.version === version)).flatMap(s => s.uses.filter(u => u.version === version).map(u => `${u.query} / ${u.part}`)).sort();
  for (const [label, wanted] of [['without-020', 'original tables'], ['with-020', 'order totals (020)']]) {
    if (label === 'with-020') { for (const f of proposal) for (const q of statementsOf(f)) await c.query(q); await rebuildOrderTotals(c); }
    // Four groups with four clients each stay below the number of busy threads at which the script stops itself.
    const [orders, merchant, events, catalogue] = (await Promise.all([run('orders', label, sourceAt('5e379d2')), run('merchant', label), run('events', label), run('catalogue', label)])).map(read);
    assert.deepEqual(names(orders, 'current'), ['Admin overview, 90 days / customers', 'Admin overview, 90 days / order figures']); assert.deepEqual(names(orders, 'original'), ['customers', 'orders by status', 'sales by currency'].map(x => `Admin overview, 90 days / ${x}`));
    for (const o of [orders, merchant]) for (const p of o.pages.filter(p => p.version === 'current' && /overview|sales/.test(p.query))) assert.deepEqual(p.sources, [wanted], p.query);
    assert.equal(names(merchant, 'current').filter(n => /sales/.test(n)).length, 4); assert.equal(orders.pages[0].answerSha256, orders.pages[1].answerSha256, 'old and new code answer differently');
    assert(events.pages.every(p => p.sources.join() === 'event totals (018)')); assert.equal(events.statements.length, 3); assert(catalogue.statements.length >= 6);
    for (const o of [orders, merchant, events, catalogue]) assert(!o.failed && o.statements.every(s => s.single.n && s.concurrent.n >= 4)); console.log(`PASS ${label}: ${[orders, merchant, events, catalogue].reduce((n, o) => n + o.statements.length, 0)} statements, all recognized and measured`);
  }
  // A page that the script cannot explain stops it.
  await c.query(`RENAME TABLE ${shared}.customers TO ${shared}.customers_gone`);
  const broken = await run('orders', 'broken'); assert.equal(broken.code, 1); assert.match(broken.text, /FAILED HTTP 500/); assert.equal(JSON.parse(readFileSync(broken.file)).incomplete, true); console.log('PASS a failed request ends with exit code 1 and an incomplete result'); await c.end();
} finally { await server.stop(); removeInstance(name); }
