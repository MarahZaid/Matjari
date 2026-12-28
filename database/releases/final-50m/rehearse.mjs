// Rehearses the release on disposable MySQL 8.0.46 servers without network. It never reads .env and cannot reach the shared database.
//   node rehearse.mjs schema     rights, guards against applying both variants, foreign keys, partition proposal, checkpoint table, rollback
//   node rehearse.mjs reports    measure-readonly.mjs, unchanged, before and after: same answers, optimized SQL captured
//   node rehearse.mjs states     the same with empty and outdated totals and after the rollback
//   node rehearse.mjs ranking    T01: the script of the BEFORE run, then the one for AFTER: optimized SQL ranked
//   node rehearse.mjs locks      open transactions, running writes, a lost connection, the administrators' lock
//   node rehearse.mjs scale      10 million orders: index sizes and temporary space of the build
// MYSQLD must start MySQL 8.0.46. All parts may run at the same time: none of them compares times. All except schema copy the dataset of load.mjs.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { copyInstance, labDir, root, round, saveJson, schema as labSchema, sleep, sourceAt, startServer } from '../../experiments/t01-t05/lab.mjs';
import { freshServer, seed } from '../../experiments/t01-t05/fixtures.mjs';

const part = process.argv[2], parts = { schema, reports, states, ranking, locks, scale }; assert(parts[part], `Use one of: ${Object.keys(parts).join(', ')}`);
const here = 'database/releases/final-50m', reduced = `${here}/016_reduced_orders_report_indexes.sql`, original = 'database/migrations/016_proposed_t02_workload_indexes.sql', db = 'matjari_shared';
const evidence = join(root, 'docs/db102/final/evidence/final-50m'), old = '5e379d2', checks = [];
const ok = (name, detail) => { checks.push({ name, ...(detail !== undefined && { detail }) }); console.log(`ok  ${name}`); };
const like = { options: ['--innodb-buffer-pool-size=512M', '--innodb-flush-log-at-trx-commit=2', '--performance-schema-max-sql-text-length=1024'] };
const code = async p => { try { await p; return null; } catch (e) { return e.code; } };

