// Read-only T01/T02 measurement of the application's SQL on the final dataset. Unlike measure-final.mjs it never sends a
// write, not even as a probe: this file refuses everything except SELECT, SHOW and EXPLAIN before it reaches the network,
// and every session is also SET SESSION TRANSACTION READ ONLY (checked by reading @@session.transaction_read_only).
//
//   FINAL_DB_HOST=... (see docs/db102/final/FINAL-DATASET.md) node database/experiments/t01-t05/measure-readonly.mjs \
//     --approved --group=catalogue|merchant|events|orders --parameters=<parameters.json> --out=<new directory> [--original=<API source of the old commit>] [--clients=4|8]
//
// - Statements are captured from the real API code, called in this process with event logging off. Then each one is timed alone.
// - ../final-performance/statements.mjs knows which statements belong to each page, for the old and the current code, with and
//   without the optional tables. A missing or unknown statement, a failed request or an impossible answer stops the run. Until
//   December 2026 unknown statements were skipped: after the overview got new SQL, only its customer count was measured.
// - Results are never overwritten: the run stops at the start if they exist.
// - --original adds the SQL of the code before the T02 changes. Identical statements are measured once.
// - Times come from this computer's monotonic clock and include one network round trip, which is recorded.
// - max_execution_time bounds every statement, EXPLAIN ANALYZE included. A stopped EXPLAIN ANALYZE returns a partial tree
//   without an error; it is marked. An observer stops the run when the server answers slowly or becomes busy.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dbTarget } from '../../../apps/api/src/db-target.js';
import { valid } from '../final-performance/answers.mjs';
import { complete } from '../final-performance/statements.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..'), require = createRequire(join(root, 'apps/api/package.json'));
const mysql = require('mysql2/promise'), jwt = require('jsonwebtoken');
const args = process.argv.slice(2), opt = Object.fromEntries(args.map(a => /^--([a-z]+)(?:=(.+))?$/.exec(a).slice(1).map(v => v ?? true)));
assert(opt.approved, 'The database owner must approve this run. Add --approved afterwards.');
assert(opt.group && opt.parameters && opt.out, 'Give --group, --parameters and --out');
const P = JSON.parse(readFileSync(opt.parameters)), clients = Number(opt.clients ?? 1); assert([1, 4, 8].includes(clients), 'Use 1, 4 or 8 clients');
const resultName = `${opt.group}-${clients}-client${clients > 1 ? 's' : ''}`, files = [`${resultName}.json`, ...(clients > 1 ? [] : [`plans-${opt.group}.txt`])].map(f => join(opt.out, f));
for (const f of files) assert(!existsSync(f), `${f} exists. Results are never overwritten; choose another --out`);
const env = process.env, config = { ...dbTarget(env, 'FINAL_DB'), user: env.FINAL_DB_USER, password: env.FINAL_DB_PASSWORD, database: env.FINAL_DB_NAME, supportBigNumbers: true, bigNumberStrings: true, dateStrings: true, connectTimeout: 10000 };
const round = (n, d = 1) => Number(Number(n).toFixed(d)), sleep = ms => new Promise(r => setTimeout(r, ms));
const LIMIT = clients > 1 ? 60000 : 90000;

const settings = [/^SET SESSION TRANSACTION READ ONLY$/, /^SET SESSION max_execution_time=\d+$/, /^START TRANSACTION READ ONLY$/, /^ROLLBACK$/, /^KILL QUERY \d+$/];
function check(sql) {
  const s = sql.trim().replace(/\s+/g, ' ');
  if (settings.some(x => x.test(s))) return;
  assert(/^(SELECT|WITH|SHOW|EXPLAIN( ANALYZE| FORMAT=JSON)? (SELECT|WITH))\b/i.test(s) && !s.includes(';'), `Refused before sending: ${s.slice(0, 60)}`);
  assert(!/\bFOR (UPDATE|SHARE)\b|\bLOCK IN SHARE\b|\bINTO (OUTFILE|DUMPFILE|@)|\b(GET_LOCK|RELEASE_LOCK|SLEEP|BENCHMARK|INSERT|UPDATE|DELETE|REPLACE INTO)\b/i.test(s), `Refused before sending: ${s.slice(0, 60)}`);
}
async function open() {
  const c = await mysql.createConnection(config), safe = {
    id: c.threadId, query: async (s, p) => { check(s); return c.query(s, p); }, execute: async (s, p) => { check(s); return c.execute(s, p); }, end: () => c.end(), destroy: () => c.destroy() };
  await safe.query('SET SESSION TRANSACTION READ ONLY'); await safe.query(`SET SESSION max_execution_time=${LIMIT}`);
  const [[r]] = await safe.query('SELECT @@session.transaction_read_only AS ro, DATABASE() AS d'); assert.equal(Number(r.ro), 1); assert.equal(r.d, 'matjari_shared');
  return safe;
}
const stats = v => { const s = [...v].sort((a, b) => a - b), at = q => s[Math.max(0, Math.ceil(q * s.length) - 1)], mid = s.length / 2;
  return { n: s.length, min: round(s[0]), median: round(s.length % 2 ? s[Math.floor(mid)] : (s[mid - 1] + s[mid]) / 2), p95: s.length >= 20 ? round(at(.95)) : null, max: round(s.at(-1)) }; };

