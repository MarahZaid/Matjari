// Imported only by the disposable environment. No pool, DB configuration or standalone entry point.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { prepareBrowser, exerciseDashboard } from '../../web/tests/analytics.integration.browser.mjs';

const database = 'matjari_feature4_bench';
const start = '2026-02-01';
const offset = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
const columns = {
  tenants: 'name, slug',
  users: 'full_name, email, password_hash, platform_role, status',
  stores: 'tenant_id, name, slug, currency',
  customers: 'user_id, created_at',
  orders: 'checkout_reference, tenant_id, store_id, customer_id, status, payment_status, currency, subtotal, shipping_amount, total_amount, placed_at',
  events: 'tenant_id, store_id, customer_id, event_type, event_time'
};
async function seed(conn) {
  // The only write operation. Table names and column lists are internal constants.
  async function insert(table, ...values) {
    assert(Object.hasOwn(columns, table), 'Unexpected table');
    const sql = `INSERT INTO ${database}.${table} (${columns[table]}) VALUES (${values.map(() => '?').join(', ')})`;
    const [result] = await conn.execute(sql, values);
    const id = String(result.insertId);
    assert(/^[1-9]\d*$/.test(id), 'Invalid insert ID');
    assert(result.affectedRows === 1 && !result.warningStatus, 'Unexpected insert result');
    return id;
  }

  const tag = 'f4-' + randomUUID();
  const accounts = [];
  for (const role of ['platform_admin', 'customer']) {
    const email = role + '-' + tag + '@example.invalid';
    const password = randomBytes(24).toString('hex');
    const id = await insert('users', 'Analytics fixture', email, await bcrypt.hash(password, 12), role, 'active');
    accounts.push({ id, email, password });
  }
  const tenant = await insert('tenants', 'Analytics fixture', tag);
  const stores = {};
  for (const currency of ['USD', 'ILS']) {
    stores[currency] = await insert('stores', tenant, 'Fixture ' + currency, tag + '-' + currency.toLowerCase(), currency);
  }
  const first = start + ' 00:00:00.000';
  const last = offset(start, 4) + ' 23:59:59.999';
  const customer = await insert('customers', accounts[1].id, first);
  for (const [status, currency, amount, time] of [
    ['delivered', 'USD', '100.00', first], ['pending', 'USD', '25.50', first],
    ['cancelled', 'USD', '999.00', first], ['confirmed', 'ILS', '200.00', last],
    ['shipped', 'ILS', '50.75', last]
  ]) {
    await insert('orders', randomUUID(), tenant, stores[currency], customer, status,
      status === 'delivered' ? 'paid' : 'unpaid', currency, amount, '0.00', amount, time);
  }
  const middle = offset(start, 2) + ' 12:00:00.000';
  for (const [type, time] of [['product_view', first], ['add_to_cart', first],
    ['product_view', middle], ['product_view', middle], ['add_to_cart', middle], ['purchase', last]]) {
    await insert('events', tenant, stores.USD, customer, type, time);
  }
  return accounts;
}

// Only exact application SELECT shapes used by this test are accepted.
const bounds = ' >= ? AND ';
const range = column => column + bounds + column + ' < DATE_ADD(?, INTERVAL 1 DAY)';
const reads = new Set([
  'SELECT id, full_name AS fullName, email, password_hash AS passwordHash, platform_role AS platformRole, status FROM users WHERE email = ?',
  'SELECT id, full_name AS fullName, email, platform_role AS platformRole, status FROM users WHERE id = ?',
  'SELECT t.id, t.name, t.slug, t.status, m.role FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ? ORDER BY t.name, t.id',
  'SELECT COUNT(*) AS totalCustomers FROM customers WHERE ' + range('created_at'),
  'SELECT status, COUNT(*) AS count FROM orders WHERE ' + range('placed_at') + ' GROUP BY status ORDER BY status',
  'SELECT currency, CAST(SUM(total_amount) AS CHAR) AS totalSales FROM orders WHERE status <> ? AND ' + range('placed_at') + ' GROUP BY currency ORDER BY currency',
  'SELECT event_type AS eventType, COUNT(*) AS count FROM events WHERE ' + range('event_time') + ' GROUP BY event_type ORDER BY event_type',
  "SELECT DATE_FORMAT(event_time, '%Y-%m-%d') AS eventDate, COUNT(*) AS count FROM events WHERE " + range('event_time') + ' GROUP BY eventDate ORDER BY eventDate ASC'
]);

