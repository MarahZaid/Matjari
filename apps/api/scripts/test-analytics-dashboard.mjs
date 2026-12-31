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
  customer_addresses: 'customer_id, recipient_name, line1, city, country, is_default',
  orders: 'checkout_reference, tenant_id, store_id, customer_id, status, payment_status, currency, subtotal, shipping_amount, total_amount, placed_at',
  events: 'tenant_id, store_id, customer_id, event_type, event_time'
};
async function seed(conn) {
  // Seed only the verified disposable transaction. Table names and column lists are internal constants.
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
  // A separate owner outside all dashboard windows for a real cross-owner denial.
  const otherUser = await insert('users', 'Control', 'control-' + tag + '@example.invalid',
    await bcrypt.hash(randomBytes(24).toString('hex'), 12), 'customer', 'active');
  const other = await insert('customers', otherUser, '2000-01-01 00:00:00.000');
  accounts[1].customerId = customer;
  accounts[1].foreignOwner = other;
  accounts[1].foreignAddress = await insert('customer_addresses', other, 'Control', 'Private', 'City', 'Country', 1);
  return accounts;
}

// Only exact application SELECT shapes used by this test are accepted.
const bounds = ' >= ? AND ';
const range = column => column + bounds + column + ' < DATE_ADD(?, INTERVAL 1 DAY)';
// GuestOnly may mount the admin landing page during logout.
const adminOverviewReads = new Set([
  "SELECT (SELECT COUNT(*) FROM tenants) AS tenants, (SELECT COUNT(*) FROM tenants WHERE status='active') AS activeTenants, (SELECT COUNT(*) FROM tenants WHERE status='suspended') AS suspendedTenants, (SELECT COUNT(*) FROM stores) AS stores, (SELECT COUNT(*) FROM stores WHERE status='active') AS activeStores, (SELECT COUNT(*) FROM stores WHERE status='suspended') AS suspendedStores, (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM tenant_memberships) AS memberships, (SELECT COUNT(*) FROM tenant_memberships WHERE role='owner') AS owners, (SELECT COUNT(*) FROM tenant_memberships WHERE role='seller') AS sellers",
  "SELECT plan, COUNT(*) AS total FROM tenants GROUP BY plan",
  "SELECT id, name, plan, status, created_at AS createdAt FROM tenants ORDER BY created_at DESC, id DESC LIMIT 5",
  "SELECT s.id, s.name, s.status, s.created_at AS createdAt, t.name AS tenantName FROM stores s JOIN tenants t ON t.id=s.tenant_id ORDER BY s.created_at DESC, s.id DESC LIMIT 5"
]);

// Classify by full statement. Overview subqueries also read users and memberships.
const fixtureReads = new Map([
  ['SELECT id, full_name AS fullName, email, password_hash AS passwordHash, platform_role AS platformRole, status FROM users WHERE email = ?', 'email'],
  ['SELECT id, full_name AS fullName, email, platform_role AS platformRole, status FROM users WHERE id = ?', 'id'],
  ['SELECT t.id, t.name, t.slug, t.status, m.role FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ? ORDER BY t.name, t.id', 'id']
]);
// Migrations 018 and 020 are not part of this schema: the API asks for the daily totals and then reads events and orders.
const dailyTotals = "SELECT DATE_FORMAT(sealed_through, '%Y-%m-%d') AS sealed FROM event_rollup_state WHERE id = 1";
const orderTotals = "SELECT id FROM order_totals_state WHERE id = 1 AND fingerprint = order_totals_guard()";
const orderTotalsPresent = "SELECT 1 AS present FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'order_totals_state'";
const reads = new Set([
  ...adminOverviewReads,
  ...fixtureReads.keys(),
  'SELECT COUNT(*) AS totalCustomers FROM customers WHERE ' + range('created_at'),
  "WITH cells AS (SELECT status, currency, status + 0 AS position, COUNT(*) AS n, SUM(total_amount) AS amount FROM orders WHERE " + range('placed_at') + " GROUP BY status, currency) SELECT 'status' AS part, position, status AS name, SUM(n) AS n, NULL AS amount FROM cells GROUP BY position, status UNION ALL SELECT 'currency', 99, currency, NULL, CAST(SUM(amount) AS CHAR) FROM cells WHERE status <> 'cancelled' GROUP BY currency ORDER BY position, name",
  'SELECT event_type AS eventType, COUNT(*) AS count FROM events WHERE ' + range('event_time') + ' GROUP BY event_type ORDER BY event_type',
  'SELECT CAST(day AS CHAR) AS eventDate, count FROM ( SELECT DATE(event_time) AS day, COUNT(*) AS count FROM events WHERE ' + range('event_time') + ' GROUP BY day) daily ORDER BY day ASC',
  dailyTotals,
  orderTotalsPresent,
  orderTotals
]);