// The lab schema under the shared name, with the shared server's indexes, checkpoint table and recorded account rights.
async function asShared(server) {
  assert.match(server.version, /^8\.0\.46/, 'Set MYSQLD to a MySQL 8.0.46 server program');
  const admin = await server.connect({ multipleStatements: true });
  const [names] = await admin.query('SHOW TABLES'); await admin.query(`CREATE DATABASE ${db} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
  await admin.query('RENAME TABLE ' + names.map(r => Object.values(r)[0]).map(t => `${labSchema}.${t} TO ${db}.${t}`).join(', ')); await admin.changeUser({ database: db });
  for (const [, index, table] of readFileSync(join(root, 'database/migrations/004_proposed_db102_query_indexes.sql'), 'utf8').matchAll(/^CREATE INDEX (\w+) ON (\w+)/gm)) await admin.query(`ALTER TABLE ${table} DROP INDEX ${index}`); // 004 is not on the shared server
  const control = /CREATE TABLE IF NOT EXISTS \$\{CONTROL\} (\([\s\S]*?\) ENGINE=InnoDB)/.exec(readFileSync(join(root, 'apps/api/scripts/shared-seed.mjs'), 'utf8'))[1];
  await admin.query(`CREATE TABLE db102_shared_seed_runs ${control}`); await admin.query("INSERT INTO db102_shared_seed_runs VALUES ('final2026','{}','[]',10000001,1,1,10000000)");
  await admin.query(`CREATE USER marah@localhost IDENTIFIED BY 'lab-only'; GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES, CREATE TEMPORARY TABLES ON ${db}.* TO marah@localhost`);
  const shared = JSON.parse(readFileSync(join(evidence, 'before/server-state.json'))).indexes.map(i => `${i.tableName}.${i.indexName}(${i.columnList})`).sort();
  assert.deepEqual(await indexes(admin), shared, 'The lab must start with exactly the indexes recorded on the shared server'); ok('Starting indexes are identical to the recorded shared server', { indexes: shared.length });
  return admin;
}
const indexes = async c => (await c.query("SELECT CONCAT(table_name,'.',index_name,'(',GROUP_CONCAT(column_name ORDER BY seq_in_index),')') AS i FROM information_schema.statistics WHERE table_schema=DATABASE() GROUP BY table_name,index_name"))[0].map(r => r.i).sort();
const base = { PATH: process.env.PATH, HOME: process.env.HOME };
const account = (server, prefix) => ({ [`${prefix}_SOCKET`]: server.socket, [`${prefix}_USER`]: 'marah', [`${prefix}_PASSWORD`]: 'lab-only', [`${prefix}_NAME`]: db });
const release = (server, ...args) => { const r = spawnSync(join(root, here, 'release.sh'), args, { env: { ...base, ...account(server, 'FINAL_DB') }, encoding: 'utf8' }); return { code: r.status, text: r.stdout + r.stderr }; };
const must = (server, ...args) => { const r = release(server, ...args); assert.equal(r.code, 0, r.text); return r.text; };
const derived = (server, command) => { const r = spawnSync(process.execPath, [join(root, 'apps/api/scripts/derived-data.mjs'), command, '--approved', 'events'], { env: { ...base, ...account(server, 'DERIVED_DB') }, encoding: 'utf8' }); assert.equal(r.status, 0, r.stdout + r.stderr); return JSON.parse(r.stdout); };
const raw = async (server, file, user = {}) => { const c = await server.connect({ database: db, multipleStatements: true, ...user }); try { await c.query(readFileSync(join(root, file), 'utf8')); return null; } catch (e) { return e.code; } finally { await c.end(); } };
// Definitions without the order of the index lines, which a rebuilt index changes, and without AUTO_INCREMENT.
const ddl = async c => { const o = {}; for (const t of (await c.query('SHOW TABLES'))[0].map(r => Object.values(r)[0])) o[t] = (await c.query(`SHOW CREATE TABLE ${t}`))[0][0]['Create Table'].replace(/ AUTO_INCREMENT=\d+/, '').split('\n').map(l => l.replace(/,$/, '')).sort().join('\n'); return o; };

async function schema() {
  const server = await freshServer('release-schema', 11); let admin; const marah = { user: 'marah', password: 'lab-only' };
  try {
    const pool = server.pool(4), world = await seed(pool); await pool.end(); admin = await asShared(server);
    await admin.query("INSERT INTO events (event_type,event_time) SELECT ELT(1+n%3,'page_view','search','purchase'), NOW(3)-INTERVAL n*7 HOUR FROM (SELECT a.d+10*b.d+100*c.d AS n FROM (SELECT 0 d UNION SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION SELECT 4 UNION SELECT 5 UNION SELECT 6 UNION SELECT 7 UNION SELECT 8 UNION SELECT 9) a, (SELECT 0 d UNION SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION SELECT 4 UNION SELECT 5 UNION SELECT 6 UNION SELECT 7 UNION SELECT 8 UNION SELECT 9) b, (SELECT 0 d UNION SELECT 1 UNION SELECT 2) c) x");
    const start = await ddl(admin), checkpoint = async () => (await admin.query('CHECKSUM TABLE db102_shared_seed_runs'))[0][0].Checksum, before = await checkpoint();
    const text = must(server, 'preflight'); assert.match(text, /No blocking finding/); assert.match(text, /NOTE: T01/); ok('preflight passes with the recorded rights of marah and names the missing T01 right');
    await admin.query('GRANT SELECT ON performance_schema.prepared_statements_instances TO marah@localhost'); assert.doesNotMatch(must(server, 'preflight'), /NOTE: T01/);
    const redundant = async () => (await admin.query('SELECT table_name AS t, redundant_index_name AS r, dominant_index_name AS d FROM sys.schema_redundant_indexes WHERE table_schema=DATABASE()'))[0].map(r => `${r.t}.${r.r} < ${r.d}`).sort(), redundantBefore = await redundant();
    for (const p of ['017', '016', '018']) must(server, 'apply', p, '--approved'); assert.match(must(server, 'status'), /reduced 016: applied\n017: applied\n018: applied\n019 \(deferred\): absent\n.*: none/);
    ok('017, reduced 016 and 018 applied through release.sh with the rights of marah'); const applied = await ddl(admin);
    const redundantAfter = await redundant(); assert.deepEqual(redundantAfter, redundantBefore); ok('No new redundant index', { alreadyRedundantBefore: redundantBefore });
    assert.deepEqual(Object.keys(applied).filter(t => !start[t]), ['event_daily_counts', 'event_rollup_state']); assert.deepEqual(Object.keys(start).filter(t => start[t] !== applied[t]), ['orders', 'users']); ok('Only orders and users changed; two tables are new');

    // Foreign keys.
    const [[o]] = await admin.query('SELECT * FROM stores LIMIT 1'), row = s => `INSERT INTO orders (checkout_reference,tenant_id,store_id,customer_id,currency,subtotal,total_amount) VALUES ('release',${o.tenant_id},${s},${world.customers[0].customerId},'USD',1,1)`;
    await admin.query(row(o.id)); assert.equal(await code(admin.query(row(999999))), 'ER_NO_REFERENCED_ROW_2'); assert.equal(await code(admin.query(`DELETE FROM stores WHERE id=${o.id}`)), 'ER_ROW_IS_REFERENCED_2');
    await admin.query('ALTER TABLE orders DROP INDEX ix_orders_store_report'); assert.equal(await code(admin.query(row(999999))), 'ER_NO_REFERENCED_ROW_2'); await admin.query('ALTER TABLE orders ADD INDEX ix_orders_store_report (tenant_id, store_id, placed_at, status, payment_status, currency, total_amount)');
    ok('fk_orders_store is enforced after the change, and also without ix_orders_store_report (uq_orders_scope_id serves it)');

    // Both variants.
    for (const p of ['016', '017', '018']) { const r = release(server, 'apply', p, '--approved'); assert.equal(r.code, 1); assert.match(r.text, /STOPPED, nothing was changed/); }
    assert.equal(await raw(server, reduced, marah), 'ER_CANT_DROP_FIELD_OR_KEY'); assert.deepEqual(await ddl(admin), applied); ok('Repeating a step is refused; the bare file fails and changes nothing');
    assert.equal(await raw(server, original, marah), 'ER_CANT_DROP_FIELD_OR_KEY'); assert.equal(release(server, 'preflight').code, 1); const left = Object.keys(applied).filter(t => t); const now = await ddl(admin); assert.deepEqual(left.filter(t => now[t] !== applied[t]), ['products']);
    await admin.query('ALTER TABLE products DROP INDEX ix_products_active_newest, DROP INDEX ix_products_active_price'); assert.deepEqual(await ddl(admin), applied); ok('Original 016 after the reduced one: adds its two products indexes, then fails; preflight reports it; dropping the two restores the release');

    // Partition proposal and daily totals.
    const fill = derived(server, 'refresh'), check = derived(server, 'verify'); assert.deepEqual(check.differences, []); assert(fill.addedDays > 50); ok('Totals filled and verified with the rights of marah', { addedDays: fill.addedDays, comparedRows: check.comparedRows });
    assert.equal(await raw(server, 'database/completion/events-partition-proposal.sql', marah), null); await admin.query('INSERT INTO events_analytics_projection SELECT id,event_time,tenant_id,store_id,customer_id,event_type FROM events');
    const [[d]] = await admin.query('SELECT COUNT(*) AS n FROM (SELECT DATE(p.event_time) d, p.event_type t, COUNT(*) c FROM events_analytics_projection p WHERE p.event_time < (SELECT sealed_through + INTERVAL 1 DAY FROM event_rollup_state) GROUP BY d,t) x LEFT JOIN event_daily_counts c ON c.event_date=x.d AND c.event_type=x.t AND c.event_count=x.c WHERE c.event_count IS NULL'); assert.equal(Number(d.n), 0);
    await admin.query('DROP TABLE events_analytics_projection'); ok('The partition proposal applies beside the release, and its rows give the same daily totals');
    await admin.query("INSERT INTO events (event_type,event_time) VALUES ('purchase', NOW(3)-INTERVAL 9 DAY)"); assert.equal(derived(server, 'refresh').recountedDays.length, 1); assert.deepEqual(derived(server, 'verify').differences, []); ok('A late event is recounted by the next refresh');

    // Rollback.
    must(server, 'rollback', '018', '--approved'); assert.equal((await admin.query('SELECT * FROM event_rollup_state'))[0].length, 0); derived(server, 'refresh'); assert.deepEqual(derived(server, 'verify').differences, []); ok('Totals switched off by marah and on again by refresh');
    assert.equal(await raw(server, `${here}/018_rollback_dba.sql`, marah), 'ER_TABLEACCESS_DENIED_ERROR'); assert.equal(await raw(server, `${here}/018_rollback_dba.sql`), null); ok('Dropping the tables of 018 is refused to marah and works for the administrator');
    for (const p of ['016', '017']) must(server, 'rollback', p, '--approved'); assert.deepEqual(await ddl(admin), start); assert.equal(await checkpoint(), before); ok('Rollback of 016 and 017 with the rights of marah gives the starting schema; the checkpoint table never changed');
    assert.equal(await raw(server, original, marah), null); const withOriginal = await ddl(admin); assert.equal(release(server, 'apply', '016', '--approved').code, 1); assert.equal(await raw(server, reduced, marah), 'ER_CANT_DROP_FIELD_OR_KEY'); assert.deepEqual(await ddl(admin), withOriginal); ok('Reduced 016 after the original: refused, and the bare file changes nothing');
    saveJson('schema.json', { mysql: server.version, checks });
  } finally { await admin?.end(); await server.stop(); rmSync(server.base, { recursive: true, force: true }); }
}

// The measurement scripts byte for byte, with stores and words of this dataset.
async function measuring(name, work) {
  copyInstance('golden', name); const server = await startServer(name, like), out = join(labDir, `${name}-out`); let admin; rmSync(out, { recursive: true, force: true }); mkdirSync(out);
  try {
    admin = await asShared(server); await admin.query('GRANT SELECT ON performance_schema.prepared_statements_instances TO marah@localhost');
    const [stores] = await admin.query("SELECT CAST(o.tenant_id AS CHAR) AS tenant, CAST(o.store_id AS CHAR) AS store, s.slug, COUNT(*) AS orders FROM orders o JOIN stores s ON s.id=o.store_id AND s.status='active' GROUP BY 1,2,3 ORDER BY orders DESC LIMIT 200");
    const env = { ...base, ...account(server, 'FINAL_DB') }, run = args => new Promise((done, fail) => spawn(process.execPath, args, { env, stdio: ['ignore', 'ignore', 'inherit'], cwd: root }).once('close', c => c ? fail(new Error(`${args[0]} ended with ${c}`)) : done()));
    await work({ server, admin, out, stores, run, json: f => JSON.parse(readFileSync(f)) });
  } finally { await admin?.end(); await server.stop(); rmSync(server.base, { recursive: true, force: true }); }
}
const applyAll = server => { for (const p of ['017', '016', '018']) must(server, 'apply', p, '--approved'); };

async function comparing({ out, stores, run, json }, original) {
  const shared = json(join(evidence, 'before/parameters.json')), parameters = join(out, 'parameters.json'), source = original && sourceAt(old); writeFileSync(parameters, JSON.stringify({ ...shared, largeStore: stores[0], smallStore: stores.at(-1), search: { common: 'Lamp', twoWords: 'Classic Lamp', few: 'Lamp 77', none: 'zzqxj' } }));
  // The groups run at the same time here, because only answers, rows and plans are compared. Real measurements run one after another.
  const measure = async (label, list = ['catalogue', 'merchant', 'orders', 'events']) => { await Promise.all(list.map(g => run(['database/experiments/t01-t05/measure-readonly.mjs', '--approved', `--group=${g}`, `--parameters=${parameters}`, `--out=${join(out, label)}`, ...(original ? [`--original=${source}`] : [])]))); return Object.fromEntries(list.map(g => [g, json(join(out, label, `${g}-1-client.json`))])); };
  const same = (a, b) => { let n = 0; for (const g of Object.keys(b)) for (const p of b[g].pages) { const q = a[g].pages.find(x => x.version === p.version && x.query === p.query); assert.equal(p.status, 200); assert.equal(p.answerSha256, q.answerSha256, `${p.version} ${p.query}`); n++; } return n; };
  const find = (m, g, query, name) => m[g].statements.find(s => s.uses.some(u => u.version === 'current' && u.query.startsWith(query) && u.part === name)), brief = s => ({ sql: s.sql.replace(/\s+/g, ' ').trim(), params: s.params, rowsRead: s.rowsRead, access: s.explain.map(e => `${e.table}: ${e.type}, ${e.key}`) });
  return { shared, measure, same, find, brief };
}
function reports() { return measuring('release-reports', async all => {
  const { server } = all, { shared, measure, same, find, brief } = await comparing(all, true);
  const before = await measure('before'); assert.deepEqual(before.events.present, { indexes: ['ix_events_time', 'ix_orders_store_time'], tables: [] });
  applyAll(server);
  const fill = derived(server, 'refresh'), verified = derived(server, 'verify'); assert.deepEqual(verified.differences, []); assert(fill.sealedThrough >= shared.to, `sealed through ${fill.sealedThrough}`);
  const after = await measure('after'); ok('Every page answers the same before and after, with the current and the original code', { pagesCompared: same(before, after) });
  assert.deepEqual(after.events.present, { indexes: ['ix_events_time', 'ix_orders_placed_report', 'ix_orders_store_report', 'ix_users_platform_role'], tables: ['event_daily_counts', 'event_rollup_state'] });
  const captured = {}; const expect = (g, q, name, access) => { const s = brief(find(after, g, q, name)), b = brief(find(before, g, q, name)); assert(s.access.some(a => a.includes(access)), `${q} / ${name}: ${s.access}`); captured[`${q} / ${name}`] = { before: { access: b.access, rowsRead: b.rowsRead }, after: s }; };
  for (const q of ['Admin events by type, 90 days', 'Admin events by day, 90 days', 'Admin events by day, 30 days']) { expect('events', q, 'events', 'event_daily_counts'); assert.match(captured[`${q} / events`].after.sql, /FROM event_daily_counts/); assert.doesNotMatch(captured[`${q} / events`].after.sql, /FROM events/); }
  for (const n of ['orders by status', 'sales by currency']) expect('orders', 'Admin overview, 90 days', n, 'ix_orders_placed_report'); for (const n of ['totals', 'by status', 'daily', 'top products']) expect('merchant', 'Merchant sales, largest store', n, 'ix_orders_store_report');
  ok('measure-readonly.mjs times the SQL on the daily totals and the plans use both new indexes, without ANALYZE TABLE');
  saveJson('reports.json', { mysql: server.version, note: 'Small local dataset (400,000 orders, 2.5 million events). Rows and plans only; it says nothing about times on the shared server.', fill, verified, checks, captured });
}); }
function states() { return measuring('release-states', async all => {
  const { server, admin } = all, { measure, same, find, brief } = await comparing(all, false), before = await measure('before', ['merchant', 'orders', 'events']);
  applyAll(server); const empty = await measure('empty', ['events']); same(before, empty); assert.doesNotMatch(find(empty, 'events', 'Admin events by type', 'events').sql, /event_daily_counts/); ok('Tables of 018 present but empty: the reports still count from events, same answers');
  derived(server, 'refresh');
  // Totals that end before the requested range: finished days from the totals, later days live.
  await admin.query("UPDATE event_rollup_state SET sealed_through='2026-12-20'"); const partly = await measure('partly', ['events']); same(before, partly); const mixed = brief(find(partly, 'events', 'Admin events by type', 'events')); assert.match(mixed.sql, /event_daily_counts.*UNION ALL.*FROM events/); ok('Outdated totals: the captured SQL adds the later days from events, same answers', mixed);
  derived(server, 'rebuild'); for (const p of ['018', '016', '017']) must(server, 'rollback', p, '--approved'); same(before, await measure('rolled-back', ['merchant', 'orders', 'events'])); ok('After the rollback the same answers again');
  saveJson('states.json', { mysql: server.version, checks });
}); }

function ranking() { return measuring('release-ranking', async ({ server, out, stores, run, json }) => {
  const tree = join(out, 'tree'), t01 = join(tree, 'docs/db102/final/evidence/final-50m/t01-before'), words = ['Lamp', 'Chair', 'Classic Lamp', 'Lamp 77', 'zzz']; mkdirSync(t01, { recursive: true }); for (const d of ['apps', 'database']) symlinkSync(join(root, d), join(tree, d));
  cpSync(join(evidence, 't01-before/rank-readonly.mjs'), join(t01, 'rank-readonly.mjs')); writeFileSync(join(t01, 'workload-parameters.json'), JSON.stringify({ ...json(join(evidence, 't01-before/workload-parameters.json')), words, stores }));
  const rank = async (label, script, ...more) => { await run([script, ...more, '--approved', '--clients=8', '--plans', `--out=${join(out, label)}`]); return json(join(out, label, 'ranking-8-clients.json')); }, uses = r => r.ranking.filter(x => /event_daily_counts/.test(x.sql));
  const before = await rank('before', join(t01, 'rank-readonly.mjs')); applyAll(server); derived(server, 'refresh'); const after = await rank('after', 'database/experiments/t01-t05/rank-readonly.mjs', `--parameters=${join(t01, 'workload-parameters.json')}`);
  for (const r of [before, after]) { assert.equal(r.isolation.callsSent, r.isolation.callsInPerformanceSchema); assert.equal(r.isolation.statementsNotSentByUs, 0); assert.deepEqual(r.refusedBeforeSending, []); assert.deepEqual(r.loggedErrors, []); }
  // This dataset has products of suspended stores; their pages answer 404 in both runs.
  assert.deepEqual(after.failures, before.failures); assert(Object.keys(before.failures).every(k => k === 'product page: 404'));
  assert(before.rejectedAtPrepare?.length); assert(!(after.rejectedAtPrepare ?? []).some(x => /event_/.test(x.sql))); /* a slow search may still look for the tables of 019 */ assert.equal(uses(before).length, 0); assert(uses(after).length >= 2); assert.equal(after.ranking.length, after.statements); assert(readFileSync(join(out, 'after/plans.txt'), 'utf8').includes('event_daily_counts'));
  assert(!after.ranking.some(x => /FROM events/.test(x.sql) && !/event_daily_counts/.test(x.sql)), 'no report may still count every event');
  ok('T01: both scripts record every call; the one for AFTER ranks the SQL on the daily totals', { callsBefore: before.isolation, callsAfter: after.isolation, dailyTotals: uses(after).map(x => ({ rank: x.rank, calls: x.calls, sql: x.sql.replace(/\s+/g, ' ').trim() })) });
  saveJson('ranking.json', { mysql: server.version, checks });
}); }

async function locks() {
  copyInstance('golden', 'release-locks'); const server = await startServer('release-locks', like); let admin, holder, other;
  try {
    admin = await asShared(server); holder = await server.connect({ database: db }); other = await server.connect({ database: db }); const start = await ddl(admin);
    const apply = (p, options = {}) => { const child = spawn(join(root, here, 'release.sh'), ['apply', p, '--approved'], { env: { ...base, ...account(server, 'FINAL_DB') }, stdio: ['ignore', 'pipe', 'pipe'], ...options }); let text = ''; for (const s of [child.stdout, child.stderr]) s.on('data', d => { text += d; }); return { child, done: new Promise(r => child.once('close', c => r({ code: c, text }))) }; };
    const until = async (state, ms = 30000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) { const [r] = await admin.query("SELECT id, state FROM information_schema.processlist WHERE info LIKE 'ALTER TABLE%'"); if (r.some(x => state.test(x.state))) return r[0].id; } throw new Error(`No ALTER in state ${state}`); };
    const none = async () => { for (const end = Date.now() + 120000; Date.now() < end; await sleep(100)) if (!(await admin.query("SELECT id FROM information_schema.processlist WHERE info LIKE 'ALTER TABLE%'"))[0].length) return; throw new Error('ALTER still running'); };
    const read = async c => { const t = performance.now(); await c.query('SELECT id FROM orders LIMIT 1'); return round(performance.now() - t, 0); };

    await holder.beginTransaction(); await read(holder); let a = apply('016'); await until(/metadata lock/); const waited = await read(other); let r = await a.done; await holder.rollback();
    assert.equal(r.code, 1); assert.match(r.text, /ERROR 1205/); assert.deepEqual(await ddl(admin), start); assert(waited > 3000); ok('A transaction that already read orders: the ALTER gives up after 10 s and changes nothing, but new readers wait behind it', { newReaderWaitedMs: waited });
    a = apply('016'); await until(/^altering table$/); await holder.beginTransaction(); await read(holder); r = await a.done; await holder.rollback(); assert.equal(r.code, 1); assert.match(r.text, /ERROR 1205/); assert.deepEqual(await ddl(admin), start); ok('A transaction opened during the build and left open: the finished build is thrown away after 10 s, nothing changed');
    let stop = false, writes = 0, longest = 0; const writer = (async () => { while (!stop) { const t = performance.now(); await other.query('UPDATE orders SET updated_at=NOW(3), total_amount=total_amount WHERE id=?', [1 + writes++ % 400000]); longest = Math.max(longest, performance.now() - t); await sleep(1); } })();
    a = apply('016'); await until(/^altering table$/); a.child.kill('SIGKILL'); execFileSync('pkill', ['-KILL', '-f', `mysql --no-defaults .*${server.socket}`]); await none(); const lost = /applied/.test(must(server, 'status').split('\n')[0]) ? 'the server finished the build' : 'the build was undone'; ok('Client killed during the build', lost);
    if (lost.includes('finished')) must(server, 'rollback', '016', '--approved');
    writes = 0; longest = 0; r = await apply('016').done; stop = true; await writer; assert.equal(r.code, 0, r.text); assert(writes > 50); const [check] = await admin.query('CHECK TABLE orders'); assert.equal(check.at(-1).Msg_text, 'OK'); ok('Writes continue during the build; CHECK TABLE is OK', { writes, longestWriteMs: round(longest, 0) });
    must(server, 'rollback', '016', '--approved'); const [[size]] = await admin.query('SELECT @@innodb_online_alter_log_max_size AS s'); await admin.query('SET GLOBAL innodb_online_alter_log_max_size=65536'); a = apply('016'); await until(/^altering table$/); await other.query('UPDATE orders SET total_amount=total_amount+1 WHERE id<=20000'); r = await a.done; await admin.query('SET GLOBAL innodb_online_alter_log_max_size=?', [Number(size.s)]); assert.match(r.text, /ERROR 1799/); assert.deepEqual(await ddl(admin), start); ok('Too many writes for the online log (64 KiB here, 128 MiB on the server): error 1799, nothing changed');

    const sql = "SELECT id, status FROM users WHERE platform_role='platform_admin' ORDER BY id FOR UPDATE"; assert(readFileSync(join(root, 'apps/api/src/admin.js'), 'utf8').includes(sql));
    const locked = async () => { await holder.beginTransaction(); const [rows] = await holder.query(sql); const [[n]] = await admin.query("SELECT COUNT(DISTINCT lock_data) AS n FROM performance_schema.data_locks WHERE object_schema=DATABASE() AND object_name='users' AND lock_type='RECORD' AND index_name='PRIMARY'"); await other.query('SET SESSION innodb_lock_wait_timeout=1'); const customer = await code(other.query('SELECT status FROM users WHERE id=5 FOR UPDATE')); await holder.rollback(); return { admins: rows, lockedUserRows: Number(n.n), customer: customer ?? 'not blocked' }; };
    const without = await locked(); assert.equal((await apply('017').done).code, 0); const with017 = await locked(); assert.deepEqual(with017.admins, without.admins); assert.equal(with017.lockedUserRows, with017.admins.length); assert.equal(with017.customer, 'not blocked'); assert.equal(without.customer, 'ER_LOCK_WAIT_TIMEOUT'); ok('017: the administrators\' FOR UPDATE locks only their rows, without ANALYZE TABLE', { without: { ...without, admins: without.admins.length }, with: { ...with017, admins: with017.admins.length } });
    saveJson('locks.json', { mysql: server.version, checks });
  } finally { for (const c of [admin, holder, other]) await c?.end(); await server.stop(); rmSync(server.base, { recursive: true, force: true }); }
}

async function scale() {
  copyInstance('golden', 'release-scale'); const server = await startServer('release-scale', { options: ['--innodb-flush-log-at-trx-commit=2', '--innodb-doublewrite=OFF', '--skip-log-bin'] }); let admin;
  try {
    admin = await asShared(server); const [[t]] = await admin.query('SHOW CREATE TABLE orders'), columns = '(checkout_reference,tenant_id,store_id,customer_id,status,payment_status,currency,subtotal,total_amount,shipping_name,shipping_address,placed_at,updated_at)';
    // 25 copies of the 400,000 orders, interleaved in time, then the recorded secondary indexes. No foreign keys: they take no space.
    const keys = t['Create Table'].split('\n').filter(l => /^\s+(UNIQUE )?KEY/.test(l)).map(l => l.trim().replace(/,$/, '')); await admin.query(t['Create Table'].split('\n').filter(l => !/^\s+(UNIQUE )?KEY|CONSTRAINT/.test(l)).join('\n').replace('`orders`', '`orders_big`').replace(/,\n\)/, '\n)'));
    const load = performance.now(), conns = await Promise.all(Array.from({ length: 4 }, () => server.connect({ database: db }))); let next = 0; await Promise.all(conns.map(async c => { for (let i; (i = next++) < 25;) await c.query(`INSERT INTO orders_big ${columns} SELECT checkout_reference,tenant_id,store_id,customer_id,status,payment_status,currency,subtotal,total_amount,shipping_name,shipping_address,placed_at + INTERVAL ? SECOND,updated_at FROM orders`, [i * 3]); await c.end(); }));
    await admin.query(`ALTER TABLE orders_big ${keys.map(k => `ADD ${k}`).join(', ')}`); const [[n]] = await admin.query('SELECT COUNT(*) AS n FROM orders_big'); console.log(`${n.n} orders ready after ${round((performance.now() - load) / 1000, 0)} s`);
    const pid = Number(readdirSync('/proc').filter(p => /^\d+$/.test(p)).find(p => { try { const c = readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0'); return /(^|\/)mysqld$/.test(c[0]) && c.includes(`--socket=${server.socket}`); } catch { return false; } })); assert(pid, 'mysqld process');
    // Sort files are deleted when they are created, so only the open file handles show their size.
    const temporary = () => readdirSync(`/proc/${pid}/fd`).reduce((sum, f) => { try { const s = statSync(`/proc/${pid}/fd/${f}`); return s.isFile() && s.nlink === 0 ? sum + s.blocks * 512 : sum; } catch { return sum; } }, 0);
    const bytes = async () => { await admin.query('ANALYZE TABLE orders_big'); return Object.fromEntries((await admin.query("SELECT index_name AS i, stat_value*@@innodb_page_size AS b FROM mysql.innodb_index_stats WHERE database_name=DATABASE() AND table_name='orders_big' AND stat_name='size'"))[0].map(r => [r.i, Number(r.b)])); }, file = () => statSync(join(server.base, 'data', db, 'orders_big.ibd')).blocks * 512;
    const build = async sqlFile => { const idle = temporary(), sizeBefore = file(); let peak = 0, grown = 0, busy = true; const watch = (async () => { while (busy) { peak = Math.max(peak, temporary() - idle); grown = Math.max(grown, file() - sizeBefore); await sleep(50); } })(); const c = await server.connect({ database: db, multipleStatements: true }), began = performance.now(); await c.query(readFileSync(join(root, sqlFile), 'utf8').replace('ALTER TABLE orders', 'ALTER TABLE orders_big')); const seconds = round((performance.now() - began) / 1000, 0); busy = false; await watch; await c.end(); return { localSeconds: seconds, peakTemporaryGB: round(peak / 1e9, 2), tablespaceGrowthGB: round(grown / 1e9, 2) }; };
    const sizesBefore = await bytes(), applied = await build(reduced), sizesAfter = await bytes(), undone = await build(`${here}/016_reduced_rollback.sql`), gb = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round(v / 1e9, 2)]));
    saveJson('scale.json', { mysql: server.version, note: 'Local laptop. localSeconds is not an estimate for the shared server.', orders: Number(n.n), innodbDdlBufferSize: 1048576, sizesBeforeGB: gb(sizesBefore), sizesAfterGB: gb(sizesAfter), apply: applied, rollback: undone }); console.log(JSON.stringify({ applied, undone, sizesBefore: gb(sizesBefore), sizesAfter: gb(sizesAfter) }, null, 1));
  } finally { await admin?.end(); await server.stop(); rmSync(server.base, { recursive: true, force: true }); }
}
await parts[part]();