// PublicStoresProvider requests the real directory during navigation. Migration
// 001 needs the app's missing-category fallback, including its original error code.
const fields = 's.id, s.tenant_id AS tenantId, s.name, s.slug, s.description, s.currency, s.status, s.created_at AS createdAt';
const filter = "WHERE s.status = 'active' AND t.status = 'active' ORDER BY s.name, s.id";
const stores = 'FROM stores s JOIN tenants t ON t.id = s.tenant_id';
const categories = `SELECT ${fields} , s.store_category_id AS categoryId, sc.name AS category, sc.slug AS categorySlug ${stores} LEFT JOIN store_categories sc ON sc.id=s.store_category_id ${filter}`;
reads.add(categories);
reads.add(`SELECT ${fields} ${stores} ${filter}`);

export function restrictedDb(conn, accounts) {
  return {
    async execute(sql, params = []) {
      const query = sql.trim().replace(/\s+/g, ' ');
      assert(reads.has(query), 'Unexpected dashboard query');
      if (query.includes('FROM users WHERE email')) {
        assert(accounts.some(a => a.email === params[0]), 'Unknown fixture');
      } else if (/FROM (users|tenant_memberships)/.test(query)) {
        assert(accounts.some(a => a.id === params[0]), 'Unknown fixture');
      }
      try {
        return await conn.execute(query, params);
      } catch (error) {
        const safe = Error('Dashboard query failed');
        if (query === categories && ['ER_BAD_FIELD_ERROR', 'ER_NO_SUCH_TABLE'].includes(error.code)) {
          safe.code = error.code;
        }
        throw safe;
      }
    }
  };
}

export async function withFixtures(conn, paths, verifyEmpty, work, cleanup = {}) {
  cleanup.rolledBack = false;
  cleanup.allTablesEmpty = false;
  const [[info]] = await conn.query(`SELECT DATABASE() AS db, VERSION() AS version, @@socket AS sock, @@pid_file AS pid,
    @@datadir AS dataDir, @@skip_networking AS isolated, @@local_infile AS localFiles,
    @@secure_file_priv AS imports, @@foreign_key_checks AS fk`);
  assert.equal(info.db, database);
  assert.equal(info.sock, paths.socket);
  assert.equal(info.pid, paths.pid);
  assert.equal(resolve(info.dataDir), paths.data);
  assert.equal(Number(info.isolated), 1);
  assert.equal(Number(info.localFiles), 0);
  assert.equal(Number(info.fk), 1);
  assert(info.imports === null || info.imports === 'NULL');
  await verifyEmpty();
  try {
    await conn.beginTransaction();
    const accounts = await seed(conn);
    return await work(accounts, restrictedDb(conn, accounts), info.version);
  } finally {
    try {
      await conn.rollback();
      cleanup.rolledBack = true;
    } finally {
      await verifyEmpty();
      cleanup.allTablesEmpty = true;
    }
  }
}

const apiPaths = new Set(['/api/auth/me', '/api/stores',
  ...['overview', 'events', 'trends'].map(key => '/api/admin/analytics/' + key)]);
export function permitted(method, path) {
  return (method === 'POST' && path === '/api/auth/login') || (method === 'GET' && apiPaths.has(path));
}

export function loopback(address) {
  assert(address?.address === '127.0.0.1' && Number.isInteger(address.port) && address.port > 0 && address.port <= 65535);
  return 'http://127.0.0.1:' + address.port;
}

export function verifyHttp(http, requests) {
  const count = (route, status) => http.filter(row => row.route === route && row.status === status).length;
  assert.equal(count('/api/auth/login', 200), 2);
  assert(count('/api/auth/me', 200) >= 2);
  assert(count('/api/stores', 200) > 0);
  for (const route of apiPaths) {
    if (!route.startsWith('/api/admin/')) continue;
    assert.equal(count(route, 401), 1);
    assert.equal(count(route, 403), 1);
    const section = requests.filter(row => row.key === route.split('/').at(-1));
    assert.equal(section.filter(row => row.phase === 'sample' && row.status === 200).length, 10);
    assert.equal(section.filter(row => row.injected).length, route.endsWith('/events') ? 1 : 0);
    assert.equal(count(route, 200), section.filter(row => !row.injected).length);
  }
  assert(http.every(row => [200, 401, 403].includes(row.status)));
}