// PublicStoresProvider requests the real directory during navigation. Migration
// 001 needs the app's missing-category fallback, including its original error code.
const fields = 's.id, s.tenant_id AS tenantId, s.name, s.slug, s.description, s.currency, s.status, s.created_at AS createdAt';
const filter = "WHERE s.status = 'active' AND t.status = 'active' ORDER BY s.name, s.id";
const stores = 'FROM stores s JOIN tenants t ON t.id = s.tenant_id';
const categories = `SELECT ${fields} , s.store_category_id AS categoryId, sc.name AS category, sc.slug AS categorySlug ${stores} LEFT JOIN store_categories sc ON sc.id=s.store_category_id ${filter}`;
reads.add(categories);
// The same reads with hasCover. store_media is not part of migration 001 either.
const hasCover = ', EXISTS (SELECT 1 FROM store_media sm WHERE sm.tenant_id = s.tenant_id AND sm.store_id = s.id) AS hasCover';
const covers = categories.replace(' AS categorySlug', match => match + hasCover);
const coversOnly = `SELECT ${fields} ${hasCover} ${stores} ${filter}`;
reads.add(covers); reads.add(coversOnly);
const categoryList = 'SELECT id, name, slug FROM store_categories ORDER BY name, id';
reads.add(categoryList);
reads.add(`SELECT ${fields} ${stores} ${filter}`);

