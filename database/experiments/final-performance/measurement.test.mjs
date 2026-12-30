// node --test database/experiments/final-performance/measurement.test.mjs      No database is needed.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { orderTotals, orderTotalsCheck, productSales } from '../../../apps/api/src/order-totals.js';
import { answers, valid } from './answers.mjs';
import { cases } from './api.mjs';
import { drive, options, reserve, root } from './run.mjs';
import { recorded, serve } from './record.mjs';
import { classify, complete } from './statements.mjs';
import { busy, summary, verdict } from './stats.mjs';
import { checkServer, openTarget, readAuthorization } from './target.mjs';

const folder = mkdtempSync(join(tmpdir(), 'matjari-measurement-')); after(() => rmSync(folder, { recursive: true, force: true }));
const jwt = (await import('../../../apps/api/node_modules/jsonwebtoken/index.js')).default, secret = 'measurement-test-'.repeat(3);
const { createApp } = await import('../../../apps/api/src/app.js');

// The real API over a database that only remembers what it was asked.
const store = { tenantId: '1', storeId: '2' }, figures = [{ part: 'daily', position: 0, date: '2026-12-01', status: null, currency: 'USD', orders: '2', grossSales: '5.00' }, { part: 'status', position: 1, status: 'pending', orders: '1' }, { part: 'status', position: 6, status: 'cancelled', orders: '1' }, { part: 'totals', position: 0, currency: 'USD', orders: '2', cancelledOrders: '1', grossSales: '5.00', paidSales: '0.00', averageOrder: '5.00' }];
function database({ totals = false, change = rows => rows } = {}) {
  const execute = async sql => {
    const { name } = classify(sql), rows = {
      user: [{ id: '7', fullName: 'A', email: 'a@lab.invalid', platformRole: 'platform_admin', status: 'active' }], membership: [{ role: 'owner' }], store: [{ id: '2' }],
      'order totals present': totals ? [{ present: 1 }] : [], 'order totals ready': totals ? [{ id: 1 }] : [], customers: [{ totalCustomers: '3' }],
      'order figures': [{ part: 'status', position: 1, name: 'pending', n: '2', amount: null }, { part: 'currency', position: 99, name: 'USD', n: null, amount: '5.00' }], 'store figures': figures,
      'top products': [{ productId: '9', name: 'Lamp', currency: 'USD', units: '1', grossSales: '5.00' }], 'events by day': [{ eventDate: '2026-12-01', count: '4' }], 'events by type': [{ eventType: 'purchase', count: '4' }] }[name] ?? [];
    return [change(rows, name)];
  };
  const conn = { execute, query: async sql => /^SELECT/.test(sql.trim()) ? execute(sql) : [[]], beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {}, destroy() {} };
  return { ...conn, getConnection: async () => conn };
}
async function ask(paths, db) {
  const server = await serve(createApp({ db: recorded(db), jwtSecret: secret, publicEventsEnabled: false, logError: () => {} })), headers = { authorization: `Bearer ${jwt.sign({}, secret, { subject: '7' })}` };
  try { return await Promise.all(paths.map(async (path, i) => { const r = await fetch(server.url + path, { headers: { ...headers, 'x-measure-id': `r${i}` } }); return { status: r.status, text: await r.text(), trace: server.take(`r${i}`) }; })); } finally { await server.close(); }
}
const dates = 'from=2026-12-01&to=2026-12-30', overview = `/api/admin/analytics/overview?${dates}`, sales = `/api/tenants/1/stores/2/analytics/sales?${dates}`;

