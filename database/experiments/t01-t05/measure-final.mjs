// Read-only T01/T02 measurement for the final dataset, once it is loaded.
//
//   FINAL_DB_HOST=... FINAL_DB_PORT=... FINAL_DB_USER=... FINAL_DB_PASSWORD=... FINAL_DB_NAME=... \
//   node database/experiments/t01-t05/measure-final.mjs --approved --label=final-before [--clients=8]
//
// FINAL_DB_SOCKET may replace the host for a local copy. Over TCP, FINAL_DB_SERVER_PUBLIC_KEY_PATH names the server's
// trusted public key. The account needs SELECT; more rights do no harm, because every session is checked to be read only.
// - Refuses to run without --approved, and reads only the FINAL_DB_* variables, never apps/api/.env.
// - Every session is SET SESSION TRANSACTION READ ONLY before use, and public event logging is off, so
//   MySQL itself rejects any write. This is tested on every connection before use and checked again at the end.
// - One request at a time. --clients=8 repeats each page with eight clients for 5 seconds, which loads the server: ask first.
// - EXPLAIN ANALYZE really executes each query. Agree a quiet moment with the database owner first.
// Connection details are never written to the evidence file.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { dbTarget } from '../../../apps/api/src/db-target.js';
import { mysql, root, round, rowsRead, saveJson, saveText, stats, watchCpu } from './lab.mjs';

const args = process.argv.slice(2), label = args.map(a => /^--label=([a-z0-9-]+)$/.exec(a)?.[1]).find(Boolean) ?? 'final', runs = Number(args.map(a => /^--runs=(\d+)$/.exec(a)?.[1]).find(Boolean) ?? 15), clients = Number(args.map(a => /^--clients=(\d+)$/.exec(a)?.[1]).find(Boolean) ?? 1);
assert(clients >= 1 && clients <= 16, 'Between 1 and 16 clients');
assert(args.includes('--approved'), 'The database owner must approve this run. Add --approved afterwards.');
const env = process.env, need = name => { assert(env[name], `Set ${name}`); return env[name]; };
const config = { ...dbTarget(env, 'FINAL_DB'), user: need('FINAL_DB_USER'), password: env.FINAL_DB_PASSWORD ?? '', database: need('FINAL_DB_NAME'), supportBigNumbers: true, bigNumberStrings: true };
const isReadOnly = async c => Number((await c.query('SELECT @@session.transaction_read_only AS ro'))[0][0].ro) === 1;
async function readOnly() {
  const c = await mysql.createConnection(config);
  try {
    await c.query('SET SESSION TRANSACTION READ ONLY'); assert(await isReadOnly(c), 'The session is not read-only');
    // Matches no row. MySQL must refuse it because of the session, or because the account may not delete at all.
    const refused = await c.query('DELETE FROM events WHERE id = 0').then(() => 'nothing', e => e.code);
    assert(['ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION', 'ER_TABLEACCESS_DENIED_ERROR'].includes(refused), `A write was not refused as expected (${refused})`);
    return c;
  } catch (error) { c.destroy(); throw error; }
}

