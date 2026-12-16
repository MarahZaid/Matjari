// Offline only. No HTTP listeners, browser launches, driver calls or SQL execution.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { withFixtures, restrictedDb, permitted, loopback, verifyHttp, failureDetails } from '../../apps/api/scripts/test-analytics-dashboard.mjs';
import { expected, stats, safeError, exerciseDashboard, isLoginURL, verifyLogout, authorizationProbe } from '../../apps/web/tests/analytics.integration.browser.mjs';
import { registerAnalytics } from '../../apps/api/src/analytics.js';
import { storesWithCategories } from '../../apps/api/src/store-directory.js';

const paths = { socket: '/private/socket', pid: '/private/pid', data: '/private/data' };
const info = { db: 'matjari_feature4_bench', sock: paths.socket, pid: paths.pid, dataDir: paths.data + '/',
  isolated: '1', fk: '1', imports: 'NULL', localFiles: '0' };
const query = { from: '2026-02-01', to: '2026-02-05' };

function fixture(overrides = {}) {
  const rows = [], log = [];
  const conn = {
    async query() { return [[{ ...info, ...overrides }]]; },
    async beginTransaction() { log.push('begin'); },
    async execute(sql, values) {
      assert.equal(log.at(-1), 'begin');
      const [, table] = sql.match(/^INSERT INTO matjari_feature4_bench\.([a-z_]+) /);
      assert.equal(sql.match(/\?/g).length, values.length);
      rows.push({ table, values });
      return [{ insertId: rows.length, affectedRows: 1, warningStatus: 0 }];
    },
    async rollback() { log.push('rollback'); rows.length = 0; }
  };
  function empty() { assert.equal(rows.length, 0); log.push('empty'); }
  const cleanup = {};
  return { rows, log, conn, empty, cleanup, run: work => withFixtures(conn, paths, empty, work, cleanup) };
}

test('private identity checks reject alternate targets and enabled imports before fixtures', async () => {
  for (const change of [{ db: 'other' }, { sock: '/other' }, { pid: '/other' }, { dataDir: '/other' },
    { imports: '' }, { imports: '/enabled' }, { fk: 0 }, { isolated: 0 }, { localFiles: 1 }]) {
    const fake = fixture(change);
    await assert.rejects(fake.run(assert.fail));
    assert.deepEqual(fake.log, []);
  }
});

test('17 parameterized rows have correct parent keys, role hashes, currencies and event days', async () => {
  const fake = fixture({ imports: null });
  await fake.run(async (accounts, db) => {
    assert.deepEqual(Object.keys(db), ['execute']);
    const values = table => fake.rows.filter(row => row.table === table).map(row => row.values);
    assert.equal(fake.rows.length, 17);
    assert.deepEqual(values('users').map(row => row[3]), ['platform_admin', 'customer']);
    assert(values('users').every((row, index) => /^\$2[aby]\$12\$/.test(row[2]) && row[2] !== accounts[index].password));
    assert.equal(values('customers')[0][0], accounts[1].id);
    const stores = values('stores');
    assert.deepEqual(stores.map(row => row[3]), ['USD', 'ILS']);
    const totals = {};
    const orders = values('orders');
    assert.equal(orders.length, 5);
    for (const [, tenant, store, customer, status, , currency, , , amount] of orders) {
      assert.equal(tenant, '3');
      assert.equal(customer, '6');
      assert.equal(stores[Number(store) - 4][3], currency);
      if (status !== 'cancelled') totals[currency] = (totals[currency] ?? 0n) + BigInt(amount.replace('.', ''));
    }
    assert.deepEqual(totals, { USD: 12550n, ILS: 25075n });
    assert.deepEqual(values('events').map(row => row[4].slice(8, 10)), ['01','01','03','03','03','05']);
  });
  assert.deepEqual(fake.log, ['empty', 'begin', 'rollback', 'empty']);
  assert.deepEqual(fake.cleanup, { rolledBack: true, allTablesEmpty: true });
});

