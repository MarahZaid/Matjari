// Run only through verify-shared-deployment.sh, which creates the private MySQL and Redis used here.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import sharp from 'sharp';
import { createSharedApp, sharedRedisUrl } from './shared-api.mjs';
import { createMonitoring } from '../src/monitoring.js';
import { createRedisServices } from '../src/redis.js';

const { LAB, LAB_MYSQL, LAB_REDIS, LAB_PASSWORD, LAB_REDIS_URL } = process.env;
assert.match(LAB ?? '', /^\/tmp\/matjari-shared-lab\.\w+$/);
const podman = async (...args) => (await promisify(execFile)('podman', args)).stdout;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, what, seconds = 30) => {
  const end = Date.now() + seconds * 1000;
  for (;;) { if (await check().catch(() => false)) return; assert(Date.now() < end, 'Timed out: ' + what); await wait(250); }
};
const pool = (user, database = 'matjari_shared') => mysql.createPool({ socketPath: LAB + '/run/mysqld.sock', user, ...(database && { database }),
  password: user === 'root' ? '' : LAB_PASSWORD, supportBigNumbers: true, bigNumberStrings: true, connectionLimit: 10 });
let passed = 0;
const pass = text => console.log(`PASS ${++passed}: ${text}`);
const root = pool('root'), db = pool('matjari_app'), monitorDb = pool('matjari_monitor', null), basicDb = pool('matjari_basic', null);
const one = async (sql, params) => (await root.query(sql, params))[0][0];
const servers = [], errors = [];
const log = console.error;
console.error = (...args) => errors.push(args.join(' ')); // the API logs only error codes
let redis, timer;
try {
  assert.match((await one('SELECT VERSION() v')).v, /^8\.0\.46/);
  const jwtSecret = randomUUID() + randomUUID(), password = 'Lab-only-password-1';
  redis = await createRedisServices(sharedRedisUrl(LAB_REDIS_URL), 'lab');
  assert.equal(await redis.ping(), true);
  const monitoring = createMonitoring({ monitoringDb: monitorDb, redis });
  const start = async options => {
    const server = createSharedApp({ db, jwtSecret, webRoot: LAB + '/dist-shared', redis, monitoring, ...options }).listen(0, '127.0.0.1');
    servers.push(server); await once(server, 'listening');
    return async (method, path, { as, body, raw, key, ip } = {}) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method, body: raw ?? (body && JSON.stringify(body)),
        headers: { ...(as && { authorization: 'Bearer ' + as }), ...(body && { 'content-type': 'application/json' }),
          ...(raw && { 'content-type': 'image/png' }), ...(key && { 'idempotency-key': key }), 'x-forwarded-for': ip ?? '100.64.0.' + (1 + passed) } });
      return { status: response.status, body: response.headers.get('content-type')?.includes('json') ? await response.json() : null };
    };
  };
  const ok = async (promise, status, what) => { const r = await promise; assert.equal(r.status, status, `${what}: ${JSON.stringify(r)}`); return r.body; };
  const hash = await bcrypt.hash(password, 10);
  await root.query("INSERT INTO users (full_name,email,password_hash,platform_role) VALUES ('Admin','admin@lab.invalid',?,'platform_admin')", [hash]);
  const site = await start({ siteWritesApproved: true });
  const login = async (call, name, ip) => (await ok(call('POST', '/auth/login', { body: { email: name + '@lab.invalid', password }, ip }), 200, 'login ' + name)).token;

  // Registration, and onboarding of two businesses
  const token = {}, shop = {};
  for (const [i, name] of ['merchant', 'rival', 'customer'].entries()) {
    await ok(site('POST', '/auth/register', { ip: '100.64.1.' + i, body: { fullName: name, email: name + '@lab.invalid', password, passwordConfirmation: password } }), 201, 'register');
    token[name] = await login(site, name, '100.64.1.' + i);
  }
  token.admin = await login(site, 'admin');
  for (const name of ['merchant', 'rival']) {
    const made = await ok(site('POST', '/merchant/onboarding', { as: token[name], body: { businessName: name, storeName: name, storeSlug: name + '-shop', currency: 'USD', storeCategoryId: '1' } }), 201, 'onboarding');
    shop[name] = `/tenants/${made.tenant.id}/stores/${made.store.id}`; shop[name + 'Ids'] = { tenantId: made.tenant.id, storeId: made.store.id };
  }
  pass('Registration, sign-in and merchant onboarding');

  // C-17, first with only the scoped switch
  const png = await sharp({ create: { width: 640, height: 360, channels: 3, background: '#357' } }).png().toBuffer();
  const edit = { name: 'Renamed', slug: 'merchant-shop', description: 'New text', currency: 'USD' };
  const readonly = await start({}), scoped = await start({ storeWriteScope: shop.merchantIds });
  for (const [method, path, options] of [['PATCH', '', { body: edit }], ['PUT', '/cover', { raw: png }], ['DELETE', '/cover', {}]]) {
    await ok(readonly(method, shop.merchant + path, { as: token.merchant, ...options }), 403, 'read-only mode');
    await ok(scoped(method, shop.merchant + path, options), 401, 'not signed in');
    await ok(scoped(method, shop.merchant + path, { as: token.rival, ...options }), 403, 'other business');
    await ok(scoped(method, shop.rival + path, { as: token.rival, ...options }), 403, 'store outside the approved scope');
    await ok(scoped(method, shop.merchant + path, { as: token.merchant, ...options }), 200, 'approved store');
  }
  await ok(scoped('POST', '/checkout', { as: token.customer }), 403, 'other writes stay closed');
  pass('C-17 scoped switch: only the approved store, only its own members');
  await ok(site('PUT', shop.merchant + '/cover', { as: token.merchant, raw: png }), 200, 'cover');
  await ok(site('GET', '/stores/merchant-shop/cover'), 200, 'public cover');
  await ok(site('PUT', shop.merchant + '/cover', { as: token.rival, raw: png }), 403, 'tenant isolation');
  const crossed = `/tenants/${shop.rivalIds.tenantId}/stores/${shop.merchantIds.storeId}`;
  await ok(site('PATCH', crossed, { as: token.rival, body: edit }), 404, "another tenant's store under own tenant");
  pass('Cover upload and tenant isolation with site writes on');

  // Merchant catalogue
  const category = (await ok(site('POST', shop.merchant + '/categories', { as: token.merchant, body: { name: 'Lamps' } }), 201, 'category')).category;
  const product = (await ok(site('POST', shop.merchant + '/products', { as: token.merchant, body: { name: 'Lamp', sku: 'LAMP-1', price: '12.50', active: true, initialQuantity: 5, categoryId: String(category.id) } }), 201, 'product')).product;
  const item = `${shop.merchant}/products/${product.id}`;
  await ok(site('PATCH', item, { as: token.merchant, body: { price: '13.00' } }), 200, 'edit product');
  const media = await ok(site('POST', item + '/media', { as: token.merchant, raw: png }), 201, 'product image');
  assert(media);
  await ok(site('POST', item + '/inventory/adjustments', { as: token.merchant, key: randomUUID(), body: { quantityDelta: 3, note: 'Lab' } }), 201, 'adjustment');
  pass('Merchant categories, products, images and stock');

  // Customer: address, cart, checkout, cancel
  const address = (await ok(site('POST', '/customer/addresses', { as: token.customer, body: { label: 'Home', recipientName: 'Lab', line1: '1 Street', city: 'Nablus', country: 'Palestine' } }), 201, 'address')).address;
  const buy = async () => {
    assert((await site('POST', '/cart/items', { as: token.customer, body: { productId: String(product.id), quantity: 1 } })).status < 300, 'cart');
    return ok(site('POST', '/checkout', { as: token.customer, key: randomUUID(), body: { addressId: String(address.id), paymentMethod: 'cash_on_delivery' } }), 201, 'checkout');
  };
  await buy(); await buy();
  const orders = (await one('SELECT GROUP_CONCAT(id ORDER BY id) ids FROM orders')).ids.split(',');
  await ok(site('PATCH', `${shop.merchant}/orders/${orders[0]}/status`, { as: token.merchant, body: { status: 'confirmed' } }), 200, 'confirm');
  await ok(site('PATCH', `${shop.merchant}/orders/${orders[0]}/status`, { as: token.rival, body: { status: 'processing' } }), 403, 'order isolation');
  await ok(site('POST', `/customer/orders/${orders[1]}/cancel`, { as: token.customer }), 200, 'cancel');
  const sales = await ok(site('GET', shop.merchant + '/analytics/sales', { as: token.merchant }), 200, 'sales');
  assert.equal(sales.totals[0].orders, 2); assert.equal(sales.totals[0].cancelledOrders, 1);
  pass('Customer address, cart, checkout and cancellation; merchant orders and sales');

  // Admin
  await ok(site('GET', '/admin/overview', { as: token.customer }), 403, 'customer as admin');
  for (const path of ['/admin/overview', '/admin/users', '/admin/tenants?page=1', '/admin/stores?page=1', '/admin/audit-logs', '/admin/analytics/overview']) await ok(site('GET', path, { as: token.admin }), 200, path);
  for (const [status, expected] of [['suspended', 404], ['active', 200]]) {
    await ok(site('PATCH', `/admin/stores/${shop.rivalIds.storeId}/status`, { as: token.admin, body: { status } }), 200, 'admin status');
    await ok(site('GET', '/stores/rival-shop'), expected, 'store ' + status);
  }
  await ok(site('PUT', `/admin/users/${(await one("SELECT id FROM users WHERE email='customer@lab.invalid'")).id}/memberships/${shop.rivalIds.tenantId}`, { as: token.admin, body: { role: 'seller' } }), 200, 'membership');
  pass('Admin pages, store suspension and memberships');

  // Every visitor behind the proxy has a separate sign-in limit
  const bad = { email: 'nobody@lab.invalid', password: 'x' };
  for (let i = 0; i < 5; i++) await ok(site('POST', '/auth/login', { body: bad, ip: '100.64.9.1' }), 401, 'attempt');
  await ok(site('POST', '/auth/login', { body: bad, ip: '100.64.9.1' }), 429, 'sixth attempt');
  await login(site, 'admin', '100.64.9.2');
  pass('Sign-in limit counts visitors separately');

  // Sign-out and Redis persistence, both across a crash
  const old = await login(site, 'customer', '100.64.9.3');
  await ok(site('POST', '/auth/logout', { as: old }), 204, 'logout');
  await podman('kill', '-s', 'KILL', LAB_REDIS);
  await until(async () => (await site('GET', '/auth/me', { as: token.customer })).status === 503, 'signed-in pages answer 503');
  assert.equal((await site('GET', '/health')).status, 503);
  await ok(site('GET', '/stores/merchant-shop'), 200, 'public pages without Redis');
  await monitoring.sample();
  assert.equal(monitoring.alerts({ state: 'firing', page: 1, pageSize: 20 }).alerts.some(a => a.rule === 'redis_unavailable'), true);
  await podman('start', LAB_REDIS);
  await until(async () => (await site('GET', '/health')).status === 200, 'API reconnects to Redis');
  await ok(site('GET', '/auth/me', { as: token.customer }), 200, 'session survived');
  await ok(site('GET', '/auth/me', { as: old }), 401, 'sign-out survived');
  await wait(50); await monitoring.sample();
  assert.equal(monitoring.alerts({ state: 'resolved', page: 1, pageSize: 20 }).alerts.some(a => a.rule === 'redis_unavailable'), true);
  pass('Redis killed and started: 503 meanwhile, sessions and sign-outs kept, alert fired and resolved');

  // Lock wait: with the monitoring grants, and with an account that has no grants at all
  const basic = createMonitoring({ monitoringDb: basicDb });
  timer = setInterval(() => { void monitoring.sample(); void basic.sample(); }, 1000);
  const [a, b] = [await root.getConnection(), await root.getConnection()];
  await a.beginTransaction(); await b.beginTransaction();
  await a.query('UPDATE stores SET name=name WHERE id=?', [shop.merchantIds.storeId]);
  const blocked = b.query('UPDATE stores SET name=name WHERE id=?', [shop.merchantIds.storeId]);
  const firing = (m, state) => m.alerts({ state, page: 1, pageSize: 50 }).alerts.some(alert => alert.rule === 'lock_waits');
  await until(async () => firing(monitoring, 'firing') && firing(basic, 'firing'), 'lock-wait alert', 25);
  await a.rollback(); await blocked; await b.rollback();
  await until(async () => firing(monitoring, 'resolved') && firing(basic, 'resolved'), 'lock-wait alert resolves', 10);
  pass('Lock-wait alert fired and resolved, also without any monitoring grant');
  await a.beginTransaction(); await b.beginTransaction();
  await a.query('UPDATE tenants SET name=name WHERE id=?', [shop.merchantIds.tenantId]);
  await b.query('UPDATE stores SET name=name WHERE id=?', [shop.rivalIds.storeId]);
  const results = await Promise.allSettled([a.query('UPDATE stores SET name=name WHERE id=?', [shop.rivalIds.storeId]), b.query('UPDATE tenants SET name=name WHERE id=?', [shop.merchantIds.tenantId])]);
  assert.equal(results.filter(r => r.reason?.code === 'ER_LOCK_DEADLOCK').length, 1);
  await a.rollback(); await b.rollback(); a.release(); b.release();
  await until(async () => monitoring.alerts({ page: 1, pageSize: 50 }).alerts.some(alert => alert.rule === 'deadlocks'), 'deadlock alert', 10);
  assert(monitoring.summary().database.deadlocks >= 1); assert.equal(basic.summary().database.deadlocks, null);
  for (const key of ['queriesPerSecond', 'transactionsPerSecond', 'threadsConnected', 'maxConnections', 'longestTransactionSeconds']) assert.notEqual(monitoring.summary().database[key], null, key);
  await ok(site('GET', '/admin/monitoring/summary', { as: token.admin }), 200, 'summary');
  pass('Real deadlock counted and alerted; without PROCESS the count is null, not 0');
  clearInterval(timer);

  // MySQL crash
  const before = (await one('SELECT COUNT(*) n FROM orders')).n;
  await podman('kill', '-s', 'KILL', LAB_MYSQL);
  await until(async () => (await site('GET', '/health')).status === 503, 'health reports MySQL down');
  await podman('start', LAB_MYSQL);
  await until(async () => (await site('GET', '/health')).status === 200, 'API recovers with MySQL', 60);
  assert.equal((await one('SELECT COUNT(*) n FROM orders')).n, before);
  await buy();
  pass('MySQL killed and started: API recovers by itself, orders kept, checkout works again');
  assert.deepEqual(errors.filter(line => /DENIED/.test(line)), []);
  pass('MySQL refused no statement with the rights in runtime-grants.sql plus the search outbox');
} catch (error) { log(error, errors.slice(-5)); process.exitCode = 1; }
finally {
  clearInterval(timer); redis?.close();
  for (const server of servers) { server.close(); server.closeAllConnections(); }
  await Promise.allSettled([root, db, monitorDb, basicDb].map(p => p.end()));
}