// These connections serve the application, so nothing can reach a session that is not read-only.
const conn = await readOnly(), observer = await readOnly(), workers = [conn]; let server;
try {
  const one = async (sql, p = []) => (await conn.query(sql, p))[0][0];
  const [counts] = await conn.query("SELECT table_name AS t, table_rows AS estimatedRows, data_length AS dataBytes, index_length AS indexBytes FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE' ORDER BY table_rows DESC");
  const big = await one("SELECT o.tenant_id AS t, o.store_id AS s, s.slug, COUNT(*) AS orders FROM orders o JOIN stores s ON s.id=o.store_id AND s.status='active' JOIN tenants t ON t.id=o.tenant_id AND t.status='active' GROUP BY o.tenant_id,o.store_id,s.slug ORDER BY orders DESC LIMIT 1");
  const member = await one("SELECT m.user_id AS id FROM tenant_memberships m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.tenant_id=? LIMIT 1", [big.t]), admin = await one("SELECT id FROM users WHERE platform_role='platform_admin' AND status='active' LIMIT 1");
  const buyer = await one("SELECT c.user_id AS id FROM customers c JOIN users u ON u.id=c.user_id AND u.status='active' AND u.platform_role='customer' WHERE EXISTS (SELECT 1 FROM orders o WHERE o.customer_id=c.id) LIMIT 1");
  const last = await one("SELECT DATE_FORMAT(MAX(placed_at),'%Y-%m-%d') AS d FROM orders"), product = await one('SELECT id, name, SUBSTRING_INDEX(name," ",1) AS word, SUBSTRING_INDEX(name," ",2) AS phrase FROM products WHERE active=1 AND tenant_id=? AND store_id=? LIMIT 1', [big.t, big.s]);
  const back = n => new Date(Date.parse(`${last.d}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10), m = `/api/tenants/${big.t}/stores/${big.s}`;
  // [name, path, user, limit in ms from the project requirements]
  const pages = [['home: newest products', '/api/products?limit=20', null, 1000], ['largest store page', `/api/stores/${big.slug}/products?limit=20`, null, 1000], ['product page', `/api/products/${product.id}`, null, 1000], ['store directory', '/api/store-directory', null, 1000],
    ['search, common word', `/api/products?q=${encodeURIComponent(product.word)}`, null, 2000], ['search, two words', `/api/products?q=${encodeURIComponent(product.phrase)}`, null, 2000], ['search, few matches', `/api/products?q=${encodeURIComponent(product.name.slice(0, 200))}`, null, 2000], ['search, no match', '/api/products?q=zzqxj', null, 2000], ['price filter', '/api/products?currency=USD&minPrice=100&maxPrice=150&sort=price-asc', null, 2000],
    ['order history', '/api/customer/orders', buyer?.id, 1000], ['merchant orders', `${m}/orders`, member?.id, 2000], ['merchant orders by status', `${m}/orders?status=confirmed`, member?.id, 2000], ['merchant low stock', `${m}/inventory?stockStatus=LOW`, member?.id, 2000],
    ...[30, 90].flatMap(d => { const q = `from=${back(d - 1)}&to=${last.d}`; return [[`merchant sales, ${d} days`, `${m}/analytics/sales?${q}`, member?.id, 2000], ...['overview', 'events', 'trends'].map(x => [`admin ${x}, ${d} days`, `/api/admin/analytics/${x}?${q}`, admin?.id, 2000])]; }), ['admin users search', '/api/admin/users?search=ali', admin?.id, 2000], ['admin audit log', '/api/admin/audit-logs', admin?.id, 2000]];
  while (workers.length < clients) workers.push(await readOnly());
  // A small pool of those read-only connections.
  const free = [...workers], waiting = [], take = async () => free.pop() ?? new Promise(r => waiting.push(r)), give = c => waiting.length ? waiting.shift()(c) : free.push(c);
  let seen = []; const run = async (c, s, p) => { const t = performance.now(); try { return await c.execute(s, p); } finally { seen.push([s, p ?? [], performance.now() - t]); } };
  const once = async work => { const c = await take(); try { return await work(c); } finally { give(c); } };
  const db = { execute: (s, p) => once(c => run(c, s, p)), query: (s, p) => once(c => c.query(s, p)), async getConnection() { const c = await take(); let held = true; return { execute: (s, p) => run(c, s, p), query: (s, p) => c.query(s, p), beginTransaction: () => c.beginTransaction(), commit: () => c.commit(), rollback: () => c.rollback(), release: () => { if (held) { held = false; give(c); } } }; } };
  // Which proposals are in place, and how fresh their data is.
  const state = async sql => one(sql).then(r => r ?? 'empty', e => ['ER_NO_SUCH_TABLE', 'ER_TABLEACCESS_DENIED_ERROR'].includes(e.code) ? e.code : Promise.reject(e));
  const derived = { eventTotals: await state("SELECT CAST(sealed_through AS CHAR) AS sealedThrough, CAST(refreshed_at AS CHAR) AS refreshedAt FROM event_rollup_state"), searchWords: await state('SELECT CAST(indexed_through AS CHAR) AS indexedThrough, products, (SELECT COUNT(*) FROM products WHERE updated_at >= indexed_through) AS productsChangedSince FROM search_word_state') };
  const indexes = (await conn.query("SELECT DISTINCT index_name AS n FROM information_schema.statistics WHERE table_schema=DATABASE() AND index_name IN ('ix_products_active_newest','ix_products_active_price','ix_orders_store_status','ix_orders_placed_report','ix_orders_store_report','ix_events_time_type','ix_users_platform_role','ix_products_updated') ORDER BY 1"))[0].map(r => r.n); console.log(JSON.stringify({ indexes, derived }));
  const { createApp } = await import(join(root, 'apps/api/src/app.js')), jwt = createRequire(join(root, 'apps/api/package.json'))('jsonwebtoken'), secret = 'local-process-only-'.repeat(3);
  server = createApp({ db, jwtSecret: secret, publicEventsEnabled: false, logError: () => {} }).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  const result = {}, statements = new Map();
  for (const [name, path, user, limitMs] of pages) {
    if (user === undefined) { result[name] = { skipped: 'no suitable user in the dataset' }; continue; }
    const times = [], headers = user === null ? {} : { authorization: `Bearer ${jwt.sign({}, secret, { subject: String(user), expiresIn: '1h' })}` }; let status = 200;
    const get = async () => { const t = performance.now(), r = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { headers }); await r.arrayBuffer(); if (r.status !== 200) status = r.status; return performance.now() - t; };
    const stop = watchCpu(), began = performance.now(); seen = []; while (times.length < runs && (times.length < 3 || performance.now() - began < 20000)) times.push(await get());
    for (const [sql, p, ms] of seen) { const old = statements.get(sql); if (!old || ms > old.ms) statements.set(sql, { page: name, sql, p, ms }); }
    const many = []; if (clients > 1) { const end = performance.now() + 5000; await Promise.all(Array.from({ length: clients }, async () => { while (performance.now() < end) many.push(await get()); })); }
    const cpu = stop(), ms = stats(times), concurrentMs = many.length ? stats(many) : null, p95 = Math.max(ms.p95, concurrentMs?.p95 ?? 0);
    result[name] = { status, limitMs, ms, firstMs: round(times[0], 1), concurrentMs, clientCpuThrottled: cpu.throttled, withinLimit: status === 200 && p95 <= limitMs };
    console.log(`${result[name].withinLimit ? 'ok  ' : 'MISS'} ${name}: median ${ms.median} ms, p95 ${ms.p95} ms${concurrentMs ? `, ${clients} clients p95 ${concurrentMs.p95} ms` : ''} (${status})${cpu.throttled ? ' CPU THROTTLED' : ''}`);
  }
  const slowest = [...statements.values()].sort((a, b) => b.ms - a.ms).slice(0, 10), plans = [];
  for (const s of slowest) { s.rowsRead = await rowsRead(observer, s.sql, s.p); const tree = await observer.query(`EXPLAIN ANALYZE ${s.sql}`, s.p).then(([r]) => Object.values(r[0])[0], e => `(${e.code})`); plans.push(`${s.page}  client ${round(s.ms, 1)} ms  rows read ${s.rowsRead}\n${s.sql.trim()}\n\n${tree}`); }
  for (const c of [...workers, observer]) assert(await isReadOnly(c), 'A session did not stay read-only');
  saveText(`final-plans-${label}.txt`, plans.join(`\n\n${'='.repeat(100)}\n`));
  saveJson(`final-${label}.json`, { label, version: (await one('SELECT VERSION() AS v')).v, tables: counts, largestStoreOrders: Number(big.orders), latestOrderDay: last.d, clients, readOnlySessions: workers.length + 1, proposedIndexes: indexes, derived, pages: result, slowestStatements: slowest.map(({ page, sql, ms, rowsRead: rows }) => ({ page, ms: round(ms, 1), rowsRead: rows, sql })) });
} finally { server?.closeAllConnections(); server?.close(); for (const c of workers) await c.end(); await observer.end(); }