test('the statements of the current overview and sales report are recognized, with and without 020', async () => {
  for (const totals of [false, true]) {
    const [a, b] = await ask([overview, sales], database({ totals })), wanted = totals ? 'order totals (020)' : 'original tables';
    valid('overview', a.status, a.text); valid('sales', b.status, b.text);
    const x = complete('overview', a.trace.statements), y = complete('sales', b.trace.statements);
    assert.deepEqual(x.business.map(s => s.name), ['customers', 'order figures']); assert.deepEqual(y.business.map(s => s.name), ['store figures', 'top products']);
    assert.deepEqual([x.plan, y.plan], ['current', 'current']); assert.deepEqual([x.sources, y.sources], [[wanted], [wanted]]);
  }
});
test('the old defect: the overview had new SQL and the recognizer of 2026-12-28 measured only the customers', async () => {
  const [a] = await ask([overview], database()), statements = a.trace.statements.map(s => s.sql.trim()), old = [/AS totalCustomers/, /SELECT status, COUNT/, /AS totalSales/];
  assert.equal(statements.filter(s => old.some(x => x.test(s))).length, 1, 'this is how the measurement shrank without an error');
  assert.equal(complete('overview', a.trace.statements).business.length, 2);
  const source = readFileSync(join(root, 'database/experiments/t01-t05/measure-readonly.mjs'), 'utf8');
  assert.match(source, /complete\(report, seen/); assert.match(source, /valid\(report, r\.status, body\)/); assert.doesNotMatch(source, /if \(!hit\) continue/);
});
const old = { customers: 'SELECT COUNT(*) AS totalCustomers FROM customers WHERE created_at >= ?', status: 'SELECT status, COUNT(*) AS count\n FROM orders WHERE placed_at >= ?\n GROUP BY status', money: 'SELECT currency, CAST(SUM(total_amount) AS CHAR) AS totalSales\n FROM orders\n WHERE status <> ? GROUP BY currency' };
const statements = (...sql) => sql.map(x => typeof x === 'string' ? { sql: x } : x);
test('the statements of earlier versions are recognized', () => {
  assert.equal(complete('overview', statements(old.customers, old.status, old.money)).plan, 'three statements');
  const where = 'WHERE o.tenant_id=CAST(? AS UNSIGNED)', cells = orderTotals({ tenant: 1, store: 2 }).sql, top = s => `SELECT CAST(top.product_id AS CHAR) AS productId, p.name FROM (${s}) top JOIN products p`;
  for (const [source, ...list] of [
    ['original tables', `SELECT o.currency, COUNT(*) AS orders, SUM(o.status='cancelled') AS cancelledOrders FROM orders o ${where}`, `SELECT o.status, COUNT(*) AS count FROM orders o ${where}`, `SELECT DATE_FORMAT(o.placed_at,'%Y-%m-%d') AS date, o.currency, COUNT(*) AS orders FROM orders o ${where}`, top('SELECT i.product_id FROM orders o JOIN order_items i')],
    ['order totals (020)', `SELECT currency, SUM(n) AS orders, SUM(CASE WHEN status='cancelled' THEN n ELSE 0 END) AS cancelledOrders FROM (${cells}) cells`, `SELECT status, SUM(n) AS count FROM (${cells}) cells`, `SELECT DATE_FORMAT(order_date,'%Y-%m-%d') AS date, currency FROM (${cells}) cells`, top(productSales({ tenant: 1, store: 2 }).sql)]]) {
    const r = complete('sales', statements(...list)); assert.equal(r.plan, 'four statements'); assert.deepEqual(r.sources, [source]);
  }
});
test('a missing, extra or unknown statement fails, and so does a failed one', () => {
  assert.throws(() => complete('overview', statements(old.customers)), /missing order figures/); assert.throws(() => complete('overview', statements(old.customers, old.status)), /missing sales by currency/); assert.throws(() => complete('overview', []), /missing/);
  assert.throws(() => complete('overview', statements(old.customers, old.status, old.money, old.money)), /not expected here sales by currency/);
  assert.throws(() => complete('overview', statements(old.customers, old.status, old.money, 'SELECT AVG(total_amount) FROM orders')), /unexpected statement: SELECT AVG/);
  assert.throws(() => complete('overview', statements(old.customers, old.status, { sql: old.money, error: 'ER_LOCK_DEADLOCK' })), /sales by currency failed: ER_LOCK_DEADLOCK/); assert.throws(() => complete('payments', []), /Unknown report/);
});
test('readiness checks are allowed to fail, and a report that then reads the original tables is marked as fallback', async () => {
  const gone = error => ({ sql: 'SELECT id FROM order_totals_state WHERE id = 1 AND fingerprint = order_totals_guard()', error });
  const r = complete('overview', statements(old.customers, 'WITH cells AS (SELECT status FROM orders GROUP BY status) SELECT \'status\' AS part, position, status AS name FROM cells', gone('ER_NO_SUCH_TABLE')));
  assert.equal(r.fallback, true); assert.equal(r.business.length, 2); assert.deepEqual(r.other.map(o => o.kind), ['readiness']);
  let asked = 0; await orderTotalsCheck()({ execute: async sql => { asked++; assert.equal(classify(sql).kind, 'readiness'); return [[]]; } }); assert.equal(asked, 1);
});
test('a rare search may be stopped once and asked again; other pages may not', () => {
  const page = 'WITH page AS ( SELECT p.id FROM products p) SELECT 1', timeout = { sql: page, error: 'ER_QUERY_TIMEOUT' };
  assert.equal(complete('search', statements(timeout, { sql: 'SELECT x FROM search_word_state WHERE id = 1', error: 'ER_NO_SUCH_TABLE' }, page)).business.length, 2);
  assert.throws(() => complete('catalogue', statements(timeout, page)), /page failed|not expected/);
});
test('a wrong answer or a failed request cannot pass', async () => {
  const good = { totalCustomers: 3, totalOrders: 2, ordersByStatus: [{ status: 'pending', count: 2 }], salesByCurrency: [{ currency: 'USD', totalSales: '5.00' }] }; answers.overview(good);
  assert.throws(() => valid('overview', 200, JSON.stringify({ ...good, totalOrders: 3 })), /Wrong overview answer/); assert.throws(() => valid('overview', 200, JSON.stringify({ ...good, salesByCurrency: [] })), /disagree/);
  assert.throws(() => valid('overview', 500, '{"error":"x"}'), /HTTP 500/); assert.throws(() => valid('overview', 403, '{}'), /HTTP 403/); assert.throws(() => valid('overview', 200, '<html>'), /not JSON/); assert.throws(() => valid('unknown', 200, '{}'), /No rule/);
  const [r] = await ask([sales], database({ change: (rows, name) => name === 'store figures' ? rows.filter(x => x.part !== 'daily') : rows })); assert.equal(r.status, 200); assert.throws(() => valid('sales', r.status, r.text), /days and totals disagree/);
  assert.equal(verdict(1000, summary(Array(50).fill(10)), 1), 'failed'); assert.equal(verdict(1000, summary(Array(50).fill(10)), 0), 'passed'); assert.equal(verdict(1000, summary([1, 2, 3]), 0), 'too few samples'); assert.equal(verdict(1000, summary([1500, 1500, 1500]), 0), 'failed');
});
test('percentiles', () => {
  const to = n => Array.from({ length: n }, (_, i) => n - i);
  assert.deepEqual(summary(to(100)), { n: 100, min: 1, median: 50.5, p95: 95, p99: 99, max: 100 }); assert.deepEqual(summary(to(21)), { n: 21, min: 1, median: 11, p95: 20, p99: null, max: 21 });
  assert.equal(summary(to(19)).p95, null); assert.equal(summary(to(99)).p99, null); assert.equal(summary([]).n, 0); assert.throws(() => summary([1, NaN]), /Not a time/);
});
test('parallel statements and requests are kept apart', async () => {
  assert.equal(busy([[0, 10], [5, 12], [20, 21]]), 13); assert.equal(busy([[5, 6], [0, 10]]), 10); assert.equal(busy([]), 0);
  const slow = { ...database(), execute: async sql => { await new Promise(r => setTimeout(r, 10)); return database().execute(sql); } };
  const all = await ask([overview, `/api/admin/analytics/events?${dates}`, overview], slow); const [a, b, c] = all.map(r => r.trace);
  complete('overview', a.statements); complete('events by type', b.statements); complete('overview', c.statements); assert.equal(a.roundTrips, a.statements.length + a.transaction); assert(a.sqlMs <= a.sqlSumMs + .01);
});
test('failures are counted by the driver, and the driver ends', async () => {
  let calls = 0, failed = 0; await drive(4, { samples: 20, seconds: .01 }, async () => { calls++; if (calls % 5 === 0) failed++; await new Promise(r => setTimeout(r, 1)); }); assert(calls >= 20 || failed > 0); assert(calls < 500);
});
test('results are never overwritten', () => {
  const save = reserve(folder, 'api-x'); assert.throws(() => reserve(folder, 'api-x'), /never overwritten/); save({ a: 1 }); assert.deepEqual(JSON.parse(readFileSync(join(folder, 'api-x.json'))), { a: 1 });
  writeFileSync(join(folder, 'orders-1-client.json'), 'evidence'); writeFileSync(join(folder, 'p.json'), '{}');
  const r = spawnSync(process.execPath, [join(root, 'database/experiments/t01-t05/measure-readonly.mjs'), '--approved', '--group=orders', `--parameters=${join(folder, 'p.json')}`, `--out=${folder}`], { encoding: 'utf8', env: { PATH: process.env.PATH, FINAL_DB_SOCKET: join(folder, 'none.sock'), FINAL_DB_NAME: 'x', FINAL_DB_USER: 'x' } });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /never overwritten/); assert.equal(readFileSync(join(folder, 'orders-1-client.json'), 'utf8'), 'evidence');
  assert.throws(() => options(['--label=a b', '--out=x'], { label: '', out: '' })); assert.throws(() => options(['--colour=1'], { label: '' }), /Unknown option/);
});
const A = '11111111-1111-1111-1111-111111111111', B = '22222222-2222-2222-2222-222222222222', now = Date.parse('2027-01-01');
const good = { approvedBy: 'Database owner', data: 'copy', originals: [B], serverUuid: A, database: 'matjari_final_lab', expires: '2027-01-05' };
test('only an authorized disposable server is opened', async () => {
  const read = change => readAuthorization(JSON.stringify({ ...good, ...change }), now); read({});
  for (const [change, why] of [[{ approvedBy: '' }, /who approved/], [{ serverUuid: 'x' }, /server_uuid/], [{ originals: [] }, /every original/], [{ originals: [A] }, /belongs to an original/], [{ originals: undefined }, /list/], [{ expires: '2026-12-31' }, /expired/], [{ expires: '2028-01-01' }, /14 days/], [{ expires: undefined }, /expired/], [{ data: 'shared' }, /data must/]]) assert.throws(() => read(change), why);
  const server = change => { const row = { uuid: A, isolated: 1, readOnly: 0, name: 'matjari_final_lab', dbName: 'matjari_final_lab', hostname: 'laptop', ...change }; return { query: async () => [[row]] }; }; await checkServer(server({}), good);
  for (const [change, why] of [[{ uuid: B }, /another server/], [{ name: 'matjari_shared' }, /another database/], [{ isolated: 0 }, /network/], [{ readOnly: 1 }, /read-only/], [{ hostname: 'alaadere' }, /disposable/i]]) await assert.rejects(checkServer(server(change), good), why);
  await assert.rejects(checkServer(server({ name: 'matjari_shared', dbName: 'matjari_shared' }), { ...good, database: 'matjari_shared' }), /disposable/i, 'an authorization cannot allow the shared name');
  for (const [env, why] of [[{ PERF_DB_HOST: '10.0.0.1' }, /Unix socket/], [{}, /PERF_DB_SOCKET/], [{ PERF_DB_SOCKET: '/x.sock' }, /PERF_AUTHORIZATION/]]) await assert.rejects(openTarget(env), why);
  for (const file of ['api.mjs', 'checkout.mjs', 'browser.mjs']) { const r = spawnSync(process.execPath, [join(root, 'database/experiments/final-performance', file), '--label=x', `--out=${join(folder, 'never')}`], { encoding: 'utf8', env: { PATH: process.env.PATH, PERF_DB_HOST: 'alaadere' } }); assert.notEqual(r.status, 0); assert.match(r.stderr, /Refused, nothing was written/, file); }
});
test('every target of the assignment has cases, in three store sizes and three periods', () => {
  const s = n => ({ tenant: n, store: n, slug: `s${n}`, owner: n }), list = cases({ to: '2026-12-27', admin: '1', home: '/x', product: '1', currency: 'USD', search: { common: 'a', exact: 'b', none: 'c' }, stores: { large: s('1'), medium: s('2'), small: s('3') } });
  const targets = { store: 1000, search: 2000, dashboard: 2000 }; for (const [g, ms] of Object.entries(targets)) assert(list.filter(c => c.group === g).every(c => c.targetMs === ms) && list.some(c => c.group === g));
  for (const size of ['large', 'medium', 'small']) for (const days of [7, 30, 90]) assert(list.some(c => c.name === `Merchant sales, ${size} store, ${days} days`));
  assert.match(list.find(c => c.name === 'Admin analytics page, 7 days').requests[0][1], /from=2026-12-21&to=2026-12-27/);
});
test('historical evidence is unchanged', () => assert.equal(execFileSync('git', ['-C', root, 'diff', '--name-only', '--diff-filter=DMRT', 'HEAD', '--', 'docs/db102/final/evidence', 'database/migrations'], { encoding: 'utf8' }), ''));
