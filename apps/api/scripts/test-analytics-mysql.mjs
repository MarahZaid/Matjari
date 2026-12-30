// Opt-in local integration test. Never imported by the normal API test suite.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import bcrypt from 'bcryptjs';
import mysql from 'mysql2/promise';
import { createApp } from '../src/app.js';

const database = 'matjari_alaa_dev';
const user = 'alaa_dev_api';
const socketPath = '/var/run/mysqld/mysqld.sock';
const account = 'alaa_dev_api@localhost';
const paths = ['overview', 'events', 'trends'].map(name => '/api/admin/analytics/' + name);
const [overview, events, trends] = paths;
const columns = {
  tenants: 'name, slug',
  users: 'full_name, email, password_hash, platform_role, status',
  stores: 'tenant_id, name, slug, currency',
  customers: 'user_id, created_at',
  orders: 'checkout_reference, tenant_id, store_id, customer_id, status, payment_status, currency, subtotal, shipping_amount, total_amount, placed_at',
  events: 'tenant_id, store_id, customer_id, event_type, event_time'
};
const tables = [...Object.keys(columns), 'tenant_memberships'];
const day = 86400000;
const date = ms => new Date(ms).toISOString().slice(0, 10);
const offset = (start, days) => date(Date.parse(start) + days * day);
let stage = 'arguments';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

// Error objects from MySQL, HTTP and assertions can include sensitive values.
// Only print fixed stage names and safe error codes.
function failure(error, where = stage) {
  process.exitCode = 1;
  const code = /^[A-Z0-9_]{2,60}$/.test(error?.code) ? ' (' + error.code + ')' : '';
  console.error('FAIL: ' + where + code);
}

