// T01 on the shared dataset, for the run AFTER the migrations. Same workload, seed, ranking and safety rules as
// docs/db102/final/evidence/final-50m/t01-before/rank-readonly.mjs, which stays unchanged as evidence. Two differences:
// - it saves every statement, not only the first 30: with migration 018 the event reports are too cheap for the first 30;
// - --plans also saves the plans of the statements that read event_daily_counts.
//   FINAL_DB_HOST=... node database/experiments/t01-t05/rank-readonly.mjs --approved --clients=1|4|8 --parameters=<workload-parameters.json> --out=<directory> [--sessions=600] [--plans]
// - The mix and weights are those of database/experiments/t01-t05/workload.mjs without "add to cart" and "checkout".
// - The real API code runs in this process with event logging off. Everything except SELECT, SHOW and EXPLAIN is refused
//   before it is sent, and every session is also READ ONLY in MySQL. No request reaches a running API or Redis.
// - Isolation: each connection reads only its own rows of prepared_statements_instances (OWNER_THREAD_ID =
//   PS_CURRENT_THREAD_ID()). New connections start at zero, so no counter is reset and no other session's SQL is read.
// - The server's clock is unreliable, so every call is also timed on this computer.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '../../..');
const { dbTarget } = await import(join(root, 'apps/api/src/db-target.js')), { mix, random } = await import(join(root, 'database/experiments/t01-t05/workload.mjs')), { createApp } = await import(join(root, 'apps/api/src/app.js'));
const require = createRequire(join(root, 'apps/api/package.json')), mysql = require('mysql2/promise'), jwt = require('jsonwebtoken');
const opt = Object.fromEntries(process.argv.slice(2).map(a => /^--([a-z]+)(?:=(.+))?$/.exec(a).slice(1).map(v => v ?? true))), clients = Number(opt.clients);
assert(opt.approved && opt.out && opt.parameters && [1, 4, 8].includes(clients), 'Give --approved, --clients=1|4|8, --parameters and --out');
const W = JSON.parse(readFileSync(opt.parameters)), sessionCount = Number(opt.sessions ?? W.sessions), LIMIT = 90000;
const env = process.env, config = { ...dbTarget(env, 'FINAL_DB'), user: env.FINAL_DB_USER, password: env.FINAL_DB_PASSWORD, database: env.FINAL_DB_NAME, supportBigNumbers: true, bigNumberStrings: true, connectTimeout: 10000 };
const round = (n, d = 1) => Number(Number(n).toFixed(d)), sleep = ms => new Promise(r => setTimeout(r, ms));
const stats = v => { const s = [...v].sort((a, b) => a - b); return { n: s.length, median: round(s[Math.ceil(s.length / 2) - 1]), p95: s.length >= 20 ? round(s[Math.ceil(.95 * s.length) - 1]) : null, max: round(s.at(-1)) }; };

const settings = [/^SET SESSION TRANSACTION READ ONLY$/, /^SET SESSION max_execution_time=\d+$/, /^START TRANSACTION READ ONLY$/, /^ROLLBACK$/, /^KILL QUERY \d+$/], refused = [];
export function check(sql) {
  const s = sql.trim().replace(/\s+/g, ' '); if (settings.some(x => x.test(s))) return;
  const bad = /\bFOR (UPDATE|SHARE)\b|\bLOCK IN SHARE\b|\bINTO (OUTFILE|DUMPFILE|@)|\b(GET_LOCK|RELEASE_LOCK|SLEEP|BENCHMARK|INSERT|UPDATE|DELETE|TRUNCATE|REPLACE INTO)\b/i;
  if (!/^(SELECT|WITH|SHOW|EXPLAIN( ANALYZE)? (SELECT|WITH))\b/i.test(s) || s.includes(';') || bad.test(s)) { refused.push(s.slice(0, 80)); throw new Error(`Refused before sending: ${s.slice(0, 80)}`); }
}
async function open() {
  const c = await mysql.createConnection(config), safe = { id: c.threadId, query: async (s, p) => { check(s); return c.query(s, p); }, execute: async (s, p) => { check(s); return c.execute(s, p); }, end: () => c.end().catch(() => c.destroy()) };
  await safe.query('SET SESSION TRANSACTION READ ONLY'); await safe.query(`SET SESSION max_execution_time=${LIMIT}`);
  const [[r]] = await safe.query('SELECT @@session.transaction_read_only AS ro, DATABASE() AS d'); assert.equal(Number(r.ro), 1); assert.equal(r.d, 'matjari_shared'); return safe;
}
const names = ['Threads_running', 'Innodb_data_read', 'Com_insert', 'Com_update', 'Com_delete', 'Com_commit', 'Com_alter_table', 'Performance_schema_prepared_statements_lost'];
const status = async c => Object.fromEntries((await c.query(`SHOW GLOBAL STATUS WHERE Variable_name IN (${names.map(n => `'${n}'`)})`))[0].map(r => [r.Variable_name, Number(r.Value)]));
const handler = async c => (await c.query("SHOW SESSION STATUS LIKE 'Handler_read%'"))[0].reduce((n, r) => n + Number(r.Value), 0);