// Frozen SQL shapes from customers.js, customer-addresses.js and cart.js.
// Never derive permissions from runtime source. The index binds the owner parameter.
const accountReads = new Set([
  "SELECT CAST(u.id AS CHAR) AS userId, CAST(c.id AS CHAR) AS customerId, u.full_name AS fullName, u.email, c.phone FROM users u LEFT JOIN customers c ON c.user_id = u.id WHERE u.id = CAST(? AS UNSIGNED) AND u.status = 'active' AND u.platform_role = 'customer'",
  "SELECT CAST(a.id AS CHAR) AS id, a.label, a.recipient_name AS recipientName, a.line1, a.line2, a.city, a.country, a.postal_code AS postalCode, a.is_default AS isDefault FROM customer_addresses a JOIN customers c ON c.id = a.customer_id JOIN users u ON u.id = c.user_id WHERE u.id = CAST(? AS UNSIGNED) AND u.status = 'active' AND u.platform_role = 'customer' ORDER BY a.is_default DESC, a.id ASC",
  "SELECT CAST(ca.id AS CHAR) AS cartId, CAST(ci.id AS CHAR) AS itemId, CAST(ci.product_id AS CHAR) AS productId, CAST(ci.tenant_id AS CHAR) AS tenantId, CAST(ci.store_id AS CHAR) AS storeId, ci.quantity, p.name, p.sku, CAST(p.price AS CHAR) AS price, p.currency, p.active AS productActive, s.name AS storeName, s.slug AS storeSlug, s.status AS storeStatus, t.status AS tenantStatus, i.quantity_on_hand AS quantityOnHand, i.reserved_quantity AS reservedQuantity, (SELECT CONCAT(m.id, ':', LEFT(DATE_FORMAT(m.updated_at, '%Y%m%d%H%i%s%f'), 17)) FROM product_media m WHERE m.tenant_id = ci.tenant_id AND m.store_id = ci.store_id AND m.product_id = ci.product_id ORDER BY m.position LIMIT 1) AS primaryImageKey FROM users u LEFT JOIN customers c ON c.user_id = u.id LEFT JOIN carts ca ON ca.customer_id = c.id LEFT JOIN cart_items ci ON ci.cart_id = ca.id LEFT JOIN products p ON p.tenant_id = ci.tenant_id AND p.store_id = ci.store_id AND p.id = ci.product_id LEFT JOIN stores s ON s.tenant_id = ci.tenant_id AND s.id = ci.store_id LEFT JOIN tenants t ON t.id = ci.tenant_id LEFT JOIN inventory i ON i.tenant_id = ci.tenant_id AND i.store_id = ci.store_id AND i.product_id = ci.product_id WHERE u.id = CAST(? AS UNSIGNED) AND u.status = 'active' AND u.platform_role = 'customer' ORDER BY ci.id ASC"
]);
const accountStatements = new Map([
  ["SELECT CAST(u.id AS CHAR) AS userId, CAST(c.id AS CHAR) AS customerId, u.full_name AS fullName, u.email, c.phone FROM users u LEFT JOIN customers c ON c.user_id = u.id WHERE u.id = CAST(? AS UNSIGNED) AND u.status = 'active' AND u.platform_role = 'customer'", ['id', 0]],
  ["INSERT INTO customers (user_id, phone) VALUES (CAST(? AS UNSIGNED), ?) ON DUPLICATE KEY UPDATE phone = ?", ['id', 0]],
  ["SELECT id FROM users WHERE id = CAST(? AS UNSIGNED) AND status = 'active' AND platform_role = 'customer' FOR UPDATE", ['id', 0]],
  ["INSERT INTO customers (user_id) VALUES (CAST(? AS UNSIGNED)) ON DUPLICATE KEY UPDATE user_id = user_id", ['id', 0]],
  ["SELECT CAST(id AS CHAR) AS id FROM customers WHERE user_id = CAST(? AS UNSIGNED) FOR UPDATE", ['id', 0]],
  ["SELECT CAST(id AS CHAR) AS id, label, recipient_name AS recipientName, line1, line2, city, country, postal_code AS postalCode, is_default AS isDefault FROM customer_addresses WHERE customer_id = CAST(? AS UNSIGNED) AND id = CAST(? AS UNSIGNED) FOR UPDATE", ['customerId', 0]],
  ["SELECT id FROM customer_addresses WHERE customer_id = CAST(? AS UNSIGNED) AND is_default = 1 LIMIT 1", ['customerId', 0]],
  ["INSERT INTO customer_addresses ( customer_id, label, recipient_name, line1, line2, city, country, postal_code, is_default ) VALUES ( CAST(? AS UNSIGNED), ?, ?, ?, ?, ?, ?, ?, ? )", ['customerId', 0]],
  ["SELECT CAST(id AS CHAR) AS id, label, recipient_name AS recipientName, line1, line2, city, country, postal_code AS postalCode, is_default AS isDefault FROM customer_addresses WHERE customer_id = CAST(? AS UNSIGNED) AND id = LAST_INSERT_ID()", ['customerId', 0]],
  ["UPDATE customer_addresses SET label = ?, recipient_name = ?, line1 = ?, line2 = ?, city = ?, country = ?, postal_code = ? WHERE customer_id = CAST(? AS UNSIGNED) AND id = CAST(? AS UNSIGNED)", ['customerId', 7]],
  ["UPDATE customer_addresses SET is_default = CASE WHEN id = CAST(? AS UNSIGNED) THEN 1 ELSE 0 END WHERE customer_id = CAST(? AS UNSIGNED)", ['customerId', 1]],
  ["DELETE FROM customer_addresses WHERE customer_id = CAST(? AS UNSIGNED) AND id = CAST(? AS UNSIGNED)", ['customerId', 0]],
  ["UPDATE customer_addresses SET is_default = 1 WHERE customer_id = CAST(? AS UNSIGNED) ORDER BY id ASC LIMIT 1", ['customerId', 0]]
]);

// The application must never commit the enclosing fixture transaction. Only one
// writer may lease a savepoint at a time. A failed savepoint poisons the run.
function accountTransactions(conn, customer, signal) {
  let leased = false, failed = false;
  return {
    async getConnection() {
      signal.throwIfAborted();
      assert(customer?.customerId && !leased && !failed, 'Account connection unavailable');
      leased = true;
      let state = 'new';
      async function control(sql) {
        try {
          signal.throwIfAborted();
          await conn.query(sql);
        } catch {
          failed = true;
          throw Error('Fixture savepoint failed');
        }
      }
      return {
        async beginTransaction() {
          assert.equal(state, 'new');
          await control('SAVEPOINT account_request');
          state = 'active';
        },
        async execute(sql, params = []) {
          signal.throwIfAborted();
          assert.equal(state, 'active');
          const query = sql.trim().replace(/\s+/g, ' ');
          const rule = accountStatements.get(query);
          assert(rule && params.length === query.split('?').length - 1, 'Unexpected account statement');
          assert(params[rule[1]] === customer[rule[0]], 'Unexpected account owner');
          try {
            return await conn.execute(query, params);
          } catch {
            failed = true;
            throw Error('Account statement failed');
          }
        },
        async commit() {
          assert.equal(state, 'active');
          assert(!failed);
          await control('RELEASE SAVEPOINT account_request');
          state = 'done';
        },
        async rollback() {
          assert.equal(state, 'active');
          await control('ROLLBACK TO SAVEPOINT account_request');
          await control('RELEASE SAVEPOINT account_request');
          state = 'done';
        },
        release() {
          if (state !== 'done') failed = true;
          state = 'released';
          leased = false;
        }
      };
    },
    verifyReleased() {
      assert(!leased && !failed, 'Unverified account transaction');
    }
  };
}