const conn = await open(), observer = await open(), workers = []; let stopReason = null, worstPing = 0, mostRunning = 0;
const one = async (s, p) => (await conn.query(s, p))[0][0];
const status = async c => Object.fromEntries((await c.query("SHOW GLOBAL STATUS WHERE Variable_name IN ('Threads_running','Innodb_buffer_pool_reads','Innodb_data_read','Innodb_rows_inserted','Innodb_rows_updated','Innodb_rows_deleted','Questions')"))[0].map(r => [r.Variable_name, Number(r.Value)]));
const handler = async c => (await c.query("SHOW SESSION STATUS LIKE 'Handler_read%'"))[0].reduce((n, r) => n + Number(r.Value), 0);
// Stops only this script's own statements.
let slow = 0, polling = true;
const watchdog = (async () => { while (polling) { const t = performance.now(); const s = await status(observer).catch(() => null); const ms = performance.now() - t;
  worstPing = Math.max(worstPing, ms); mostRunning = Math.max(mostRunning, s?.Threads_running ?? 0); slow = !s || ms > 3000 ? slow + 1 : 0;
  if (!stopReason && (slow >= 3 || s?.Threads_running > clients + 12)) { stopReason = slow >= 3 ? 'the server answered a status query in more than 3 s, three times' : `${s.Threads_running} threads were running`; for (const c of [conn, ...workers]) await observer.query(`KILL QUERY ${c.id}`).catch(() => {}); }
  await sleep(2000); } })();
const go = () => { if (stopReason) throw new Error(`Stopped to protect the server: ${stopReason}`); };