function prompt(message, silent = false) {
  check(process.stdin.isTTY && process.stderr.isTTY, 'Interactive terminal required');
  process.stderr.write(message);
  try {
    return execFileSync('/bin/bash', ['--noprofile', '--norc', '-c',
      silent ? 'IFS= read -rs value && printf "%s" "$value"' : 'IFS= read -r value && printf "%s" "$value"'
    ], { stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8', env: {} });
  } finally {
    if (silent) process.stderr.write('\n');
  }
}

async function identity(conn) {
  const [[row]] = await conn.query(
    'SELECT DATABASE() AS db, CURRENT_USER() AS acct, @@SESSION.foreign_key_checks AS fk, @@SESSION.sql_mode AS modes'
  );
  check(row.db === database && row.acct === account && Number(row.fk) === 1, 'Identity or FK mismatch');
  check(row.modes.split(',').includes('ONLY_FULL_GROUP_BY'), 'Unexpected SQL mode');
}

async function inspect(conn) {
  stage = 'database identity, account, foreign keys and SQL mode';
  await identity(conn);
  stage = 'required columns and transactional tables';
  // Open the tables inside this transaction before inspecting metadata.
  for (const table of tables) {
    const fields = table === 'tenant_memberships' ? 'tenant_id, user_id, role' : 'id, ' + columns[table];
    await conn.query(`SELECT ${fields} FROM ${database}.${table} LIMIT 0`);
  }
  const [engines] = await conn.execute(
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' AND ENGINE = 'InnoDB'",
    [database]
  );
  check(tables.every(table => engines.some(row => row.name === table)), 'Missing InnoDB table');
  stage = 'fixture foreign key mappings';
  const [keys] = await conn.execute(
    `SELECT TABLE_NAME AS childTable, COLUMN_NAME AS childColumn, REFERENCED_TABLE_NAME AS parentTable,
            REFERENCED_COLUMN_NAME AS parentColumn, REFERENCED_TABLE_SCHEMA AS parentSchema
     FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL`,
    [database]
  );
  const mappings = new Set();
  for (const key of keys.filter(key => tables.includes(key.childTable))) {
    check(key.parentSchema === database, 'External foreign key');
    mappings.add(`${key.childTable}.${key.childColumn}=${key.parentTable}.${key.parentColumn}`);
  }
  for (const mapping of ['customers.user_id=users.id', 'stores.tenant_id=tenants.id',
    ...['orders', 'events'].flatMap(table => [
      table + '.tenant_id=stores.tenant_id', table + '.store_id=stores.id', table + '.customer_id=customers.id'
    ])]) check(mappings.has(mapping), 'Missing foreign key');
  stage = 'visible triggers';
  const [visible] = await conn.execute(
    'SELECT 1 FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ? LIMIT 1', [database]
  );
  check(visible.length === 0, 'Visible trigger');
  console.log('PASS: target, FK settings, SQL mode, required columns, InnoDB and FK mappings');
  console.log('No visible triggers. Independent privileged trigger review is still required.');
}

async function findWindow(conn) {
  stage = 'locating an empty seven-day interval';
  for (const year of [2001, 2002, 2003]) {
    const start = year + '-02-01';
    const [rows] = await conn.execute(
      `SELECT EXISTS(SELECT 1 FROM customers WHERE created_at >= ? AND created_at < ?) AS customers,
              EXISTS(SELECT 1 FROM orders WHERE placed_at >= ? AND placed_at < ?) AS orders,
              EXISTS(SELECT 1 FROM events WHERE event_time >= ? AND event_time < ?) AS events`,
      Array(3).fill([offset(start, -1), offset(start, 6)]).flat()
    );
    if (Object.values(rows[0]).every(value => Number(value) === 0)) return start;
  }
  throw new Error('No empty window');
}

async function seed(conn, start, ids) {
  // The only write operation. Table names and column lists are internal constants.
  async function insert(table, ...values) {
    stage = 'inserting synthetic ' + table;
    check(Object.hasOwn(columns, table), 'Unexpected table');
    const sql = `INSERT INTO ${database}.${table} (${columns[table]}) VALUES (${values.map(() => '?').join(', ')})`;
    const [result] = await conn.execute(sql, values);
    const id = String(result.insertId);
    check(/^[1-9]\d*$/.test(id), 'Invalid insert ID');
    ids.push({ table, id });
    check(result.affectedRows === 1 && !result.warningStatus, 'Unexpected insert result');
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
// Migrations 018 and 020 are not part of this schema: the API asks for the daily totals and then reads events and orders.
const dailyTotals = "SELECT DATE_FORMAT(sealed_through, '%Y-%m-%d') AS sealed FROM event_rollup_state WHERE id = 1";
const orderTotals = "SELECT id FROM order_totals_state WHERE id = 1 AND fingerprint = order_totals_guard()";
const orderTotalsPresent = "SELECT 1 AS present FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'order_totals_state'";
const reads = new Set([
  'SELECT id, full_name AS fullName, email, password_hash AS passwordHash, platform_role AS platformRole, status FROM users WHERE email = ?',
  'SELECT id, full_name AS fullName, email, platform_role AS platformRole, status FROM users WHERE id = ?',
  'SELECT t.id, t.name, t.slug, t.status, m.role FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ? ORDER BY t.name, t.id',
  'SELECT COUNT(*) AS totalCustomers FROM customers WHERE ' + range('created_at'),
  "WITH cells AS (SELECT status, currency, status + 0 AS position, COUNT(*) AS n, SUM(total_amount) AS amount FROM orders WHERE " + range('placed_at') + " GROUP BY status, currency) SELECT 'status' AS part, position, status AS name, SUM(n) AS n, NULL AS amount FROM cells GROUP BY position, status UNION ALL SELECT 'currency', 99, currency, NULL, CAST(SUM(amount) AS CHAR) FROM cells WHERE status <> 'cancelled' GROUP BY currency ORDER BY position, name",
  'SELECT event_type AS eventType, COUNT(*) AS count FROM events WHERE ' + range('event_time') + ' GROUP BY event_type ORDER BY event_type',
  'SELECT CAST(day AS CHAR) AS eventDate, count FROM ( SELECT DATE(event_time) AS day, COUNT(*) AS count FROM events WHERE ' + range('event_time') + ' GROUP BY day) daily ORDER BY day ASC',
  dailyTotals,
  orderTotalsPresent,
  orderTotals
]);

function restrictedDb(conn, accounts) {
  return {
    async execute(sql, params) {
      const query = sql.trim().replace(/\s+/g, ' ');
      check(reads.has(query), 'Unexpected application SQL');
      if (query.includes('FROM users WHERE email')) check(accounts.some(a => a.email === params[0]), 'Unexpected email');
      else if (query.includes('FROM users') || query.includes('FROM tenant_memberships')) {
        check(accounts.some(a => a.id === params[0]), 'Unexpected user');
      }
      try {
        return await conn.execute(query, params);
      } catch (error) {
        if ([dailyTotals, orderTotals].includes(query) && ['ER_NO_SUCH_TABLE', 'ER_TABLEACCESS_DENIED_ERROR'].includes(error.code)) throw Object.assign(new Error('No daily totals'), { code: error.code });
        // Express logs thrown errors. Never pass through a driver error containing SQL or data.
        failure(error);
        throw new Error('Restricted analytics query failed');
      }
    }
  };
}

async function exercise(conn, accounts, start) {
  stage = 'starting private loopback API';
  const app = createApp({ db: restrictedDb(conn, accounts), jwtSecret: randomBytes(32).toString('hex') });
  const nonce = randomUUID();
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0];
    const allowed = req.method === 'POST' ? path === '/api/auth/login'
      : req.method === 'GET' && ['/api/auth/me', ...paths].includes(path);
    if (!allowed || req.headers['x-fixture-run'] !== nonce) {
      res.writeHead(404).end();
      return;
    }
    app(req, res);
  });

  async function call(path, expected, token, credentials) {
    stage = 'HTTP ' + path + ' expected ' + expected;
    const headers = { 'x-fixture-run': nonce, connection: 'close' };
    if (token) headers.authorization = 'Bearer ' + token;
    if (credentials) headers['content-type'] = 'application/json';
    const response = await new Promise((resolve, reject) => {
      const req = request({
        host: '127.0.0.1', port: server.address().port, path, agent: false, headers,
        method: credentials ? 'POST' : 'GET', signal: AbortSignal.timeout(15000)
      }, resolve);
      req.on('error', reject);
      req.end(credentials && JSON.stringify(credentials));
    });
    let body = '';
    for await (const chunk of response) body += chunk;
    console.log(response.statusCode, path);
    assert.equal(response.statusCode, expected);
    return JSON.parse(body);
  }

  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    async function login({ email, password }) {
      const { token } = await call('/api/auth/login', 200, null, { email, password });
      check(typeof token === 'string' && token.length > 0, 'Missing JWT');
      return token;
    }
    const admin = await login(accounts[0]);
    const customer = await login(accounts[1]);
    const me = await call('/api/auth/me', 200, admin);
    assert.equal(me.user.platformRole, 'platform_admin');
    assert.equal(String(me.user.id), accounts[0].id);
    for (const path of paths) {
      await call(path, 401);
      await call(path, 401, 'invalid');
      await call(path, 403, customer);
      await call(path + '?from=2023-02-29', 400, admin);
      await call(path + '?from=2024-03-02&to=2024-03-01', 400, admin);
    }
    const query = (from, days) => `?from=${from}&to=${offset(from, days - 1)}`;
    const window = query(start, 5);
    const summary = await call(overview + window, 200, admin);
    assert.equal(summary.totalCustomers, 1);
    assert.equal(summary.totalOrders, 5);
    // MySQL sorts ENUMs by declaration order.
    assert.deepEqual(summary.ordersByStatus,
      ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'].map(status => ({ status, count: 1 })));
    assert.deepEqual(summary.salesByCurrency, [
      { currency: 'ILS', totalSales: '250.75' }, { currency: 'USD', totalSales: '125.50' }
    ]);
    assert.deepEqual(await call(events + window, 200, admin), {
      totalEvents: 6, eventsByType: [
        { eventType: 'add_to_cart', count: 2 }, { eventType: 'product_view', count: 3 },
        { eventType: 'purchase', count: 1 }
      ]
    });
    const expectedDays = (from, counts) => ({
      from, to: offset(from, counts.length - 1),
      totalEvents: counts.reduce((total, count) => total + count, 0),
      dailyEvents: counts.map((count, i) => ({ date: offset(from, i), count }))
    });
    assert.deepEqual(await call(trends + window, 200, admin), expectedDays(start, [2, 0, 3, 0, 1]));
    const finalDay = offset(start, 4);
    const last = query(finalDay, 1);
    const lastOrders = await call(overview + last, 200, admin);
    assert.equal(lastOrders.totalCustomers, 0);
    assert.equal(lastOrders.totalOrders, 2);
    assert.deepEqual(lastOrders.salesByCurrency, [{ currency: 'ILS', totalSales: '250.75' }]);
    assert.equal((await call(events + last, 200, admin)).totalEvents, 1);
    assert.deepEqual(await call(trends + last, 200, admin), expectedDays(finalDay, [1]));

    const empty = query(offset(start, -1), 1);
    assert.deepEqual(await call(overview + empty, 200, admin),
      { totalCustomers: 0, totalOrders: 0, ordersByStatus: [], salesByCurrency: [] });
    assert.deepEqual(await call(events + empty, 200, admin), { totalEvents: 0, eventsByType: [] });
    assert.deepEqual(await call(trends + empty, 200, admin), expectedDays(offset(start, -1), [0]));
    const before = date(Date.now());
    const defaults = await call(trends, 200, admin);
    check([before, date(Date.now())].includes(defaults.to), 'Unexpected UTC day');
    assert.equal(defaults.from, offset(defaults.to, -29));
    assert.equal(defaults.dailyEvents.length, 30);
    assert.equal((await call(trends + query(start, 90), 200, admin)).dailyEvents.length, 90);
    await call(trends + query(start, 91), 400, admin);
    console.log('PASS: authentication, authorization, totals, currencies, groups, gaps and date boundaries');
  } finally {
    if (server.listening) {
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
    }
  }
}

async function transaction(conn, readOnly, work) {
  await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  await conn.query(readOnly ? 'START TRANSACTION READ ONLY' : 'START TRANSACTION WITH CONSISTENT SNAPSHOT');
  try {
    return await work();
  } finally {
    try {
      await conn.rollback();
    } catch (error) {
      failure(error, 'ROLLBACK failed, cleanup unverified');
      conn.destroy();
      throw error;
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const preflight = args.length === 1 && args[0] === '--preflight';
  if (!preflight && !(args.length === 2 && args[0] === '--run' && args[1] === '--confirm-trigger-review')) {
    console.error('Use --preflight or --run --confirm-trigger-review');
    process.exitCode = 1;
    return;
  }
  stage = 'interactive login to the development socket';
  const password = prompt('Development MySQL password (hidden): ', true);
  check(password.length > 0, 'Empty password');
  const conn = await mysql.createConnection({
    database, user, password, socketPath, multipleStatements: false,
    supportBigNumbers: true, bigNumberStrings: true, decimalNumbers: false, connectTimeout: 10000
  });
  try {
    await transaction(conn, true, async () => {
      await inspect(conn);
      await findWindow(conn);
    });
    console.log('PASS: read-only preflight');
    if (preflight) return;

    stage = 'explicit fixture confirmation';
    console.log('Confirm independent trigger review and 17 temporary inserts. AUTO_INCREMENT gaps can remain.');
    const phrase = 'ROLLBACK TEST ' + database;
    check(prompt('Type "' + phrase + '" to proceed: ') === phrase, 'Confirmation refused');
    const ids = [];
    try {
      await transaction(conn, false, async () => {
        await inspect(conn);
        const start = await findWindow(conn);
        const accounts = await seed(conn, start, ids);
        assert.equal(ids.length, 17);
        await exercise(conn, accounts, start);
      });
    } catch (error) {
      failure(error);
    } finally {
      stage = 'post-rollback fixture absence verification';
      await transaction(conn, true, async () => {
        await identity(conn);
        for (const { table, id } of ids) {
          const [rows] = await conn.execute(`SELECT id FROM ${database}.${table} WHERE id = ?`, [id]);
          assert.equal(rows.length, 0);
        }
      });
      console.log('PASS: verified absence of ' + ids.length + ' tracked fixture rows after rollback');
    }
  } finally {
    await conn.end();
  }
}

main().catch(error => failure(error));