export function restrictedDb(conn, accounts, signal = new AbortController().signal) {
  return {
    ...accountTransactions(conn, accounts[1], signal),
    async execute(sql, params = []) {
      signal.throwIfAborted();
      const query = sql.trim().replace(/\s+/g, ' ');
      if (accountReads.has(query)) {
        assert(accounts[1] && params.length === 1 && params[0] === accounts[1].id, 'Unknown account reader');
      } else if (!reads.has(query)) {
        throw Error('Unexpected dashboard query');
      } else if (adminOverviewReads.has(query)) {
        assert(Array.isArray(params) && params.length === 0, 'Unexpected overview parameters');
      } else if (fixtureReads.has(query)) {
        const field = fixtureReads.get(query);
        assert(Array.isArray(params) && params.length === 1 && typeof params[0] === 'string' &&
          accounts.some(account => account[field] === params[0]), 'Unknown fixture');
      }
      try {
        return await conn.execute(query, params);
      } catch (error) {
        const safe = Error('Dashboard query failed');
        if ([categories, covers, coversOnly, categoryList, dailyTotals, orderTotals].includes(query) && ['ER_BAD_FIELD_ERROR', 'ER_NO_SUCH_TABLE'].includes(error.code)) {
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
  // The cart reads product images (migration 005), which the migration 001 schema of this lab lacks.
  // A temporary table exists for this connection only and does not end or join a transaction.
  await conn.query(`CREATE TEMPORARY TABLE product_media (id BIGINT UNSIGNED PRIMARY KEY, tenant_id BIGINT UNSIGNED NOT NULL,
    store_id BIGINT UNSIGNED NOT NULL, product_id BIGINT UNSIGNED NOT NULL, position TINYINT UNSIGNED NOT NULL, updated_at DATETIME(3) NOT NULL)`);
  const lifetime = new AbortController();
  try {
    await conn.beginTransaction();
    const accounts = await seed(conn);
    const db = restrictedDb(conn, accounts, lifetime.signal);
    const report = await work(accounts, db, info.version);
    db.verifyReleased();
    const control = accounts[1];
    const [rows] = await conn.execute(
      "SELECT id FROM customer_addresses WHERE id = ? AND customer_id = ? AND recipient_name = 'Control' AND is_default = 1",
      [control.foreignAddress, control.foreignOwner]
    );
    assert(rows.length === 1 && String(rows[0].id) === control.foreignAddress, 'Control address changed');
    return report;
  } finally {
    lifetime.abort();
    try {
      await conn.rollback();
      cleanup.rolledBack = true;
    } finally {
      await verifyEmpty();
      cleanup.allTablesEmpty = true;
    }
  }
}

const apiPaths = new Set(['/api/auth/me', '/api/stores', '/api/store-categories', '/api/cart', '/api/customer/profile', '/api/customer/addresses',
  ...['overview', 'events', 'trends'].map(key => '/api/admin/analytics/' + key)]);
export function permitted(method, path, loggingOut = false) {
  if (method === 'GET' && loggingOut && path === '/api/admin/overview') return true;
  if (method === 'GET') return apiPaths.has(path);
  if (method === 'POST') return ['/api/auth/login', '/api/auth/logout', '/api/customer/addresses'].includes(path);
  if (method === 'PATCH') return path === '/api/customer/profile';
  const item = /^\/api\/customer\/addresses\/([1-9]\d{0,19})(\/default)?$/.exec(path);
  return Boolean(item && BigInt(item[1]) <= 18446744073709551615n &&
    (method === 'PUT' || (method === 'DELETE' && !item[2])));
}

export function loopback(address) {
  assert(address?.address === '127.0.0.1' && Number.isInteger(address.port) && address.port > 0 && address.port <= 65535);
  return 'http://127.0.0.1:' + address.port;
}

export function verifyHttp(http, requests) {
  const count = (route, status) => http.filter(row => row.route === route && row.status === status).length;
  assert.equal(count('/api/auth/login', 200), 2);
  assert(count('/api/auth/me', 200) >= 2);
  for (const route of apiPaths) {
    if (!route.startsWith('/api/admin/')) continue;
    assert.equal(count(route, 401), 1);
    assert.equal(count(route, 403), 1);
    const section = requests.filter(row => row.key === route.split('/').at(-1));
    assert.equal(section.filter(row => row.phase === 'sample' && row.status === 200).length, 10);
    assert.equal(section.filter(row => row.injected).length, route.endsWith('/events') ? 1 : 0);
    assert.equal(count(route, 200), section.filter(row => !row.injected).length);
  }
  const required = [
    ['POST', '/api/auth/logout', 503, 1], ['GET', '/api/cart', 200],
    ['GET', '/api/customer/profile', 200], ['PATCH', '/api/customer/profile', 200, 1],
    ['GET', '/api/customer/addresses', 200], ['POST', '/api/customer/addresses', 201, 2],
    ['PUT', '/api/customer/addresses/:id', 200, 1], ['PUT', '/api/customer/addresses/:id/default', 200, 1],
    ['DELETE', '/api/customer/addresses/:id', 204, 1], ['DELETE', '/api/customer/addresses/:id', 404, 1]
  ];
  const remaining = new Set(http);
  for (const [method, route, status, exact] of required) {
    const matches = http.filter(row => row.method === method && row.route === route && row.status === status);
    assert(exact ? matches.length === exact : matches.length > 0, 'Missing or duplicate integrated receipt');
    for (const row of matches) remaining.delete(row);
  }
  for (const row of remaining) {
    assert(['/api/auth/login', '/api/auth/me', '/api/stores', '/api/store-categories', '/api/admin/overview'].includes(row.route)
      ? row.status === 200 : apiPaths.has(row.route) && row.route.startsWith('/api/admin/') &&
        [200, 401, 403].includes(row.status));
  }
}

async function serve(prepared, accounts, db, interrupt, progress) {
  let handlerFailed = false;
  const app = createApp({ db, publicEventsEnabled: false, logError: () => { handlerFailed = true; }, jwtSecret: randomBytes(32).toString('hex') });
  const nonce = randomUUID();
  const http = [];
  let loggingOut = false, rejected = false;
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
      if (!permitted(req.method, route, loggingOut)) {
        rejected = true;
        return res.writeHead(404).end();
      }
      if (route === '/api/auth/logout') loggingOut = true;
      if (route === '/api/auth/login') loggingOut = false;
      req.url = req.url.slice('/dashboard-test'.length);
      const before = performance.now();
      res.once('finish', () => http.push({
        method: req.method, route: route.replace(/\/\d+(?=\/|$)/, '/:id'), status: res.statusCode, elapsedMs: performance.now() - before }));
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
    assert(!handlerFailed && !rejected, 'Unexpected API request or handler failure');
    verifyHttp(http, report.requests);
    return { ...report, http, fixtureRows: 20, completedAt: new Date().toISOString() };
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
  'account profile', 'account create', 'account edit', 'account default', 'account delete',
  'account ownership', 'checkout navigation', 'B14 API responses', 'HTTP receipts',
  'B10 range validation', 'B15 responsive layouts', 'browser error classification',
  'browser scenario count', 'browser screenshot count', 'browser ownership 404 count',
  'browser overview timing', 'browser events timing', 'browser trends timing'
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
  if (marker.startsWith('browser ')) {
    for (const key of ['unexpectedCount', 'http404Count', 'scenarioCount', 'screenshotCount', 'sampleCount', 'invalidSample']) {
      const n = details[key];
      if (Number.isSafeInteger(n) && n >= 0) result[key] = Math.min(n, 999);
    }
    if (Array.isArray(details.missingScenarios)) {
      result.missingScenarios = details.missingScenarios.slice(0, 16)
        .filter(id => typeof id === 'string' && /^B(0[1-9]|1[0-6])$/.test(id));
    }
    if (operations.has(details.errorPhase)) {
      result.errorPhase = details.errorPhase;
      result.scenario = details.errorPhase.match(/^B\d{2} /)?.[0].trim();
    }
    const kind = details.browserError;
    const http = typeof kind === 'string' && /^(?:unexpected|expected) HTTP ([1-5]\d\d)$/.exec(kind);
    if (http) {
      result.browserError = 'HTTP';
      result.httpStatus = Number(http[1]);
    } else if (['blocked external request', 'uncaught page error', 'content security policy',
      'resource load failure', 'unexpected browser error'].includes(kind)) {
      result.browserError = kind;
    }
    return result;
  }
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