test('a failed browser assertion rolls back and checks absence', async () => {
  const fake = fixture();
  await assert.rejects(fake.run(() => { throw Error('render failed'); }), /render failed/);
  assert.deepEqual(fake.log, ['empty', 'begin', 'rollback', 'empty']);
  assert.deepEqual(fake.cleanup, { rolledBack: true, allTablesEmpty: true });
});

test('partial fixture failure and rollback failures cannot report success', async () => {
  const fake = fixture();
  fake.conn.execute = async () => { throw Error('insert rejected'); };
  await assert.rejects(fake.run(assert.fail), /insert rejected/);
  assert.deepEqual(fake.log, ['empty', 'begin', 'rollback', 'empty']);
  assert.deepEqual(fake.cleanup, { rolledBack: true, allTablesEmpty: true });
  fake.conn.rollback = async () => { throw Error('rollback rejected'); };
  await assert.rejects(fake.run(assert.fail), /rollback rejected/);
  assert.equal(fake.log.at(-1), 'empty');
  assert.deepEqual(fake.cleanup, { rolledBack: false, allTablesEmpty: true });
});

test('only exact dashboard routes and assigned IPv4 loopback ports are allowed', async () => {
  assert(permitted('POST', '/api/auth/login'));
  for (const path of ['stores', 'auth/me', 'admin/analytics/events', 'admin/analytics/trends', 'admin/analytics/overview']) {
    assert(permitted('GET', '/api/' + path));
    assert(!permitted('POST', '/api/' + path));
  }
  for (const path of ['/api/admin/users', '/api/auth/register', '/api/stores/1']) {
    assert(!permitted('GET', path) && !permitted('POST', path));
  }
  assert.equal(loopback({ address: '127.0.0.1', port: 34001 }), 'http://127.0.0.1:34001');
  for (const address of [null, { address: '0.0.0.0', port: 34001 }, { address: '127.0.0.1', port: 0 }]) {
    assert.throws(() => loopback(address));
  }
  await assert.rejects(exerciseDashboard(null, 'http://example.invalid', '', [], null), assert.AssertionError);
});

test('application SQL guard rejects unrelated reads, writes, multiple statements and unrecognized users', async () => {
  const db = restrictedDb({ execute: assert.fail }, []);
  for (const sql of ['SELECT 1', 'DELETE FROM customers', 'SELECT 1; SELECT 2',
    'SELECT id, full_name AS fullName, email, platform_role AS platformRole, status FROM users WHERE id = ?']) {
    await assert.rejects(db.execute(sql, ['9']), /Unknown fixture|Unexpected dashboard query/);
  }
});

test('the exact five analytics statements pass the adapter with bound application dates', async () => {
  const calls = [];
  const db = restrictedDb({ async execute(sql, params) {
    calls.push(sql);
    assert.deepEqual(params.slice(-2), [query.from, query.to]);
    return [sql.includes('totalCustomers') ? [{ totalCustomers: '0' }] : []];
  } }, []);
  const handlers = [];
  registerAnalytics({ get(...args) { handlers.push(args.at(-1)); } }, db);
  for (const handler of handlers) await handler({ query }, { json() {} });
  assert.equal(new Set(calls).size, 5);
});

