// Offline only. No HTTP listeners, browser launches, driver calls or SQL execution.
import test from 'node:test';
import { createHash } from 'node:crypto';
import { registerCheckout } from '../../apps/api/src/checkout.js';
import { registerCustomers } from '../../apps/api/src/customers.js';
import { registerCustomerAddresses } from '../../apps/api/src/customer-addresses.js';
import { registerCart } from '../../apps/api/src/cart.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { withFixtures, restrictedDb, permitted, loopback, verifyHttp, failureDetails } from '../../apps/api/scripts/test-analytics-dashboard.mjs';
import { expected, stats, safeError, finalBrowserChecks, exerciseDashboard, isLoginURL, verifyLogout, authorizationProbe } from '../../apps/web/tests/analytics.integration.browser.mjs';
import { registerAdmin } from '../../apps/api/src/admin.js';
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
      if (sql.startsWith('SELECT id FROM customer_addresses WHERE id = ? AND customer_id = ?')) {
        assert.deepEqual(values, ['20', '19']);
        return [[{ id: '20' }]];
      }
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

test('20 parameterized rows have correct parent keys, role hashes, currencies and event days', async () => {
  const fake = fixture({ imports: null });
  await fake.run(async (accounts, db) => {
    assert.deepEqual(Object.keys(db).sort(), ['execute', 'getConnection', 'verifyReleased']);
    const values = table => fake.rows.filter(row => row.table === table).map(row => row.values);
    assert.equal(fake.rows.length, 20);
    assert.deepEqual(values('users').map(row => row[3]), ['platform_admin', 'customer', 'customer']);
    assert(values('users').every((row, index) => /^\$2[aby]\$12\$/.test(row[2]) && row[2] !== accounts[index]?.password));
    assert.equal(values('customers')[0][0], accounts[1].id);
    assert.equal(accounts[1].foreignAddress, '20');
    assert.equal(values('customer_addresses')[0][0], '19');
    assert.equal(values('customers')[1][0], '18');
    assert.equal(values('customers')[1][1], '2000-01-01 00:00:00.000');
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

test('admin overview runs all four unbound reads through the restricted adapter', async () => {
  const captured = [];
  const db = restrictedDb({
    async execute(sql, params) {
      captured.push(sql);
      assert.deepEqual(params, []);
      return [[{ index: captured.length }]];
    }
  }, [{ id: '1', email: 'admin@example.invalid' }]);
  const auth = () => {}, admin = () => {};
  let overview;
  const ignore = () => {};
  registerAdmin({
    get(path, ...stack) {
      if (path !== '/api/admin/overview') return;
      assert.deepEqual(stack.slice(0, -1), [auth, admin]);
      overview = stack.at(-1);
    },
    patch: ignore, put: ignore, delete: ignore
  }, db, auth, admin);

  let response;
  await overview({}, { json(data) { response = data; } });
  assert.deepEqual(response, {
    counts: { index: 1 }, plans: [{ index: 2 }], tenants: [{ index: 3 }], stores: [{ index: 4 }]
  });
  assert.equal(new Set(captured).size, 4);
  assert.match(captured[0], /FROM users\).*FROM tenant_memberships\)/);
  for (const sql of [...captured]) {
    await assert.rejects(db.execute(sql, ['1']), /Unexpected overview parameters/);
    await assert.rejects(db.execute(sql + ' LIMIT 1'), /Unexpected dashboard query/);
  }
  assert.equal(captured.length, 4);
});

test('login, identity and membership reads require exactly one matching fixture binding', async () => {
  const fixture = { id: '1', email: 'admin@example.invalid' };
  const calls = [];
  const db = restrictedDb({ async execute(sql, params) { calls.push([sql, params]); return [[]]; } }, [fixture]);
  for (const [sql, value] of [
    ['SELECT id, full_name AS fullName, email, password_hash AS passwordHash, platform_role AS platformRole, status FROM users WHERE email = ?', fixture.email],
    ['SELECT id, full_name AS fullName, email, platform_role AS platformRole, status FROM users WHERE id = ?', fixture.id],
    ['SELECT t.id, t.name, t.slug, t.status, m.role FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ? ORDER BY t.name, t.id', fixture.id]
  ]) {
    await db.execute(sql, [value]);
    assert.deepEqual(calls.at(-1), [sql, [value]]);
    for (const params of [[], [value, value], ['999'], ['unknown@example.invalid'], [undefined], value]) {
      await assert.rejects(db.execute(sql, params), /Unknown fixture/);
    }
    await assert.rejects(db.execute(sql + ' OR 1=1', [value]), /Unexpected dashboard query/);
  }
  assert.equal(calls.length, 3);
});

test('admin overview is GET-only during the logout transition', () => {
  const route = '/api/admin/overview';
  assert(!permitted('GET', route, false));
  assert(permitted('GET', route, true));
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) assert(!permitted(method, route, true));
  assert(!permitted('GET', route + '/other', true));
  assert(!permitted('GET', '/api/admin/users', true));
});

test('the exact four analytics statements pass the adapter with bound application dates', async () => {
  const calls = [];
  const db = restrictedDb({ async execute(sql, params) {
    // Migrations 018 and 020 are not part of this schema, so the reports read events and orders.
    if (/FROM (event_rollup|order_totals)_state/.test(sql)) throw Object.assign(Error('missing'), { code: 'ER_NO_SUCH_TABLE' });
    if (/FROM information_schema\.tables/.test(sql)) return [[]];
    calls.push(sql);
    assert.deepEqual(params.slice(-2), [query.from, query.to]);
    return [sql.includes('totalCustomers') ? [{ totalCustomers: '0' }] : []];
  } }, []);
  const handlers = [];
  registerAnalytics({ get(...args) { handlers.push(args.at(-1)); } }, db);
  for (const handler of handlers) await handler({ query }, { json() {} });
  assert.equal(new Set(calls).size, 4);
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
  for (const [method, path, status] of [
    ['POST', 'auth/logout', 503], ['GET', 'cart', 200],
    ['GET', 'customer/profile', 200], ['PATCH', 'customer/profile', 200],
    ['GET', 'customer/addresses', 200], ['POST', 'customer/addresses', 201],
    ['POST', 'customer/addresses', 201], ['PUT', 'customer/addresses/:id', 200],
    ['PUT', 'customer/addresses/:id/default', 200], ['DELETE', 'customer/addresses/:id', 204],
    ['DELETE', 'customer/addresses/:id', 404]
  ]) http.push({ method, route: '/api/' + path, status });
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
  const overview = { method: 'GET', route: '/api/admin/overview', status: 200 };
  verifyHttp([...http, overview], requests);
  assert.throws(() => verifyHttp([...http, { ...overview, status: 500 }], requests), assert.AssertionError);
  for (const path of ['/api/auth/logout', '/api/cart', '/api/customer/addresses/:id/default']) {
    assert.throws(() => verifyHttp(http.filter(row => row.route !== path), requests));
  }
  assert.throws(() => verifyHttp(http.map(row => row.route === '/api/auth/logout'
    ? { ...row, status: 204 } : row), requests));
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


test('integrated allowlist blocks checkout, cart writes, legacy routes and malformed IDs', () => {
  const path = '/api/customer/addresses/';
  assert(permitted('POST', '/api/auth/logout'));
  assert(permitted('GET', '/api/cart'));
  assert(permitted('PATCH', '/api/customer/profile'));
  assert(permitted('PUT', path + '9007199254740993/default'));
  assert(permitted('DELETE', path + '5'));
  assert(!permitted('DELETE', path + '5/default'));
  assert(!permitted('GET', '/api/admin/overview'));
  assert(permitted('GET', '/api/admin/overview', true));
  for (const value of ['0', '01', '-1', '1/', '1%2Fdefault', '18446744073709551616', '1/default/x']) {
    assert(!permitted('PUT', path + value));
  }
  for (const method of ['GET', 'POST', 'PATCH', 'PUT', 'DELETE']) {
    for (const route of ['/api/checkout', '/api/cart/items', '/api/customers/me', '/api/orders', '/api/payments']) {
      assert(!permitted(method, route, true));
    }
  }
});

test('savepoints never commit fixtures and outstanding leases cannot outlive rollback', async () => {
  const fake = fixture();
  const controls = [];
  const original = fake.conn.query;
  fake.conn.query = sql => sql.startsWith('SELECT') ? original() : controls.push(sql);
  let lease, db;
  await assert.rejects(fake.run(async (_, adapter) => {
    db = adapter;
    lease = await db.getConnection();
    await lease.beginTransaction();
    await assert.rejects(db.getConnection());
    await assert.rejects(lease.execute('COMMIT'));
    await assert.rejects(lease.execute('DELETE FROM customers'));
    await assert.rejects(lease.execute('DELETE FROM customer_addresses WHERE customer_id = CAST(? AS UNSIGNED) AND id = CAST(? AS UNSIGNED)', ['19', '20']));
  }), /Unverified account transaction/);
  await assert.rejects(lease.execute('DELETE FROM customer_addresses WHERE customer_id = CAST(? AS UNSIGNED) AND id = CAST(? AS UNSIGNED)', ['6', '20']), { name: 'AbortError' });
  await assert.rejects(db.getConnection(), { name: 'AbortError' });
  // The only other statement is a table private to this connection, which cannot commit the fixtures.
  assert.match(controls.shift(), /^CREATE TEMPORARY TABLE product_media \([^;]+\)$/);
  assert.deepEqual(controls, ['SAVEPOINT account_request']);
  assert.deepEqual(fake.cleanup, { rolledBack: true, allTablesEmpty: true });
});

// Invoke registered handlers directly. No application server, pool or Redis client.
function handlers(db, ...registrations) {
  const routes = new Map();
  const app = {};
  for (const method of ['get', 'post', 'patch', 'put', 'delete']) {
    app[method] = (path, ...stack) => routes.set(method + ' ' + path, stack.at(-1));
  }
  for (const register of registrations) register(app, db);
  return async (route, body, id) => {
    const req = { user: { id: '2', platformRole: 'customer' }, body,
      params: { addressId: id }, get: key => key === 'Idempotency-Key' ? 'fixture-key' : undefined };
    const res = { code: 200, status(code) { this.code = code; return this; },
      json(data) { this.data = data; }, end() {} };
    await routes.get(route)(req, res);
    return res;
  };
}

test('canonical profile, address and cart handler SQL matches exact fixture-scoped rules', async () => {
  const controls = [];
  const conn = {
    async query(sql) { controls.push(sql); },
    async execute(sql, params) {
      if (sql.includes('AS cartId')) return [[{ cartId: null, itemId: null }]];
      if (sql.includes('AS fullName')) return [[{ userId: '2', customerId: '6' }]];
      if (sql.includes('FROM customers WHERE')) return [[{ id: '6' }]];
      if (sql.includes('FROM users WHERE')) return [[{ id: '2' }]];
      if (sql.includes('is_default = 1 LIMIT') || params.includes('20')) return [[]];
      return [[{ id: '21', isDefault: 1 }]];
    }
  };
  const db = restrictedDb(conn, [{ id: '1' }, { id: '2', customerId: '6' }]);
  const request = handlers(db, registerCustomers, registerCustomerAddresses, registerCart);
  const body = { recipientName: 'Test', line1: 'Street', city: 'City', country: 'Country' };
  const item = '/api/customer/addresses/:addressId';
  for (const [route, payload, id, status] of [
    ['get /api/cart'], ['get /api/customer/profile'], ['get /api/customer/addresses'],
    ['patch /api/customer/profile', { phone: '12345' }],
    ['post /api/customer/addresses', body, undefined, 201],
    ['put ' + item, body, '21'], ['put ' + item + '/default', {}, '21'],
    ['delete ' + item, {}, '21', 204], ['delete ' + item, {}, '20', 404]
  ]) assert.equal((await request(route, payload, id)).code, status ?? 200);
  db.verifyReleased();
  assert.equal(controls.filter(sql => sql === 'SAVEPOINT account_request').length, 6);
  assert.equal(controls.filter(sql => sql === 'RELEASE SAVEPOINT account_request').length, 6);
  assert.equal(controls.filter(sql => sql === 'ROLLBACK TO SAVEPOINT account_request').length, 1);
  assert.equal(controls.length, 13);
});

test('checkout rejects foreign ownership and changed keys, replay returns before any payment or write', async () => {
  const body = { addressId: '20', paymentMethod: 'cash_on_delivery' };
  const digest = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  for (const [previous, status] of [[null, 404], [{ request_hash: 'different' }, 409],
    [{ request_hash: digest, response_json: { checkoutReference: 'fixture' } }, 200]]) {
    const log = [];
    const conn = {
      async query(sql) { assert.equal(sql, 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED'); log.push('isolation'); },
      async beginTransaction() { log.push('begin'); },
      async commit() { log.push('commit'); },
      async rollback() { log.push('rollback'); },
      release() { log.push('release'); },
      async execute(sql, params) {
        assert.match(sql, /^SELECT\s/i);
        if (sql.includes('FROM users')) return [[{ id: '2' }]];
        if (sql.includes('FROM customers')) return [[{ id: '6' }]];
        if (sql.includes('FROM carts')) return [[{ id: '9' }]];
        if (sql.includes('FROM checkout_requests')) {
          assert.deepEqual(params, ['6', 'fixture-key']);
          return [previous ? [previous] : []];
        }
        assert.match(sql, /FROM customer_addresses\s+WHERE id = \?\s+AND customer_id = \?\s+FOR SHARE/);
        assert.deepEqual(params, ['20', '6']);
        assert.equal(previous, null);
        log.push('ownership');
        return [[]];
      }
    };
    const reply = await handlers({ getConnection: async () => conn }, registerCheckout)('post /api/checkout', body);
    assert.equal(reply.code, status);
    if (status === 200) assert.deepEqual(reply.data, { checkoutReference: 'fixture', replayed: true });
    assert.deepEqual(log, ['isolation', 'begin', ...(previous ? [] : ['ownership']), status === 200 ? 'commit' : 'rollback', 'release']);
  }
});

test('account failure details exclude identifiers, login data, payloads and raw errors', () => {
  const marker = 'private-fixture';
  const report = failureDetails('account ownership', { password: marker, cookie: marker, headers: marker,
    observedPathname: '/account/' + marker, body: marker, token: marker }, Error(marker), {});
  assert.equal(report.observedPathname, 'other');
  assert(!JSON.stringify(report).includes(marker));
});

test('a missing control address fails the run even when cleanup succeeds', async () => {
  const fake = fixture();
  const execute = fake.conn.execute;
  fake.conn.execute = async (sql, params) => sql.startsWith('SELECT') ? [[]] : execute(sql, params);
  await assert.rejects(fake.run(async () => {}), /Control address changed/);
  assert.deepEqual(fake.cleanup, { rolledBack: true, allTablesEmpty: true });
});

function browserFixture() {
  return {
    checks: Array.from({ length: 16 }, (_, i) => 'B' + String(i + 1).padStart(2, '0')),
    screenshots: { size: 7 },
    errors: [{ kind: 'expected HTTP 404', phase: 'account ownership' }],
    samples: Object.fromEntries(['overview', 'events', 'trends'].map(key => [key, Array(10).fill(5)]))
  };
}

function browserFailure(input, cleanup = { rolledBack: true, allTablesEmpty: true }) {
  let step, details;
  try {
    finalBrowserChecks(input, (name, fields) => { step = name; details = fields; });
  } catch (error) {
    assert(error instanceof assert.AssertionError);
    return failureDetails(step, details, error, cleanup);
  }
  assert.fail('Expected a final browser assertion');
}

test('final checks retain all seven distinct markers and accept a single ownership 404', () => {
  const markers = [];
  const timing = finalBrowserChecks(browserFixture(), step => markers.push(step));
  assert.deepEqual(markers, [
    'browser error classification', 'browser scenario count', 'browser screenshot count',
    'browser ownership 404 count', 'browser overview timing', 'browser events timing', 'browser trends timing'
  ]);
  assert.equal(timing.trends.p95, 5);
});

test('unexpected browser errors retain only the category and observation phase', () => {
  for (const kind of ['blocked external request', 'uncaught page error',
    safeError('Content Security Policy violation'), safeError('Failed to load resource: net::ERR_FAILED'),
    safeError('private console text')]) {
    const input = browserFixture();
    input.errors.push({ kind, phase: 'B14 API responses' });
    const result = browserFailure(input);
    assert.equal(result.operation, 'browser error classification');
    assert.equal(result.category, 'assertion');
    assert.equal(result.scenario, 'B14');
    assert.equal(result.errorPhase, 'B14 API responses');
    assert.equal(result.browserError, kind);
    assert.equal(result.unexpectedCount, 1);
    assert.equal(result.http404Count, 1);
  }
  const input = browserFixture();
  input.errors.push({ kind: safeError('Failed to load resource: the server responded with a status of 500 private'),
    phase: 'account edit' });
  const result = browserFailure(input);
  assert.equal(result.httpStatus, 500);
  assert.equal(result.errorPhase, 'account edit');
  assert(!JSON.stringify(result).includes('private'));
});

test('a second 404 still fails and identifies the phase of the excess response', () => {
  const input = browserFixture();
  input.errors.push({ kind: 'expected HTTP 404', phase: 'checkout navigation' });
  const result = browserFailure(input);
  assert.equal(result.operation, 'browser ownership 404 count');
  assert.equal(result.errorPhase, 'checkout navigation');
  assert.equal(result.httpStatus, 404);
  assert.equal(result.http404Count, 2);
});

test('missing scenarios and incorrect screenshot counts fail independently', () => {
  const input = browserFixture();
  input.checks[4] = 'unknown';
  const result = browserFailure(input);
  assert.equal(result.operation, 'browser scenario count');
  assert.deepEqual(result.missingScenarios, ['B05']);
  const other = browserFixture();
  other.screenshots.size = 6;
  const incomplete = browserFailure(other);
  assert.equal(incomplete.operation, 'browser screenshot count');
  assert.equal(incomplete.screenshotCount, 6);
});

test('timing failures identify the endpoint, count and first invalid one-based sample', () => {
  for (const key of ['overview', 'events', 'trends']) {
    for (const value of [NaN, Infinity, -1]) {
      const input = browserFixture();
      input.samples[key][3] = value;
      const result = browserFailure(input);
      assert.equal(result.operation, 'browser ' + key + ' timing');
      assert.equal(result.sampleCount, 10);
      assert.equal(result.invalidSample, 4);
    }
    const short = browserFixture();
    short.samples[key].pop();
    const result = browserFailure(short);
    assert.equal(result.operation, 'browser ' + key + ' timing');
    assert.equal(result.sampleCount, 9);
    assert.equal(result.invalidSample, undefined);
  }
});

test('final diagnostics bound counts, redact untrusted values and preserve independent cleanup flags', () => {
  const secret = 'private-marker';
  for (const rolledBack of [true, false]) {
    for (const allTablesEmpty of [true, false]) {
      const result = failureDetails('browser error classification', {
        unexpectedCount: 10000, sampleCount: -1, http404Count: Infinity,
        browserError: secret, errorPhase: 'https://example.invalid/' + secret,
        missingScenarios: ['B01', 'B17', secret], password: secret, cookie: secret,
        authorization: secret, body: secret, sessionStorage: secret
      }, Object.assign(Error(secret), { code: 'ERR_ASSERTION' }), { rolledBack, allTablesEmpty });
      assert.deepEqual(result, { scenario: undefined, operation: 'browser error classification',
        category: 'assertion', rolledBack, allTablesEmpty, unexpectedCount: 999, missingScenarios: ['B01'] });
    }
  }
});