async function serve(prepared, accounts, db, interrupt, progress) {
  const app = createApp({ db, jwtSecret: randomBytes(32).toString('hex') });
  const nonce = randomUUID();
  const http = [];
  let origin;
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'");
    if (!origin || req.headers.host !== origin.slice(7) || req.headers['x-dashboard-run'] !== nonce) {
      return res.writeHead(403).end();
    }
    const path = req.url.split('?')[0];
    if (path.startsWith('/dashboard-test/')) {
      const route = path.slice('/dashboard-test'.length);
      if (!permitted(req.method, route)) return res.writeHead(404).end();
      req.url = req.url.slice('/dashboard-test'.length);
      const before = performance.now();
      res.once('finish', () => http.push({ route, status: res.statusCode, elapsedMs: performance.now() - before }));
      return app(req, res);
    }
    const asset = prepared.assets.get(path);
    if (!asset || req.method !== 'GET') return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': asset.type }).end(asset.body);
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 120000);
  const watch = setInterval(() => {
    try { interrupt(); } catch { controller.abort(); }
  }, 250);
  try {
    server.listen({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening', { signal: controller.signal });
    origin = loopback(server.address());
    const report = await exerciseDashboard(prepared.chromium, origin, nonce, accounts, controller.signal, progress);
    controller.signal.throwIfAborted();
    progress('HTTP receipts');
    verifyHttp(http, report.requests);
    return { ...report, http, fixtureRows: 17, completedAt: new Date().toISOString() };
  } finally {
    clearTimeout(deadline);
    clearInterval(watch);
    if (server.listening) {
      const closed = once(server, 'close', { signal: AbortSignal.timeout(5000) });
      server.close();
      server.closeAllConnections();
      await closed;
    }
  }
}

const operations = new Set([
  'fixtures', 'loopback initialization', 'database deadline', 'rollback verification',
  'default', 'loading', 'filtered', 'single', 'empty', 'maximum', 'partial', 'retry', 'warmup', 'sample',
  'B16 account menu click', 'B16 sign-out click', 'B16 login navigation', 'B16 login form',
  'B16 session clearing', 'B16 dashboard absent', 'B16 direct navigation', 'B16 protected redirect',
  'B13 session state', 'B13 API responses', 'B14 customer authorization', 'B14 session state',
  'B14 API responses', 'browser checks', 'HTTP receipts'
]);

// Project only known values. Raw Playwright and driver exceptions may contain credentials.
export function failureDetails(step, details, error, cleanup) {
  const marker = operations.has(step) ? step : 'unknown';
  const scenario = marker.match(/^B\d{2} /)?.[0].trim();
  const result = {
    scenario, operation: scenario ? marker.slice(4) : marker,
    category: error?.name === 'TimeoutError' || marker === 'database deadline' ? 'timeout'
      : error?.code === 'ERR_ASSERTION' ? 'assertion' : 'operation failed',
    rolledBack: cleanup.rolledBack === true, allTablesEmpty: cleanup.allTablesEmpty === true
  };
  for (const key of ['expectedPathname', 'observedPathname']) {
    if (Object.hasOwn(details, key)) {
      result[key] = ['/login', '/admin/analytics', '/products', '/'].includes(details[key]) ? details[key] : 'other';
    }
  }
  if (typeof details.tokenPresent === 'boolean') result.tokenPresent = details.tokenPresent;
  for (const key of ['expectedStatuses', 'observedStatuses']) {
    const codes = details[key];
    if (Array.isArray(codes) && codes.length === 3 && codes.every(n => Number.isInteger(n) && n >= 100 && n <= 599)) {
      result[key] = codes;
    }
  }
  return result;
}

export async function preflight() {
  const prepared = await prepareBrowser();
  return {
    async run(conn, paths, interrupt, verifyEmpty) {
      let step = 'fixtures', details = {};
      const cleanup = {};
      function progress(operation, fields = {}) {
        step = operation;
        details = fields;
      }
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          progress('database deadline');
          conn.destroy();
          reject(Error('Deadline'));
        }, 165000);
      });
      try {
        const work = withFixtures(conn, paths, verifyEmpty, async (accounts, db, version) => {
          progress('loopback initialization');
          const result = await serve(prepared, accounts, db, interrupt, progress);
          progress('rollback verification');
          return { ...result, mysqlVersion: version, nodeVersion: process.version };
        }, cleanup);
        const result = await Promise.race([work, timeout]);
        assert(cleanup.rolledBack && cleanup.allTablesEmpty);
        return { ...result, cleanup };
      } catch (error) {
        throw Error('Dashboard failed. No pass recorded. ' +
          JSON.stringify(failureDetails(step, details, error, cleanup)));
      } finally {
        clearTimeout(timer);
      }
    }
  };
}

// The runner calls this only after its owned server has exited and the workspace is removed.
export async function saveEvidence({ screenshots, ...report }) {
  const root = resolve(import.meta.dirname, '../../../docs/db102/feature4/evidence');
  assert.equal(await realpath(root), root);
  const folder = join(root, 'dashboard-' + randomUUID());
  await mkdir(folder, { mode: 0o700 });
  const options = { flag: 'wx', mode: 0o600 };
  for (const [name, png] of screenshots) {
    assert(/^dashboard-[a-z-]+\.png$/.test(name));
    await writeFile(join(folder, name), png, options);
  }
  const cleanup = { ...report.cleanup, browserClosed: true, httpClosed: true, emptyTables: 17, serverCleanedUp: true };
  await writeFile(join(folder, 'report.json'), JSON.stringify({ ...report, cleanup }, null, 2) + '\n', options);
  console.log('Verified dashboard evidence:', folder);
}
