// T02: the pages that were slow, with one client and with eight at once, for each version of code and schema.
// node concurrent.mjs --commit=<earlier code> [--seconds=6] [--name=t02-concurrent] [--arms=a,b] [--inplace=yes]
// Every arm starts from an identical copy of the loaded dataset. --inplace=yes changes the loaded dataset itself, one arm
// after the other (--applied=yes: the migrations are already there), for a larger dataset that does not fit on the disk twice; use a separate lab folder for that. All eight clients request the same kind of page.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { applyFile, copyInstance, evidenceDir, root, round, saveJson, sourceAt, startApp, startServer, stats, steady } from './lab.mjs';

const opt = Object.fromEntries(process.argv.slice(2).map(a => /^--([a-z]+)=(.+)$/.exec(a).slice(1))), seconds = Number(opt.seconds ?? 6); assert(opt.commit, 'Give --commit');
const { refreshEventRollup, verifyEventRollup } = await import(join(root, 'apps/api/src/event-rollup.js')), { refreshSearchWords, verifySearchWords } = await import(join(root, 'apps/api/src/search-words.js'));
const size = JSON.parse(readFileSync(join(evidenceDir, 'dataset.json'))), admin = size.options.customers + size.options.tenants + 1, dates = 'from=2026-09-30&to=2026-12-28';
const file = n => `database/migrations/${n}`, first = [file('016_proposed_t02_workload_indexes.sql'), file('017_proposed_users_role_lock_index.sql')], next = [...first, file('018_proposed_event_daily_counts.sql'), file('019_proposed_product_search_words.sql')];
const search = q => `/api/products?q=${encodeURIComponent(q)}&limit=20`;
const pages = {
  'admin events by type, 90 days': [[`/api/admin/analytics/events?${dates}`], admin], 'admin events by day, 90 days': [[`/api/admin/analytics/trends?${dates}`], admin], 'admin overview, 90 days': [[`/api/admin/analytics/overview?${dates}`], admin],
  'search: common words': [['Lamp', 'Chair', 'Organic', 'Mug'].map(search)], 'search: two words, some matches': [['Smart Camera', 'Vintage Clock', 'Compact Rug', 'Modern Table'].map(search)],
  'search: few matches': [['Wallet 77', 'Lamp 5432', 'Rug 123', 'Clock 99'].map(search)], 'search: no match': [['zzz', 'Rug 1234567', 'telescope', 'testing zebra'].map(search)],
};
const arms = { 'before (earlier code, migrations 001-011)': [opt.commit, []], 'indexes (current code, 016 and 017 only)': [null, first], 'now (current code, all migrations)': [null, next] };
const results = {}, answers = {}, setup = {}, inplace = opt.inplace === 'yes', instance = inplace ? 'golden' : 'concurrent', done = new Set(opt.applied === 'yes' ? next : []);
for (const [arm, [commit, files]] of Object.entries(arms)) {
  if (opt.arms && !opt.arms.split(',').some(a => arm.startsWith(a))) continue;
  if (!inplace) copyInstance('golden', instance); const server = await startServer(instance), pool = server.pool(10), job = await server.connect(); let app;
  try {
    if (!done.size) { const [old] = await job.query("SELECT index_name AS n FROM information_schema.statistics WHERE table_schema=DATABASE() AND index_name IN ('ix_products_active_newest','ix_users_platform_role','ix_events_time_type')"); assert.equal(old.length, 0, 'The dataset already has later migrations'); }
    const timed = async work => { const t = performance.now(), value = await work(); return { seconds: round((performance.now() - t) / 1000, 1), ...value }; }, step = setup[arm] = {};
    for (const f of files) if (!done.has(f)) { step[f.split('/').at(-1)] = await timed(() => applyFile(server, f)); if (inplace) done.add(f); }
    if (files.length > 2) {
      for (const [name, refresh, verify] of [['daily event totals', refreshEventRollup, verifyEventRollup], ['product word index', refreshSearchWords, verifySearchWords]]) {
        const fill = await timed(() => refresh(job)), again = await timed(() => refresh(job)), check = await timed(() => verify(job)); assert.deepEqual(check.differences, []); step[name] = { firstFill: fill, nextRefresh: again, verify: check }; }
      await job.query('ANALYZE TABLE event_daily_counts, search_words, search_word_products');
      const [sizes] = await job.query("SELECT table_name AS t, data_length AS d, index_length AS i FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('products','events','event_daily_counts','search_words','search_word_products')"); step.tableMB = Object.fromEntries(sizes.map(x => [x.t, { data: round(x.d / 1048576, 1), indexes: round(x.i / 1048576, 1) }])); }
    await job.query('ANALYZE TABLE products, orders, events');
    app = await startApp(pool, { source: sourceAt(commit), publicEvents: false }); results[arm] = {}; answers[arm] = {};
    for (const [name, [paths, user]] of Object.entries(pages)) {
      const bodies = []; for (const p of paths) { const r = await app.request(p, { user }); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); const { total, ...body } = r.body; bodies.push(body); } // total is optional: it may be left out after a time limit
      answers[arm][name] = createHash('sha256').update(JSON.stringify(bodies)).digest('hex');
      const load = async clients => { const times = [], end = performance.now() + seconds * 1000; let n = 0; await Promise.all(Array.from({ length: clients }, async () => { while (performance.now() < end) { const s = performance.now(), r = await app.request(paths[n++ % paths.length], { user }); assert.equal(r.status, 200); times.push(performance.now() - s); } })); return stats(times); };
      const m = results[arm][name] = { 'one client': await steady(() => load(1)), 'eight clients': await steady(() => load(8)) }; console.log(`${arm.split(' ')[0].padEnd(8)} ${name.padEnd(32)} 1 client median ${m['one client'].median} ms, 8 clients p95 ${m['eight clients'].p95} ms  (${m['eight clients'].cpu.medianMHz} MHz, rejected ${m['one client'].cpu.rejected + m['eight clients'].cpu.rejected})`);
    }
  } finally { await app?.close(); await job.end(); await pool.end(); await server.stop(); if (!inplace) rmSync(server.base, { recursive: true, force: true }); }
}
for (const name of Object.keys(pages)) assert.equal(new Set(Object.values(answers).map(a => a[name])).size, 1, `${name}: the arms give different answers`);
saveJson(`${opt.name ?? 't02-concurrent'}.json`, { options: opt, rows: size.rows, secondsPerMeasurement: seconds, identicalAnswersInEveryArm: true, targetMs: 2000, setup, results });
console.table(Object.fromEntries(Object.keys(pages).map(n => [n, Object.fromEntries(Object.entries(results).flatMap(([a, r]) => [[`${a.split(' ')[0]} 1`, r[n]['one client'].median], [`${a.split(' ')[0]} 8 p95`, r[n]['eight clients'].p95]]))])));