test('real public store SELECT can fall back on migration 001 without broad SQL access', async () => {
  const source = await readFile(new URL('../../apps/api/src/app.js', import.meta.url), 'utf8');
  const fields = source.match(/const fields = '([^']+)'/)[1];
  const sql = source.match(/storesWithCategories\(db, `([^`]+)`\)/)[1].replace('${fields}', fields);
  let attempts = 0;
  const db = restrictedDb({ async execute() {
    if (++attempts === 1) throw Object.assign(Error('hidden'), { code: 'ER_NO_SUCH_TABLE' });
    return [[]];
  } }, []);
  assert.deepEqual(await storesWithCategories(db, sql), [[]]);
  assert.equal(attempts, 2);
});

test('independent dashboard expectations include zero days, exact money, empty and maximum ranges', () => {
  const data = expected(query.from, query.to);
  assert.deepEqual(data.overview.salesByCurrency, [
    { currency: 'ILS', totalSales: '250.75' }, { currency: 'USD', totalSales: '125.50' }
  ]);
  assert.equal(data.overview.totalOrders, 5);
  assert.equal(data.events.totalEvents, 6);
  assert.deepEqual(data.trends.dailyEvents.map(row => row.count), [2, 0, 3, 0, 1]);
  assert.equal(expected(query.to, query.to).overview.totalOrders, 2);
  assert.equal(expected('2026-01-01', '2026-03-31').trends.dailyEvents.length, 90);
  assert.deepEqual(expected('2026-02-06', '2026-02-06').overview.salesByCurrency, []);
});

test('response time statistics require ten valid samples and console output excludes source text', () => {
  const samples = [9,1,4,5,3,8,2,7,10,6];
  assert.deepEqual(stats(samples), { samples, min: 1, median: 5.5, max: 10, p95: 10 });
  assert.throws(() => stats([]));
  assert.throws(() => stats([...samples.slice(1), -1]));
  assert.equal(safeError('Bearer private-value'), 'unexpected browser error');
  assert.equal(safeError('Failed to load resource: the server responded with a status of 503 private-value'), 'expected HTTP 503');
});

test('browser samples must have real server receipts including both denial statuses', () => {
  const http = ['auth/login', 'auth/me', 'auth/login', 'auth/me', 'stores']
    .map(path => ({ route: '/api/' + path, status: 200 }));
  const requests = [{ key: 'events', phase: 'partial', injected: true, status: 503 }];
  for (const key of ['overview', 'events', 'trends']) {
    const route = '/api/admin/analytics/' + key;
    for (let i = 0; i < 10; i++) {
      http.push({ route, status: 200 });
      requests.push({ key, phase: 'sample', injected: false, status: 200 });
    }
    http.push({ route, status: 401 }, { route, status: 403 });
  }
  verifyHttp(http, requests);
  assert.throws(() => verifyHttp(http.slice(0, -1), requests));
  assert.throws(() => verifyHttp(http, requests.slice(1)));
  assert.throws(() => verifyHttp(http.filter(row => row.status !== 200), requests));
});

const origin = 'http://127.0.0.1:34001';

test('login accepts plain and query-bearing same-origin URLs only', () => {
  for (const path of ['/login', '/login?next=%2Fadmin%2Fanalytics']) {
    assert(isLoginURL(new URL(origin + path), origin));
  }
  for (const url of [origin + '/login/', origin + '/admin/analytics', origin + '/login-other',
    'https://example.invalid/login', 'http://127.0.0.1:34002/login', 'http://localhost:34001/login']) {
    assert(!isLoginURL(new URL(url), origin));
  }
});

function logoutPage({ retained = false, dashboard = false, redirect = '/login?next=%2Fadmin%2Fanalytics' } = {}) {
  let location = new URL(origin + '/admin/analytics');
  const markers = [], visible = [];
  const page = {
    getByLabel: () => ({ click: async () => {} }),
    getByRole: () => ({ click: async () => { location = new URL(origin + '/login'); } }),
    url: () => location.href,
    waitForURL: async matches => assert(matches(location)),
    locator: selector => ({
      waitFor: async ({ state }) => { assert.equal(state, 'visible'); visible.push(selector); },
      count: async () => { assert.equal(selector, '.api-analytics'); return Number(dashboard); }
    }),
    evaluate: async () => retained,
    goto: async url => {
      assert.equal(url, origin + '/admin/analytics');
      location = new URL(redirect, origin);
    }
  };
  return { visible, markers, run: () => verifyLogout(page, origin,
    (step, fields) => markers.push({ step, ...fields })) };
}

test('B16 waits for the login form and checks session removal after both navigations', async () => {
  const fake = logoutPage();
  await fake.run();
  const inputs = ['form.auth-form input[name=email]', 'form.auth-form input[name=password]'];
  assert.deepEqual(fake.visible, [...inputs, ...inputs]);
  assert.equal(fake.markers.filter(m => m.tokenPresent === false).length, 2);
  assert.deepEqual([...new Set(fake.markers.map(m => m.step))], [
    'B16 account menu click', 'B16 sign-out click', 'B16 login navigation', 'B16 login form',
    'B16 session clearing', 'B16 dashboard absent', 'B16 direct navigation', 'B16 protected redirect'
  ]);
});

test('B16 rejects retained storage, a visible dashboard and a failed protected redirect independently', async () => {
  for (const [options, operation] of [[{ retained: true }, 'session clearing'],
    [{ dashboard: true }, 'dashboard absent'], [{ redirect: '/admin/analytics' }, 'protected redirect']]) {
    const fake = logoutPage(options);
    await assert.rejects(fake.run(), assert.AssertionError);
    const last = fake.markers.at(-1);
    assert.equal(last.step, 'B16 ' + operation);
    if (options.retained) assert.equal(last.tokenPresent, true);
    if (options.redirect) assert.equal(last.observedPathname, '/admin/analytics');
  }
});

test('B13 and B14 require the right session and all three exact response codes', async () => {
  for (const status of [401, 403]) {
    const scenario = status === 401 ? 'B13' : 'B14';
    let present = status === 403;
    const codes = [status, status, status];
    const page = { evaluate: async (_, args) => {
      if (!args) return present;
      assert.equal(args.authenticated, status === 403);
      assert.deepEqual(args.paths, ['overview', 'events', 'trends'].map(s => '/dashboard-test/api/admin/analytics/' + s));
      return [...codes];
    } };
    let last;
    const run = () => authorizationProbe(page, status, (step, fields) => { last = { step, ...fields }; });
    await run();
    for (let index = 0; index < 3; index++) {
      codes[index] = index === 0 ? 200 : status === 401 ? 403 : 401;
      await assert.rejects(run(), assert.AssertionError);
      assert.equal(last.step, scenario + ' API responses');
      assert.deepEqual(last.observedStatuses, codes);
      codes[index] = status;
    }
    present = !present;
    await assert.rejects(run(), assert.AssertionError);
    assert.equal(last.step, scenario + ' session state');
  }
});

test('post-rollback table check failure rejects an otherwise successful run', async () => {
  const fake = fixture();
  let emptyCalls = 0;
  await assert.rejects(withFixtures(fake.conn, paths, () => {
    if (++emptyCalls === 2) throw Error('unverified tables');
  }, async () => true, fake.cleanup), /unverified tables/);
  assert.deepEqual(fake.cleanup, { rolledBack: true, allTablesEmpty: false });
});

test('failure diagnostics expose only known markers, paths, booleans and valid response codes', () => {
  const privateValue = 'synthetic-private-marker';
  const details = { tokenPresent: false, expectedStatuses: [401,401,401], observedStatuses: [401,200,401],
    cookie: privateValue, body: privateValue, password: privateValue, authorization: privateValue };
  const cleanup = { rolledBack: true, allTablesEmpty: false, extra: privateValue };
  const failure = Object.assign(Error(privateValue), { code: 'ERR_ASSERTION' });
  assert.deepEqual(failureDetails('B13 API responses', details, failure, cleanup), {
    scenario: 'B13', operation: 'API responses', category: 'assertion', tokenPresent: false,
    expectedStatuses: [401,401,401], observedStatuses: [401,200,401], rolledBack: true, allTablesEmpty: false
  });
  const untrusted = { expectedPathname: '/login', observedPathname: '/' + privateValue,
    observedStatuses: [200, privateValue, 401], tokenPresent: privateValue };
  const result = failureDetails('B16 login navigation', untrusted, { name: 'TimeoutError' }, cleanup);
  assert.deepEqual(result, { scenario: 'B16', operation: 'login navigation', category: 'timeout',
    expectedPathname: '/login', observedPathname: 'other', rolledBack: true, allTablesEmpty: false });
  assert(!JSON.stringify(failureDetails(privateValue, untrusted, failure, cleanup)).includes(privateValue));
});