const range = `from=${P.from}&to=${P.to}`, range30 = `from=${P.from30}&to=${P.to}`, shop = s => `/api/tenants/${s.tenant}/stores/${s.store}`, q = s => `/api/products?q=${encodeURIComponent(s)}&limit=20`;
const groups = {
  catalogue: [['Marketplace newest products', '/api/products?limit=20', null, 'catalogue', 1000], ['Search, common word', q(P.search.common), null, 'search', 2000], ['Search, two words', q(P.search.twoWords), null, 'search', 2000],
    ['Search, few matches', q(P.search.few), null, 'search', 2000], ['Search, no match', q(P.search.none), null, 'search', 2000],
    ['Price filter', `/api/products?currency=${P.price.currency}&minPrice=${P.price.min}&maxPrice=${P.price.max}&sort=price-asc&limit=20`, null, 'catalogue', 2000]],
  merchant: [['Merchant sales, largest store, 90 days', `${shop(P.largeStore)}/analytics/sales?${range}`, 'large', 'sales', 2000], ['Merchant sales, smallest store, 90 days', `${shop(P.smallStore)}/analytics/sales?${range}`, 'small', 'sales', 2000],
    ...['confirmed', 'cancelled'].flatMap(s => [['largest', 'large'], ['smallest', 'small']].map(([n, k]) => [`Merchant orders, ${s}, ${n} store`, `${shop(P[`${k}Store`])}/orders?status=${s}&limit=20`, k, 'orders', 2000]))],
  events: [['Admin events by day, 90 days', `/api/admin/analytics/trends?${range}`, 'admin', 'events by day', 2000], ['Admin events by type, 90 days', `/api/admin/analytics/events?${range}`, 'admin', 'events by type', 2000],
    ['Admin events by day, 30 days', `/api/admin/analytics/trends?${range30}`, 'admin', 'events by day', 2000]],
  orders: [['Admin overview, 90 days', `/api/admin/analytics/overview?${range}`, 'admin', 'overview', 2000]],
};
assert(groups[opt.group], 'Unknown group');
const servers = [], out = { group: opt.group, clients, limitMs: LIMIT, startedAt: new Date().toISOString(), statements: [] }, plans = [];
try {
  const member = async s => (await one("SELECT m.user_id AS id FROM tenant_memberships m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.tenant_id=? AND m.role='owner' LIMIT 1", [s.tenant])).id;
  const users = { large: await member(P.largeStore), small: await member(P.smallStore), admin: (await one("SELECT id FROM users WHERE platform_role='platform_admin' AND status='active' LIMIT 1")).id };
  const ping = []; for (let i = 0; i < 40; i++) { const t = performance.now(); await conn.execute('SELECT 1'); ping.push(performance.now() - t); } out.roundTripMs = stats(ping);
  out.present = { indexes: (await conn.query("SELECT DISTINCT index_name AS n FROM information_schema.statistics WHERE table_schema=DATABASE() AND index_name IN ('ix_products_active_newest','ix_products_active_price','ix_products_updated','ix_orders_store_status','ix_orders_placed_report','ix_orders_store_report','ix_orders_store_time','ix_events_time','ix_events_time_type','ix_users_platform_role') ORDER BY 1"))[0].map(r => r.n),
    tables: (await conn.query("SELECT table_name AS n FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('event_daily_counts','event_rollup_state','search_words','search_word_products','search_word_state') ORDER BY 1"))[0].map(r => r.n) };
  const statusBefore = await status(observer);

  // 1. Capture: every page once, through the API code. The statement runs for real, so later steps start with warm data.
  const versions = [['current', join(root, 'apps/api/src')], ...(opt.original ? [['original', resolve(opt.original)]] : [])], found = new Map();
  for (const [version, source] of versions) {
    let seen = []; const run = async (s, p) => { go(); const t = performance.now(), e = { sql: s, params: p ?? [] }; seen.push(e); try { const r = await conn.execute(s, p); e.rows = r[0].length; return r; } catch (x) { e.error = x.code; throw x; } finally { e.ms = round(performance.now() - t); } };
    const db = { execute: run, query: (s, p) => conn.query(s, p), getConnection: async () => ({ execute: run, query: (s, p) => conn.query(s, p), beginTransaction: () => conn.query('START TRANSACTION READ ONLY'), commit: () => conn.query('ROLLBACK'), rollback: () => conn.query('ROLLBACK'), release() {} }) };
    const { createApp } = await import(pathToFileURL(join(source, 'app.js'))), secret = 'local-process-only-'.repeat(3);
    const server = createApp({ db, jwtSecret: secret, publicEventsEnabled: false, logError: () => {} }).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); servers.push(server);
    for (const [name, path, user, report, target] of groups[opt.group]) {
      seen = []; const t = performance.now(), r = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { headers: user ? { authorization: `Bearer ${jwt.sign({}, secret, { subject: String(users[user]), expiresIn: '1h' })}` } : {} }); const body = await r.text();
      const pageMs = round(performance.now() - t); go(); valid(report, r.status, body); const checked = complete(report, seen.map(e => ({ ...e, entry: e }))), count = {};
      for (const { entry: e, name: statement } of checked.business) { count[statement] = (count[statement] ?? 0) + 1; const part = statement + (count[statement] > 1 ? ', second attempt' : '');
        const key = JSON.stringify([e.sql, e.params]), old = found.get(key), use = { version, query: name, part, firstMs: e.ms, firstError: e.error ?? null };
        if (old) old.uses.push(use); else found.set(key, { uses: [use], targetMs: target, sql: e.sql, params: e.params }); }
      (out.pages ??= []).push({ version, query: name, status: r.status, targetMs: target, firstCallMs: pageMs, statements: seen.length, plan: checked.plan, sources: checked.sources, fallback: checked.fallback, readiness: checked.other.filter(o => o.kind === 'readiness').map(o => ({ name: o.name, error: o.error ?? null })), answerSha256: createHash('sha256').update(body).digest('hex') });
      console.log(`${version} | ${name}: HTTP ${r.status}, first call ${pageMs} ms, ${checked.business.length} statements to measure (${checked.plan}${checked.fallback ? ', fallback to the original tables' : ''})`);
    }
  }
  // 2. Each statement alone, warm: one execution was made above.
  if (clients > 1) while (workers.length < clients) workers.push(await open());
  for (const s of found.values()) {
    go(); const time = async c => { const t = performance.now(); try { const [r] = await c.execute(s.sql, s.params); return { ms: performance.now() - t, rows: r.length }; } catch (e) { if (e.code !== 'ER_QUERY_TIMEOUT') throw e; return { ms: performance.now() - t, timeout: true }; } };
    const h0 = await handler(conn), h1 = await handler(conn), io0 = await status(observer), first = await time(conn), io1 = await status(observer);
    s.rowsRead = await handler(conn) - h1 - (h1 - h0); s.rowsReturned = first.rows ?? null; s.diskReadMiB = round((io1.Innodb_data_read - io0.Innodb_data_read) / 1048576);
    const runs = [first], began = performance.now(), budget = clients > 1 ? 0 : 8000;
    const least = clients > 1 ? 1 : first.ms > 20000 ? 3 : 5; while (runs.length < least || (runs.length < 30 && performance.now() - began < budget)) { go(); runs.push(await time(conn)); }
    s.single = { ...stats(runs.map(r => r.ms)), timeouts: runs.filter(r => r.timeout).length };
    if (clients > 1) {
      if (s.single.median > 10000) s.concurrent = { skipped: 'one client already needs more than 10 s' };
      else { const many = [], end = performance.now() + 6000; await Promise.all(workers.map(async c => { do { go(); many.push(await time(c)); } while (performance.now() < end); })); s.concurrent = { ...stats(many.map(r => r.ms)), timeouts: many.filter(r => r.timeout).length }; }
    } else {
      const [explain] = await conn.query(`EXPLAIN ${s.sql}`, s.params); s.explain = explain.map(r => ({ table: r.table, type: r.type, key: r.key, rows: Number(r.rows), filtered: r.filtered, extra: r.Extra }));
      const plain = s.sql.replace(/MAX_EXECUTION_TIME\(\d+\)/, ''), t = performance.now(), [tree] = await conn.query(`EXPLAIN ANALYZE ${plain}`, s.params), ms = performance.now() - t;
      s.analyzeMs = round(ms); s.analyzeComplete = ms < LIMIT * 0.98; s.appTimeCapRemovedForAnalyze = plain !== s.sql;
      plans.push(`${s.uses.map(u => `${u.version}: ${u.query} / ${u.part}`).join('\n')}\nparameters ${JSON.stringify(s.params)}\n${s.sql.trim()}\n\nEXPLAIN\n${s.explain.map(r => JSON.stringify(r)).join('\n')}\n\nEXPLAIN ANALYZE${s.analyzeComplete ? '' : ' (STOPPED BY THE TIME LIMIT: PARTIAL)'}${s.appTimeCapRemovedForAnalyze ? ' (without the time cap that the application sets)' : ''}\n${Object.values(tree[0])[0]}`);
    }
    out.statements.push(s); const w = s.concurrent ?? s.single; console.log(`${s.uses.map(u => u.version).join('+')} | ${s.uses[0].query} / ${s.uses[0].part}: ${w.skipped ?? `median ${w.median} ms, p95 ${w.p95 ?? '-'}, max ${w.max}, n ${w.n}, timeouts ${w.timeouts}`}, rows read ${s.rowsRead}, disk ${s.diskReadMiB} MiB`);
  }
  assert.equal(out.statements.length, found.size, 'Not every statement was measured');
  const statusAfter = await status(observer); out.serverDuringRun = Object.fromEntries(Object.keys(statusAfter).filter(k => k !== 'Threads_running').map(k => [k, statusAfter[k] - statusBefore[k]]));
} catch (e) { out.failed = e.message; out.incomplete = true; console.error('FAILED', e.message); process.exitCode = 1; } finally {
  polling = false; await watchdog; Object.assign(out, { finishedAt: new Date().toISOString(), worstStatusQueryMs: round(worstPing), mostThreadsRunning: mostRunning, stopReason });
  for (const s of servers) { s.closeAllConnections(); s.close(); } for (const c of [...workers, conn, observer]) await c.end().catch(() => c.destroy());
  mkdirSync(opt.out, { recursive: true });
  writeFileSync(files[0], JSON.stringify(out, null, 1) + '\n', { flag: 'wx' }); if (plans.length) writeFileSync(files[1], plans.join(`\n\n${'='.repeat(100)}\n`) + '\n', { flag: 'wx' }); console.log(`Saved ${files[0]}${out.failed ? ' (INCOMPLETE)' : ''}`);
}