const observer = await open(); let workers = [], warm = [], stop = null, worst = 0, busiest = 0, slow = 0, polling = true, server;
// Stops only this script's own statements.
const watchdog = (async () => { while (polling) { const t = performance.now(), s = await status(observer).catch(() => null), ms = performance.now() - t; worst = Math.max(worst, ms); busiest = Math.max(busiest, s?.Threads_running ?? 0); slow = !s || ms > 3000 ? slow + 1 : 0;
  if (!stop && (slow >= 3 || s?.Threads_running > clients + 12)) { stop = slow >= 3 ? 'slow status queries' : `${s.Threads_running} threads running`; for (const c of [...workers, ...warm]) await observer.query(`KILL QUERY ${c.id}`).catch(() => {}); } await sleep(2000); } })();
const go = () => { if (stop) throw new Error(`Stopped to protect the server: ${stop}`); };

// The sessions: same actions, weights and seed as the local T01 run, on stores and words of this dataset.
const readMix = mix.filter(([n]) => !['add to cart', 'checkout'].includes(n));
function plan(count, seed, users, mixUsed = readMix) {
  const r = random(seed), total = mixUsed.reduce((n, m) => n + m[2], 0), pick = l => l[Math.floor(r() * l.length)], day = b => new Date(Date.parse(`${W.anchorDay}T00:00:00Z`) - b * 86400000).toISOString().slice(0, 10);
  const list = mixUsed.flatMap(([n, , w]) => Array.from({ length: Math.round(count * w / total) }, () => n)); for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
  let k = 0; return list.map(name => {
    const s = W.stores[Math.floor(W.stores.length * r() ** 4)], owner = users.owners.get(s.tenant), user = users.customers[(k += 7) % users.customers.length], range = pick([7, 30, 90]), product = pick(users.products), word = pick(W.words), state = pick(['pending', 'confirmed', 'processing', 'shipped', 'cancelled']), page = 1 + Math.floor(r() * 5), price = 10 + Math.floor(r() * 200);
    const m = `/api/tenants/${s.tenant}/stores/${s.store}`, dates = `from=${day(range - 1)}&to=${day(0)}`, get = (p, u) => call => call(p, u), a = users.admin;
    return { name, range, steps: {
      'home: newest products': [get('/api/products?limit=20')], 'store page': [get(`/api/stores/${s.slug}`), get(`/api/stores/${s.slug}/products?limit=20`)], 'product page': [get(`/api/products/${product}`)],
      'search products': [get(`/api/products?q=${encodeURIComponent(word)}&limit=20`)], 'filter by price': [get(`/api/products?currency=USD&minPrice=${price}&maxPrice=${price + 50}&sort=price-asc&limit=20`)],
      'store directory': [get(`/api/store-directory?page=${page}`)], 'store product categories': [get(`/api/stores/${s.slug}/product-categories`)], 'view cart': [get('/api/cart', user)], 'order history': [get('/api/customer/orders?limit=20', user)],
      'order details': [async call => { const l = await call('/api/customer/orders?limit=1', user), o = l.body?.orders?.[0]; return o ? call(`/api/customer/orders/${o.id}`, user) : l; }],
      'merchant orders': [get(`${m}/orders?limit=20`, owner)], 'merchant orders by status': [get(`${m}/orders?limit=20&status=${state}`, owner)], 'merchant sales dashboard': [get(`${m}/analytics/sales?${dates}`, owner)], 'merchant products': [get(`${m}/products?limit=20`, owner)],
      'merchant low stock': [get(`${m}/inventory?limit=20&stockStatus=LOW`, owner)], 'merchant stock history': [async call => { const l = await call(`${m}/inventory?limit=1`, owner), p = l.body?.items?.[0]?.product?.id; return p ? call(`${m}/products/${p}/inventory/movements`, owner) : l; }],
      'admin overview': [get('/api/admin/overview', a)], 'admin analytics page': ['overview', 'events', 'trends'].map(p => get(`/api/admin/analytics/${p}?${dates}`, a)), 'admin users search': [get('/api/admin/users?search=user%204321&page=1', a)], 'admin audit log': [get(`/api/admin/audit-logs?page=${page}`, a)], 'admin stores': [get(`/api/admin/stores?page=${page}`, a)],
    }[name] }; });
}
const out = { clients, sessions: sessionCount, startedAt: new Date().toISOString(), mix: readMix }, plans = []; let set = [], seen = new Map(), other = new Map(), errors = new Map();
try {
  const q = async (s, p) => (await observer.query(s, p))[0], before = await status(observer);
  const users = { owners: new Map((await q("SELECT CAST(m.tenant_id AS CHAR) AS t, CAST(MIN(m.user_id) AS CHAR) AS u FROM tenant_memberships m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.role='owner' GROUP BY m.tenant_id")).map(r => [r.t, r.u])),
    customers: (await q("SELECT CAST(c.user_id AS CHAR) AS u FROM customers c JOIN users u ON u.id=c.user_id AND u.status='active' AND u.platform_role='customer' ORDER BY c.id")).map(r => r.u),
    products: (await q('SELECT CAST(id AS CHAR) AS p FROM products WHERE active=1 ORDER BY products.id')).map(r => r.p), admin: String((await q("SELECT MIN(id) AS id FROM users WHERE platform_role='platform_admin' AND status='active'"))[0].id) };
  // A small pool; waiting for a connection is not counted as statement time.
  const free = [], waiting = [], take = async () => free.pop() ?? new Promise(r => waiting.push(r)), give = c => waiting.length ? waiting.shift()(c) : free.push(c);
  const run = async (c, s, p) => { go(); const t = performance.now(); try { return await c.execute(s, p); } catch (e) { errors.set(`${e.code ?? e.message.slice(0, 60)}`, (errors.get(`${e.code ?? e.message.slice(0, 60)}`) ?? 0) + 1); throw e; }
    finally { const ms = performance.now() - t; let e = seen.get(s); if (!e) seen.set(s, e = { calls: 0, ms: 0, max: 0 }); e.calls++; e.ms += ms; if (ms > e.max) { e.max = ms; e.params = p ?? []; } } };
  const text = async (c, s, p) => { if (/^\s*SET TRANSACTION|^\s*(START|BEGIN|COMMIT|ROLLBACK)/i.test(s)) return [[]]; other.set(s, (other.get(s) ?? 0) + 1); return c.query(s, p); };
  const once = async f => { const c = await take(); try { return await f(c); } finally { give(c); } };
  const db = { execute: (s, p) => once(c => run(c, s, p)), query: (s, p) => once(c => text(c, s, p)), async getConnection() { const c = await take(); let held = true; return { execute: (s, p) => run(c, s, p), query: (s, p) => text(c, s, p), beginTransaction: () => c.query('START TRANSACTION READ ONLY'), commit: () => c.query('ROLLBACK'), rollback: () => c.query('ROLLBACK'), release() { if (held) { held = false; give(c); } } }; } };
  const secret = 'local-process-only-'.repeat(3), logged = []; server = createApp({ db, jwtSecret: secret, publicEventsEnabled: false, redis: null, logError: (...a) => logged.push(String(a[0]).slice(0, 80)) }).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  const tokens = new Map(), token = u => { if (!tokens.has(u)) tokens.set(u, jwt.sign({}, secret, { subject: String(u), expiresIn: '2h', algorithm: 'HS256' })); return tokens.get(u); };
  const request = async (path, user) => { go(); const r = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { headers: user ? { authorization: `Bearer ${token(user)}` } : {} }), b = await r.text(); return { status: r.status, body: b ? JSON.parse(b) : null }; };
  const replay = async sessions => { let next = 0; const times = {}, failures = {}, t0 = performance.now(); await Promise.all(Array.from({ length: clients }, async () => { while (next < sessions.length) { const { name, steps } = sessions[next++], t = performance.now(); for (const step of steps) { const r = await step(request); if (r.status >= 400) failures[`${name}: ${r.status}`] = (failures[`${name}: ${r.status}`] ?? 0) + 1; } (times[name] ??= []).push(performance.now() - t); } })); return { seconds: (performance.now() - t0) / 1000, times, failures }; };

  // Warm-up on connections that are closed afterwards, so that nothing of it is in the statistics.
  while (warm.length < clients) warm.push(await open()); warm.forEach(give); out.warmUp = { sessions: 90, without: 'admin analytics page', failures: (await replay(plan(90, 7, users, readMix.filter(([n]) => n !== 'admin analytics page')))).failures };
  free.length = 0; for (const c of warm) await c.end(); warm = []; seen = new Map(); other = new Map(); errors = new Map();
  while (workers.length < clients) workers.push(await open()); workers.forEach(give);
  const ping = []; for (let i = 0; i < 40; i++) { const t = performance.now(); await observer.execute('SELECT 1'); ping.push(performance.now() - t); } out.roundTripMs = stats(ping);
  const sessions = plan(sessionCount, W.seed, users); out.analyticsRanges = sessions.filter(s => s.name === 'admin analytics page').map(s => s.range);
  const result = await replay(sessions); go();
  // Read each connection's own counters, on that connection.
  const groups = new Map(); for (const c of workers) for (const r of (await c.query('SELECT SQL_TEXT AS s, COUNT_EXECUTE AS n, SUM_TIMER_EXECUTE/1e9 AS ms, MAX_TIMER_EXECUTE/1e9 AS mx, SUM_ROWS_EXAMINED AS ex, SUM_ROWS_SENT AS sent, SUM_ERRORS AS er FROM performance_schema.prepared_statements_instances WHERE OWNER_THREAD_ID = PS_CURRENT_THREAD_ID() AND COUNT_EXECUTE > 0'))[0]) {
    let g = groups.get(r.s); if (!g) groups.set(r.s, g = { calls: 0, ms: 0, max: 0, examined: 0, sent: 0, errors: 0 }); g.calls += Number(r.n); g.ms += Number(r.ms); g.max = Math.max(g.max, Number(r.mx)); g.examined += Number(r.ex); g.sent += Number(r.sent); g.errors += Number(r.er); }
  // Performance Schema keeps 1,024 characters. Join both measurements by that text.
  for (const [s, e] of seen) { const g = groups.get([...groups.keys()].find(k => s === k || s.startsWith(k))); if (!g) { (out.rejectedAtPrepare ??= []).push({ calls: e.calls, clientMs: round(e.ms), sql: s.slice(0, 120) }); continue; } const c = g.client ??= { calls: 0, ms: 0, max: 0, variants: 0 }; c.calls += e.calls; c.ms += e.ms; c.variants++; if (e.max > c.max) Object.assign(c, { max: e.max, sql: s, params: e.params }); }
  const all = [...groups.values()], sum = f => all.reduce((n, g) => n + f(g), 0), psTotal = sum(g => g.ms), clientTotal = sum(g => g.client?.ms ?? 0);
  out.isolation = { callsSent: sum(g => g.client?.calls ?? 0), callsInPerformanceSchema: sum(g => g.calls), statementsNotSentByUs: all.filter(g => !g.client).length };
  Object.assign(out, { seconds: round(result.seconds), failures: result.failures, statementErrors: Object.fromEntries(errors), refusedBeforeSending: refused, textProtocolCalls: [...other].map(([sql, n]) => ({ n, sql: sql.slice(0, 120) })), loggedErrors: [...new Set(logged)], totalStatementMs: { performanceSchema: round(psTotal), client: round(clientTotal) }, statements: all.length, actions: Object.fromEntries(Object.entries(result.times).map(([k, v]) => [k, stats(v)])) });
  const order = [...groups].sort((a, b) => b[1].ms - a[1].ms), byClient = [...all].sort((a, b) => b.client.ms - a.client.ms);
  out.ranking = order.map(([k, g], i) => ({ rank: i + 1, rankByClientTime: byClient.indexOf(g) + 1, totalMs: round(g.ms), sharePct: round(100 * g.ms / psTotal), calls: g.calls, avgMs: round(g.ms / g.calls, 2), maxMs: round(g.max), clientTotalMs: round(g.client.ms), clientSharePct: round(100 * g.client.ms / clientTotal), clientAvgMs: round(g.client.ms / g.client.calls), clientMaxMs: round(g.client.max), rowsExaminedPerCall: round(g.examined / g.calls), rowsReturnedPerCall: round(g.sent / g.calls), errors: g.errors, sqlVariants: g.client.variants, sql: g.client.sql, slowestParams: g.client.params }));
  if (opt.plans) for (const r of out.ranking.filter(x => x.rank <= 12 || x.sql.includes('event_daily_counts'))) { go(); const c = workers[0], own = (h => async () => { const a = await handler(c); return a; })(), h0 = await own(), h1 = await own(); await c.execute(r.sql, r.slowestParams).catch(e => { if (e.code !== 'ER_QUERY_TIMEOUT') throw e; }); r.rowsReadBySample = await own() - h1 - (h1 - h0);
    const [ex] = await c.query(`EXPLAIN ${r.sql}`, r.slowestParams); r.explain = ex.map(x => ({ table: x.table, type: x.type, key: x.key, rows: Number(x.rows), extra: x.Extra })); const plain = r.sql.replace(/MAX_EXECUTION_TIME\(\d+\)/, ''), t = performance.now(), [tree] = await c.query(`EXPLAIN ANALYZE ${plain}`, r.slowestParams), partial = performance.now() - t > LIMIT * .98;
    plans.push(`#${r.rank}  total ${r.totalMs} ms (${r.sharePct}%)  calls ${r.calls}  average ${r.avgMs} ms  rows read by this sample ${r.rowsReadBySample}\nparameters of the slowest call: ${JSON.stringify(r.slowestParams)}\n${r.sql.trim()}\n\nEXPLAIN\n${r.explain.map(x => JSON.stringify(x)).join('\n')}\n\nEXPLAIN ANALYZE${partial ? ' (PARTIAL: TIME LIMIT)' : ''}${plain !== r.sql ? ' (without the time cap of the application)' : ''}\n${Object.values(tree[0])[0]}`); }
  const after = await status(observer); out.serverDuringRun = Object.fromEntries(Object.keys(after).filter(k => k !== 'Threads_running').map(k => [k, after[k] - before[k]]));
} catch (e) { out.failed = e.message; console.error('FAILED', e.message); process.exitCode = 1; } finally {
  polling = false; await watchdog; Object.assign(out, { finishedAt: new Date().toISOString(), worstStatusQueryMs: round(worst), mostThreadsRunning: busiest, stopReason: stop }); server?.closeAllConnections(); server?.close(); for (const c of [...workers, ...warm, observer]) await c.end();
  mkdirSync(opt.out, { recursive: true }); writeFileSync(join(opt.out, `ranking-${clients}-client${clients > 1 ? 's' : ''}.json`), JSON.stringify(out, null, 1) + '\n'); if (plans.length) writeFileSync(join(opt.out, 'plans.txt'), plans.join(`\n\n${'='.repeat(100)}\n`) + '\n');
  console.log(JSON.stringify({ seconds: out.seconds, isolation: out.isolation, totals: out.totalStatementMs, failures: out.failures, errors: out.statementErrors, refused: out.refusedBeforeSending, text: out.textProtocolCalls, logged: out.loggedErrors, rejected: out.rejectedAtPrepare, ranges: out.analyticsRanges, server: out.serverDuringRun, worst: out.worstStatusQueryMs, busiest, stop, failed: out.failed }));
  console.table((out.ranking ?? []).slice(0, 14).map(r => ({ byClient: r.rankByClientTime, total: r.totalMs, pct: r.sharePct, calls: r.calls, avg: r.avgMs, max: r.maxMs, cTotal: r.clientTotalMs, cPct: r.clientSharePct, exam: r.rowsExaminedPerCall, read: r.rowsReadBySample, sent: r.rowsReturnedPerCall, sql: r.sql.replace(/\s+/g, ' ').slice(0, 60) })));
}
