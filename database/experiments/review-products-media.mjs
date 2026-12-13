#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '../..');
const require = createRequire(join(root, 'apps/api/package.json'));
const mysql = require('mysql2/promise');
const jwt = require('jsonwebtoken');
const sharp = require('sharp');
const database = 'matjari_dev';
const socketPath = '/run/mysqld/mysqld.sock';
const account = 'matjari_dev_user';
const marker = `p43-${randomUUID().replaceAll('-', '')}`;
const skuPrefix = marker.toUpperCase() + '-';
const secret = randomBytes(32).toString('hex');
const tenantSlugs = ['a', 'b'].map(suffix => `${marker}-${suffix}`);
const emails = ['owner', 'seller', 'customer'].map(role => `${role}-${marker}@example.test`);
const references = ['inventory', 'inventory_movements', 'cart_items', 'order_items', 'product_media'];
const tables = ['users', 'tenants', 'tenant_memberships', 'stores', 'categories', 'products',
  ...references, 'customers', 'carts', 'orders', 'audit_logs'];
const start = performance.now();
const evidence = {
  marker, startedAt: new Date().toISOString(), cases: [], events: [], fixtures: {}, cleanup: null,
  limitations: [
    'This runner covers the local MySQL 8.0.46 API only. It is not an 8.4, shared deployment, or throughput test.',
    'Injected errors occur in the API adapter. Server FK and duplicate-key errors are recorded separately.',
    'A pending operation and verified committed state do not prove an observed InnoDB lock wait.',
    'Only normal generated IDs are used. Rolled-back inserts may consume normal auto-increment values.',
  ],
};
const fixture = evidence.fixtures;
let pool, server, base, currentCase, injection, beforeCommit, beforeLock, armed = false;
let skuNumber = 0, photos;
const requests = new Set();
const activeConnections = new Set();

function event(type, details = {}) {
  evidence.events.push({
    sequence: evidence.events.length + 1, elapsedMs: performance.now() - start,
    scenario: currentCase, type, ...details,
  });
}

function errorSummary(error) {
  const match = error.sqlMessage?.match(/\bCONSTRAINT `([a-zA-Z0-9_]+)` FOREIGN KEY\b/);
  return {
    code: error.code ?? 'RUNNER_ERROR', errno: error.errno, sqlState: error.sqlState,
    constraint: match?.[1],
    source: error.code === 'P43_INJECTED' ? 'injected_application_failure'
      : error.errno ? 'native_mysql_error' : 'runner_or_transport',
    ...(error instanceof assert.AssertionError || error.code === 'P43_DEADLINE'
      ? { diagnostic: error.message } : {}),
  };
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sql = async (conn, statement, params = []) =>
  (await conn.execute({ sql: statement, timeout: 12000 }, params))[0];
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

async function deadline(promise, label, ms = 7000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(`Timed out: ${label}`), { code: 'P43_DEADLINE' })), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function connection() {
  const pending = pool.getConnection();
  let conn;
  try {
    conn = await deadline(pending, 'obtain local database connection');
    await sql(conn, 'SET SESSION innodb_lock_wait_timeout=8, SESSION lock_wait_timeout=8');
    const [row] = await sql(conn, 'SELECT DATABASE() db, @@SESSION.foreign_key_checks fk');
    assert.equal(row.db, database);
    assert.equal(Number(row.fk), 1);
    return conn;
  } catch (error) {
    if (conn) conn.destroy();
    else pending.then(late => late.release(), () => {});
    throw error;
  }
}

async function control(conn, action) {
  try {
    await deadline(conn[action](), `MySQL ${action}`, 12000);
  } catch (error) {
    if (error.code === 'P43_DEADLINE') conn.destroy();
    throw error;
  }
}

async function transaction(label, work) {
  const conn = await connection();
  try {
    await control(conn, 'beginTransaction');
    event('transaction_begin', { label, connectionId: conn.threadId });
    const value = await work(conn);
    await control(conn, 'commit');
    event('transaction_commit', { label, connectionId: conn.threadId });
    return value;
  } catch (error) {
    try {
      await control(conn, 'rollback');
      event('transaction_rollback', { label, connectionId: conn.threadId, error: errorSummary(error) });
    } catch (rollbackError) {
      conn.destroy();
      event('rollback_failed', { label, connectionId: conn.threadId, error: errorSummary(rollbackError) });
    }
    throw error;
  } finally {
    conn.release();
  }
}

async function insert(conn, statement, params) {
  assert.equal((await sql(conn, statement, params)).affectedRows, 1);
  const [{ id }] = await sql(conn, 'SELECT CAST(LAST_INSERT_ID() AS CHAR) id');
  return id;
}

async function preflight() {
  const [identity] = await sql(pool, `SELECT DATABASE() db, @@hostname host, VERSION() version, @@socket socket,
    @@SESSION.sql_mode sqlMode, @@SESSION.transaction_isolation isolationLevel,
    @@SESSION.foreign_key_checks fk, CURRENT_USER() dbAccount`);
  assert.equal(identity.db, database);
  assert.equal(identity.host.toLowerCase(), 'desktop-feqilqq');
  assert.match(identity.version, /^8\.0\.46(?:[-+].*)?$/);
  assert.ok([socketPath, '/var/run/mysqld/mysqld.sock'].includes(identity.socket));
  assert.ok(identity.dbAccount === `${account}@localhost`, 'Expected the approved local database account');
  assert.equal(Number(identity.fk), 1);
  assert.match(identity.sqlMode, /(?:^|,)STRICT_(?:TRANS|ALL)_TABLES(?:,|$)/);
  const { dbAccount, ...environment } = identity;
  evidence.environment = environment;

  const schema = evidence.schema = {};
  for (const table of tables) {
    const [row] = await sql(pool, `SHOW CREATE TABLE ${table}`);
    assert.match(row['Create Table'], /ENGINE=InnoDB\b/);
    schema[table] = row['Create Table'];
  }
  assert.match(schema.products, /`price` decimal\(13,2\) NOT NULL/);
  assert.match(schema.products, /UNIQUE KEY `uq_products_store_sku` \(`store_id`,`sku`\)/);
  assert.match(schema.products, /UNIQUE KEY `uq_products_scope_id` \(`tenant_id`,`store_id`,`id`\)/);
  assert.match(schema.products, /CONSTRAINT `fk_products_category` FOREIGN KEY \(`tenant_id`, `store_id`, `category_id`\) REFERENCES `categories` \(`tenant_id`, `store_id`, `id`\) ON DELETE RESTRICT/);
  assert.match(schema.products, /CONSTRAINT `fk_products_store` FOREIGN KEY \(`tenant_id`, `store_id`\) REFERENCES `stores` \(`tenant_id`, `id`\) ON DELETE RESTRICT/);
  assert.match(schema.product_media, /`image_data` mediumblob NOT NULL/);
  assert.match(schema.product_media, /UNIQUE KEY `uq_product_media_scope_position` \(`tenant_id`,`store_id`,`product_id`,`position`\)/);
  for (const [table, constraint] of [
    ['inventory', 'fk_inventory_product'], ['inventory_movements', 'fk_movements_product'],
    ['cart_items', 'fk_cart_items_product'], ['order_items', 'fk_order_items_product'],
    ['product_media', 'fk_product_media_product'],
  ]) {
    const action = table === 'product_media' ? 'CASCADE' : 'RESTRICT';
    assert.ok(schema[table].includes(
      `CONSTRAINT \`${constraint}\` FOREIGN KEY (\`tenant_id\`, \`store_id\`, \`product_id\`) REFERENCES \`products\` (\`tenant_id\`, \`store_id\`, \`id\`) ON DELETE ${action}`,
    ), `Missing scoped product FK: ${constraint}`);
  }
  assert.match(schema.inventory_movements, /`quantity_delta` bigint NOT NULL/);
  assert.match(schema.inventory, /`quantity_on_hand` int unsigned NOT NULL/);
  assert.match(schema.inventory, /`reserved_quantity` int unsigned NOT NULL/);
  assert.match(schema.product_media, /`position` between 1 and 5/i);
  assert.match(schema.product_media, /length\(`image_data`\) between 1 and 262144/i);
  assert.match(schema.product_media, /cast\(`content_type` as char charset binary\) = _binary'image\/webp'/i);
  assert.match(schema.products, /regexp_like\(`sku`,_utf8mb4'\[\^A-Z0-9_-\]',_utf8mb4'c'\)/i);
  assert.match(schema.products, /`active` in \(0,1\)/i);
  const checks = await sql(pool, `SELECT table_name tableName, constraint_name name, enforced AS enforcementStatus
    FROM information_schema.table_constraints WHERE constraint_schema=DATABASE()
      AND constraint_type='CHECK' AND table_name IN ('products','inventory','inventory_movements','product_media')`);
  evidence.enforcedChecks = checks;
  for (const [tableName, names] of [
    ['products', ['chk_products_price', 'chk_products_sku_format', 'chk_products_active']],
    ['inventory', ['chk_inventory_reserved']], ['inventory_movements', ['chk_movements_nonzero']],
    ['product_media', ['chk_product_media_position', 'chk_product_media_type', 'chk_product_media_size']],
  ]) {
    for (const name of names) assert.ok(checks.some(row =>
      row.tableName === tableName && row.name === name && row.enforcementStatus === 'YES'), `Missing enforced CHECK: ${name}`);
  }
  assert.deepEqual(await sql(pool, 'SELECT id FROM tenants WHERE slug IN (?,?)', tenantSlugs), []);
  assert.deepEqual(await sql(pool, 'SELECT id FROM users WHERE email IN (?,?,?)', emails), []);
}

async function seed() {
  armed = true;
  await transaction('fixture setup', async conn => {
    fixture.tenants = [];
    for (const slug of tenantSlugs) {
      fixture.tenants.push(await insert(conn, 'INSERT INTO tenants (name,slug) VALUES (?,?)', [marker, slug]));
    }
    fixture.users = [];
    for (const email of emails) {
      fixture.users.push(await insert(conn, 'INSERT INTO users (full_name,email,password_hash) VALUES (?,?,?)',
        [marker, email, 'unusable-fixture']));
    }
    const [a, b] = fixture.tenants;
    const [owner, seller, customerUser] = fixture.users;
    for (const membership of [[a, owner, 'owner'], [a, seller, 'seller'], [b, owner, 'owner']]) {
      await sql(conn, 'INSERT INTO tenant_memberships (tenant_id,user_id,role) VALUES (?,?,?)', membership);
    }
    fixture.stores = [];
    for (const [tenant, suffix, status] of [[a, 'main', 'active'], [a, 'sibling', 'suspended'], [b, 'other', 'active']]) {
      const id = await insert(conn, 'INSERT INTO stores (tenant_id,name,slug,currency,status) VALUES (?,?,?,?,?)',
        [tenant, marker, `${marker}-${suffix}`, 'EUR', status]);
      const categoryId = await insert(conn, 'INSERT INTO categories (tenant_id,store_id,name,slug) VALUES (?,?,?,?)',
        [tenant, id, marker, marker]);
      fixture.stores.push({ tenant, id, categoryId });
    }
    fixture.customer = await insert(conn, 'INSERT INTO customers (user_id) VALUES (?)', [customerUser]);
    fixture.cart = await insert(conn, 'INSERT INTO carts (customer_id) VALUES (?)', [fixture.customer]);
    fixture.orderReference = randomUUID();
    fixture.order = await insert(conn, `INSERT INTO orders
      (checkout_reference,tenant_id,store_id,customer_id,currency,subtotal,total_amount)
      VALUES (?,?,?,?,'EUR',1.00,1.00)`, [fixture.orderReference, a, fixture.stores[0].id, fixture.customer]);
  });
}

const route = (scope, id = '') => `/api/tenants/${scope.tenant}/stores/${scope.id}/products${id ? `/${id}` : ''}`;
function request({ method = 'GET', path, status, actor = fixture.users[0], body, photo }) {
  const pending = (async () => {
    const response = await fetch(base + path, {
      method, signal: AbortSignal.timeout(24000),
      headers: {
        authorization: `Bearer ${jwt.sign({}, secret, { subject: actor, expiresIn: '10m' })}`,
        ...(photo ? { 'content-type': photo.type } : body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: photo?.bytes ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    const type = response.headers.get('content-type');
    const bytes = Buffer.from(await response.arrayBuffer());
    const actual = { status: response.status, type, body: !bytes.length ? null
      : type?.includes('json') ? JSON.parse(bytes.toString()) : { byteLength: bytes.length, sha256: digest(bytes) } };
    event('http', { actor, method, path, expectedStatus: status, actual });
    return { ...actual, bytes, headers: response.headers };
  })();
  requests.add(pending);
  pending.then(() => requests.delete(pending), () => requests.delete(pending));
  return pending;
}

async function expect(requestOptions) {
  const response = await request(requestOptions);
  assert.equal(response.status, requestOptions.status, `${requestOptions.method ?? 'GET'} ${requestOptions.path}`);
  return response;
}

const adapter = {
  execute: (statement, params) => pool.execute({ sql: statement, timeout: 12000 }, params),
  async getConnection() {
    const conn = await connection();
    const connectionId = conn.threadId;
    activeConnections.add(conn);
    return {
      async beginTransaction() {
        await control(conn, 'beginTransaction');
        event('api_begin', { connectionId });
      },
      async execute(statement, params) {
        try {
          if (injection?.pattern.test(statement)) {
            const { label } = injection;
            injection = undefined;
            throw Object.assign(new Error(label), { code: 'P43_INJECTED' });
          }
          const running = conn.execute({ sql: statement, timeout: 12000 }, params);
          if (beforeLock && /^SELECT status FROM users .* FOR UPDATE$/.test(statement)) {
            const { reached } = beforeLock;
            beforeLock = undefined;
            event('competing_lock_query_dispatched', { connectionId, statement });
            reached.resolve(connectionId);
          }
          const result = await running;
          event('api_sql', { connectionId, statement, outcome: Array.isArray(result[0])
            ? {
                rows: result[0].length,
                ...(statement === 'SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id'
                  && { insertedId: result[0][0]?.id }),
              }
            : { affectedRows: result[0].affectedRows } });
          return result;
        } catch (error) {
          event('api_sql_error', { connectionId, statement, error: errorSummary(error) });
          throw error;
        }
      },
      async commit() {
        if (beforeCommit) {
          const point = beforeCommit;
          beforeCommit = undefined;
          event('first_commit_gated', { connectionId });
          point.reached.resolve(connectionId);
          await deadline(point.release.promise, 'release first commit', 12000);
        }
        await control(conn, 'commit');
        event('api_commit', { connectionId });
      },
      async rollback() {
        try {
          await control(conn, 'rollback');
          event('api_rollback', { connectionId });
        } catch (error) {
          conn.destroy();
          event('api_rollback_failed', { connectionId, error: errorSummary(error) });
          throw error;
        }
      },
      release() {
        activeConnections.delete(conn);
        conn.release();
      },
    };
  },
};

const nextSku = () => `${skuPrefix}${++skuNumber}`;
const mainStore = () => fixture.stores[0];

async function create(scope = mainStore(), fields = {}) {
  const { body } = await expect({ path: route(scope), method: 'POST', status: 201,
    body: { sku: nextSku(), name: marker, price: '0.10', ...fields } });
  assert.match(body.product.id, /^[1-9]\d*$/);
  return body.product.id;
}

async function state(scope, id, conn = pool) {
  const key = [scope.tenant, scope.id, id];
  const where = 'tenant_id=? AND store_id=? AND product_id=?';
  const [product] = await sql(conn, `SELECT CAST(id AS CHAR) id, name, sku, CAST(price AS CHAR) price,
    currency, active, CAST(category_id AS CHAR) categoryId FROM products WHERE tenant_id=? AND store_id=? AND id=?`, key);
  const inventory = await sql(conn, `SELECT quantity_on_hand onHand, reserved_quantity reserved FROM inventory WHERE ${where}`, key);
  const movements = await sql(conn, `SELECT movement_type type, CAST(quantity_delta AS CHAR) delta,
    CAST(actor_user_id AS CHAR) actor FROM inventory_movements WHERE ${where} ORDER BY id`, key);
  const images = await sql(conn, `SELECT CAST(id AS CHAR) id, position, content_type contentType,
    OCTET_LENGTH(image_data) byteLength, SHA2(image_data,256) sha256, CAST(created_at AS CHAR) createdAt,
    CAST(updated_at AS CHAR) updatedAt FROM product_media WHERE ${where} ORDER BY position`, key);
  const audit = await sql(conn, `SELECT action, CAST(actor_user_id AS CHAR) actor, details
    FROM audit_logs WHERE tenant_id=? AND entity_type='product' AND entity_id=? ORDER BY id`, [scope.tenant, id]);
  return { product: product ?? null, inventory, movements, images, audit };
}

function equal(label, actual, expected) {
  event('assertion', { label, expected, actual });
  assert.deepEqual(actual, expected, label);
}

async function expectInjected(pattern, label, options) {
  assert.equal(injection, undefined);
  const startIndex = evidence.events.length;
  injection = { pattern, label };
  try {
    await expect({ ...options, status: 500 });
    assert.equal(injection, undefined, 'The intended write must reach the injection point');
    const events = evidence.events.slice(startIndex);
    const failure = events.find(entry => entry.type === 'api_sql_error' && entry.error.code === 'P43_INJECTED');
    assert.ok(failure, 'Injected failure must be recorded');
    assert.ok(events.some(entry => entry.type === 'api_rollback' && entry.connectionId === failure.connectionId));
    return events;
  } finally {
    injection = undefined;
  }
}

function assertAudits(snapshot, id, actions) {
  equal(`Committed audit actions for ${id}`, snapshot.audit.map(row => row.action), actions);
}

const mediaPath = (scope, id) => `${route(scope, id)}/media`;

async function upload(scope, id, photo = photos[1]) {
  const { body } = await expect({ path: mediaPath(scope, id), method: 'POST', status: 201, photo });
  assert.match(body.image.id, /^[1-9]\d*$/);
  return body.image.id;
}

function checkGallery(label, actual, images) {
  equal(label, actual, {
    images: images.map(({ id, position, contentType, byteLength }) =>
      ({ id, position, contentType, byteLength: Number(byteLength) })),
    primaryImageId: images[0]?.id ?? null,
  });
}

async function makeGallery(scope, count) {
  const id = await create(scope);
  for (let i = 0; i < count; i++) await upload(scope, id, photos[i]);
  return id;
}

async function imageFixtures() {
  const formats = ['jpeg', 'png', 'webp', 'png', 'jpeg', 'webp'];
  const colors = ['red', 'blue', 'green', 'yellow', 'purple', 'black'];
  return Promise.all(formats.map(async (format, index) => ({
    type: `image/${format}`,
    bytes: await sharp({ create: { width: 40 + index, height: 20, channels: 3, background: colors[index] } })
      .toFormat(format).toBuffer(),
  })));
}

async function dbCount(statement, params) {
  const [{ count }] = await sql(pool, statement, params);
  return Number(count);
}

async function scopeAuditCount(scope) {
  return dbCount("SELECT COUNT(*) count FROM audit_logs WHERE tenant_id=? AND entity_type='product'", [scope.tenant]);
}

async function optionalLockObservation(waiter, blocker) {
  // Capture a raw wait before attempting to resolve its lock metadata. This
  // also retains raw matches when a data_locks row disappears during the join.
  const started = performance.now();
  let polls = 0;
  try {
    const threads = await deadline(sql(pool, `SELECT /*+ MAX_EXECUTION_TIME(350) */ THREAD_ID threadId,
      PROCESSLIST_ID connectionId FROM performance_schema.threads WHERE PROCESSLIST_ID IN (?,?)`,
    [waiter, blocker]), 'Performance Schema thread lookup', 450);
    const threadByConnection = new Map(threads.map(row => [String(row.connectionId), row.threadId]));
    const a = threadByConnection.get(String(waiter));
    const b = threadByConnection.get(String(blocker));
    assert.ok(a && b, 'Performance Schema did not expose both connection threads');
    do {
      polls++;
      const waits = await deadline(sql(pool, `SELECT /*+ MAX_EXECUTION_TIME(350) */
        ENGINE engine, REQUESTING_THREAD_ID waiterThread, BLOCKING_THREAD_ID blockerThread,
        REQUESTING_ENGINE_LOCK_ID waitingLock, BLOCKING_ENGINE_LOCK_ID blockingLock
        FROM performance_schema.data_lock_waits WHERE ENGINE='INNODB' AND (
          (REQUESTING_THREAD_ID=? AND BLOCKING_THREAD_ID=?)
          OR (REQUESTING_THREAD_ID=? AND BLOCKING_THREAD_ID=?)) LIMIT 10`, [a, b, b, a]),
      'Performance Schema raw wait lookup', 450);
      if (waits.length) {
        event('lock_diagnostic', { outcome: 'observed', waiter, blocker, threads, waits, polls,
          elapsedMs: performance.now() - started });
        const ids = [...new Set(waits.flatMap(row => [row.waitingLock, row.blockingLock]))];
        try {
          const locks = await deadline(sql(pool, `SELECT /*+ MAX_EXECUTION_TIME(350) */ ENGINE_LOCK_ID lockId,
            OBJECT_SCHEMA schemaName, OBJECT_NAME tableName, INDEX_NAME indexName, LOCK_MODE mode, LOCK_STATUS status
            FROM performance_schema.data_locks WHERE ENGINE='INNODB'
            AND ENGINE_LOCK_ID IN (${ids.map(() => '?').join(',')}) LIMIT 20`, ids),
          'Performance Schema lock details', 450);
          event('lock_details', { waiter, blocker, locks });
        } catch (error) {
          event('lock_detail_error', { waiter, blocker, error: errorSummary(error) });
        }
        return;
      }
      await delay(25);
    } while (performance.now() - started < 400);
    event('lock_diagnostic', { outcome: 'not_observed', waiter, blocker, threads, polls,
      elapsedMs: performance.now() - started });
  } catch (error) {
    event('lock_diagnostic', { outcome: 'unavailable', waiter, blocker, polls, error: errorSummary(error),
      elapsedMs: performance.now() - started });
  }
}

async function drainApi() {
  const end = performance.now() + 26000;
  await deadline(Promise.allSettled([...requests]), 'settle API requests', 26000);
  // A client timeout can occur before its HTTP handler releases the DB lease.
  while (activeConnections.size && performance.now() < end) await delay(25);
  assert.equal(activeConnections.size, 0, 'API database leases did not settle');
}

async function race(scope, id, firstOptions, secondOptions, checkFinal) {
  assert.equal(beforeCommit, undefined);
  assert.equal(beforeLock, undefined);
  const baseline = await state(scope, id);
  const gate = { reached: deferred(), release: deferred() };
  const entry = { reached: deferred() };
  beforeCommit = gate;
  const first = request(firstOptions);
  let second, observer, settled, failure;
  let secondPending = false;
  try {
    const blocker = await deadline(gate.reached.promise, 'first API mutation reached pre-commit gate');
    observer = await connection();
    assert.notEqual(observer.threadId, blocker);
    event('observer_connection', { connectionId: observer.threadId, writer: blocker });
    equal('Uncommitted state is invisible to independent connection', await state(scope, id, observer), baseline);

    beforeLock = entry;
    second = request({ ...secondOptions, actor: fixture.users[1] });
    secondPending = true;
    second.then(() => { secondPending = false; }, () => { secondPending = false; });
    const waiter = await deadline(entry.reached.promise, 'second API mutation dispatched its first locking query');
    assert.notEqual(waiter, blocker);
    assert.notEqual(waiter, observer.threadId);
    await optionalLockObservation(waiter, blocker);
    equal('Competing request is pending before the first commit is released', secondPending, true);
  } catch (error) {
    failure = error;
  } finally {
    beforeCommit = undefined;
    beforeLock = undefined;
    gate.release.resolve();
    try {
      settled = await Promise.allSettled(second ? [first, second] : [first]);
      await drainApi();
      if (observer) {
        event('race_settled_state', { outcomes: settled.map(result => result.status === 'fulfilled'
          ? { status: result.value.status, body: result.value.body } : { error: errorSummary(result.reason) }),
          final: await state(scope, id, observer) });
      }
    } catch (error) {
      event('race_settlement_error', { error: errorSummary(error) });
      failure ??= error;
    } finally {
      observer?.release();
    }
  }
  if (failure) throw failure;
  assert.equal(settled.length, 2);
  const [one, two] = settled.map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
  equal('Serialized HTTP outcomes', [one.status, two.status], [firstOptions.status, secondOptions.status]);
  await checkFinal(await state(scope, id), baseline);
}

const scenarios = [
  ['Opening stock, exact decimal, normalization and native SKU conflict', ['T03', 'T04'], async () => {
    const scope = mainStore();
    for (const opening of [0, 7]) {
      const sku = nextSku();
      const price = '99999999999.99';
      const { body: { product } } = await expect({ path: route(scope), method: 'POST', status: 201,
        body: { sku: sku.toLowerCase(), name: marker, price, initialQuantity: opening } });
      const persisted = await state(scope, product.id);
      equal('Persisted product, inventory and opening movement', {
        product: persisted.product, inventory: persisted.inventory, movements: persisted.movements,
      }, {
        product: { id: product.id, name: marker, sku, price, currency: 'EUR', active: 0, categoryId: null },
        inventory: [{ onHand: opening, reserved: 0 }],
        movements: opening ? [{ type: 'restock', delta: String(opening), actor: fixture.users[0] }] : [],
      });
      assertAudits(persisted, product.id, ['product_created']);
      equal('Opening audit details', persisted.audit[0].details, { storeId: scope.id, initialQuantity: opening });
      const { body } = await expect({ path: route(scope, product.id), status: 200 });
      equal('HTTP exact product and readback', body.product, product);
      const startIndex = evidence.events.length;
      await expect({ path: route(scope), method: 'POST', status: 409, body: { sku, name: marker, price: '1.00' } });
      assert.ok(evidence.events.slice(startIndex).some(entry => entry.type === 'api_sql_error' && entry.error.errno === 1062));
      equal('Duplicate leaves product and audit unchanged', await state(scope, product.id), persisted);
    }
  }],
  ['Product creation rolls back required writes and audit', ['T04'], async () => {
    const scope = mainStore();
    for (const [pattern, label] of [
      [/^INSERT INTO inventory \(/, 'inventory insert'], [/^INSERT INTO inventory_movements\b/, 'movement insert'],
      [/^INSERT INTO audit_logs\b/, 'product audit insert'],
    ]) {
      const sku = nextSku();
      const before = await scopeAuditCount(scope);
      const events = await expectInjected(pattern, label, {
        path: route(scope), method: 'POST', body: { sku, name: marker, price: '3.75', initialQuantity: 6 },
      });
      const id = events.find(entry => entry.type === 'api_sql' && entry.outcome.insertedId)?.outcome.insertedId;
      assert.match(id, /^[1-9]\d*$/, 'Product insert must have happened inside the failed transaction');
      const count = await dbCount('SELECT COUNT(*) count FROM products WHERE tenant_id=? AND store_id=? AND sku=?',
        [scope.tenant, scope.id, sku]);
      equal('No committed candidate product or audit after failure', [count, await scopeAuditCount(scope)], [0, before]);
      equal('Rolled-back ID has no parent, inventory, movement, media, or audit', await state(scope, id),
        { product: null, inventory: [], movements: [], images: [], audit: [] });
    }
  }],
  ['Category integrity, activation and seller scope', ['T03', 'T04'], async () => {
    const [scope, sibling, other] = fixture.stores;
    const id = await create(scope, { categoryId: scope.categoryId });
    const before = await state(scope, id);
    assert.equal(before.product.categoryId, scope.categoryId);
    await expect({ path: route(sibling, id), method: 'PATCH', body: { active: true }, status: 404 });
    await expect({ path: route(other, id), status: 404 });
    await expect({ path: route(other), actor: fixture.users[1], status: 403 });
    for (const categoryId of [sibling.categoryId, other.categoryId]) {
      await expect({ path: route(scope, id), method: 'PATCH', body: { categoryId }, status: 400 });
    }
    await assert.rejects(transaction('negative control: native cross-store category FK', conn => sql(conn,
      'UPDATE products SET category_id=? WHERE tenant_id=? AND store_id=? AND id=?',
      [sibling.categoryId, scope.tenant, scope.id, id])), error =>
      error.errno === 1452 && errorSummary(error).constraint === 'fk_products_category');
    equal('Rejected mutations leave persisted product unchanged', await state(scope, id), before);
    for (const active of [true, false]) {
      await expect({ path: route(scope, id), actor: fixture.users[1], method: 'PATCH', body: { active }, status: 200 });
      equal('Persisted activation', (await state(scope, id)).product.active, Number(active));
    }
    assertAudits(await state(scope, id), id, ['product_created', 'product_updated', 'product_updated']);
    const suspendedId = await create(sibling);
    assert.ok((await state(sibling, suspendedId)).product);
  }],
  ['Currency consistency and store currency drift', ['T03', 'T04'], async () => {
    const scope = fixture.stores[1];
    const sku = nextSku();
    const beforeAudit = await scopeAuditCount(scope);
    await expect({ path: route(scope), method: 'POST', status: 400,
      body: { name: marker, sku, price: '1.00', currency: 'USD' } });
    equal('Rejected currency assertion creates neither product nor audit', [
      await dbCount('SELECT COUNT(*) count FROM products WHERE tenant_id=? AND store_id=? AND sku=?', [scope.tenant, scope.id, sku]),
      await scopeAuditCount(scope),
    ], [0, beforeAudit]);
    const id = await create(scope, { active: true, currency: 'EUR' });
    const item = route(scope, id);
    await expect({ path: item, method: 'PATCH', body: { price: '1.20', currency: 'EUR' }, status: 200 });
    const priced = await state(scope, id);
    const changeCurrency = currency => transaction('isolated store currency fixture update', conn => sql(conn,
      'UPDATE stores SET currency=? WHERE tenant_id=? AND id=? AND name=?', [currency, scope.tenant, scope.id, marker]));
    try {
      assert.equal((await changeCurrency('USD')).affectedRows, 1);
      await expect({ path: item, method: 'PATCH', body: { price: '7.00', currency: 'USD' }, status: 409 });
      equal('Rejected repricing preserves denomination and audit', await state(scope, id), priced);
      await expect({ path: item, method: 'PATCH', body: { active: false }, status: 200 });
      const { product } = await state(scope, id);
      equal('Deactivation leaves the original monetary value', [product.active, product.currency, product.price], [0, 'EUR', '1.20']);
    } finally {
      await changeCurrency('EUR');
    }
  }],
  ['Eligible deletion and protected product references', ['T03', 'T04'], async () => {
    const scope = mainStore();
    const eligible = await create(scope);
    await expect({ path: route(scope, eligible), method: 'DELETE', status: 204 });
    const deleted = await state(scope, eligible);
    equal('Deleted product and empty dependent state', [deleted.product, deleted.inventory, deleted.movements, deleted.images],
      [null, [], [], []]);
    assertAudits(deleted, eligible, ['product_created', 'product_deleted']);
    for (const blocker of ['on-hand', 'reserved', 'movement', 'cart', 'order', 'missing inventory']) {
      const id = await create(scope);
      const key = [scope.tenant, scope.id, id];
      const where = 'tenant_id=? AND store_id=? AND product_id=?';
      await transaction(`fixture blocker: ${blocker}`, async conn => {
        if (blocker === 'on-hand' || blocker === 'reserved') {
          assert.equal((await sql(conn, `UPDATE inventory SET quantity_on_hand=1, reserved_quantity=? WHERE ${where}`,
            [Number(blocker === 'reserved'), ...key])).affectedRows, 1);
        } else if (blocker === 'movement') {
          await insert(conn, `INSERT INTO inventory_movements
            (tenant_id,store_id,product_id,movement_type,quantity_delta) VALUES (?,?,?,'adjustment',1)`, key);
        } else if (blocker === 'cart') {
          await insert(conn, 'INSERT INTO cart_items (tenant_id,store_id,product_id,cart_id,quantity) VALUES (?,?,?,?,1)',
            [...key, fixture.cart]);
        } else if (blocker === 'order') {
          await insert(conn, `INSERT INTO order_items
            (tenant_id,store_id,product_id,order_id,product_name_snapshot,sku_snapshot,unit_price,currency,quantity,line_total)
            SELECT tenant_id,store_id,id,?,name,sku,1.00,'EUR',1,1.00 FROM products
            WHERE tenant_id=? AND store_id=? AND id=?`, [fixture.order, ...key]);
        } else {
          assert.equal((await sql(conn, `DELETE FROM inventory WHERE ${where}`, key)).affectedRows, 1);
        }
      });
      if (blocker === 'missing inventory') {
        const { body } = await expect({ path: route(scope, id), status: 200 });
        equal('Legacy missing inventory is exposed as null', body.product.inventory, null);
      }
      const before = await state(scope, id);
      await expect({ path: route(scope, id), method: 'DELETE', status: 409 });
      equal(`Protected ${blocker} leaves committed state unchanged`, await state(scope, id), before);
      if (blocker === 'cart' || blocker === 'order') {
        const table = blocker === 'cart' ? 'cart_items' : 'order_items';
        equal('Protected business reference retained', await dbCount(`SELECT COUNT(*) count FROM ${table} WHERE ${where}`, key), 1);
      }
    }
  }],
  ['WebP round-trip, capacity, reorder, replacement and cascade', ['T03', 'T04'], async () => {
    const scope = mainStore();
    const id = await makeGallery(scope, 5);
    const path = mediaPath(scope, id);
    const before = await state(scope, id);
    equal('Five persisted positions', before.images.map(row => row.position), [1, 2, 3, 4, 5]);
    for (const [index, row] of before.images.entries()) {
      const result = await expect({ path: `${path}/${row.id}`, status: 200 });
      const { info } = await sharp(result.bytes).raw().toBuffer({ resolveWithObject: true });
      assert.ok(result.bytes.length > 0 && result.bytes.length <= 262144);
      equal('Persisted WebP and HTTP binary round-trip', {
        header: result.type, storedMime: row.contentType, format: (await sharp(result.bytes).metadata()).format,
        width: info.width, height: info.height, hash: digest(result.bytes), length: result.bytes.length,
        cache: result.headers.get('cache-control'), nosniff: result.headers.get('x-content-type-options'),
      }, {
        header: 'image/webp', storedMime: 'image/webp', format: 'webp', width: 40 + index, height: 20,
        // The driver can return the SQL length as a string. Stored media is
        // capped at 262,144 bytes, so this numeric conversion is exact.
        hash: row.sha256, length: Number(row.byteLength), cache: 'private, no-store', nosniff: 'nosniff',
      });
    }
    checkGallery('Ordered metadata and primary image', (await expect({ path, status: 200 })).body, before.images);
    await expect({ path, method: 'POST', photo: photos[5], status: 409 });
    equal('Sixth image makes no committed change', await state(scope, id), before);

    const expected = [...before.images].reverse().map((row, i) => ({ ...row, position: i + 1 }));
    const reordered = await expect({ path: `${path}/order`, method: 'PATCH', status: 200,
      body: { imageIds: expected.map(row => row.id) } });
    checkGallery('Reorder returns changed primary', reordered.body, expected);
    const ordered = await state(scope, id);
    equal('Full reorder preserves IDs, hashes, sizes and timestamps', ordered.images, expected);
    const foreignProduct = await makeGallery(scope, 1);
    const foreign = (await state(scope, foreignProduct)).images[0].id;
    const ids = expected.map(row => row.id);
    for (const invalid of [ids.slice(1), [foreign, ...ids.slice(1)], [ids[1], ...ids.slice(1)]]) {
      await expect({ path: `${path}/order`, method: 'PATCH', status: 400, body: { imageIds: invalid } });
      equal('Invalid reorder leaves state unchanged', await state(scope, id), ordered);
    }
    const replacedId = expected[2].id;
    await expect({ path: `${path}/${replacedId}`, method: 'PUT', photo: photos[5], status: 200 });
    const replaced = (await state(scope, id)).images[2];
    equal('Replacement preserves ID, slot and creation time',
      [replaced.id, replaced.position, replaced.createdAt], [replacedId, 3, expected[2].createdAt]);
    assert.notEqual(replaced.sha256, expected[2].sha256);
    assert.equal(digest((await expect({ path: `${path}/${replacedId}`, status: 200 })).bytes), replaced.sha256);
    await expect({ path: `${path}/${expected[0].id}`, method: 'DELETE', status: 204 });
    const compacted = await state(scope, id);
    equal('Delete compacts and changes primary', compacted.images.map(row => [row.id, row.position]),
      expected.slice(1).map((row, index) => [row.id, index + 1]));
    checkGallery('Compacted gallery read', (await expect({ path, status: 200 })).body, compacted.images);
    await expect({ path: route(scope, id), method: 'DELETE', status: 204 });
    const deleted = await state(scope, id);
    equal('Product deletion cascades all remaining media', [deleted.product, deleted.inventory, deleted.images], [null, [], []]);
    assertAudits(deleted, id, ['product_created', ...Array(5).fill('product_media_uploaded'),
      'product_media_reordered', 'product_media_replaced', 'product_media_deleted', 'product_deleted']);
  }],
  ['Media scope and audit rollback on all mutation types', ['T03', 'T04'], async () => {
    const [scope, sibling, other] = fixture.stores;
    const id = await makeGallery(scope, 2);
    const foreign = await create(scope);
    const path = mediaPath(scope, id);
    const before = await state(scope, id);
    const imageId = before.images[0].id;
    await expect({ path: mediaPath(sibling, id), status: 404 });
    await expect({ path: mediaPath(other, id), status: 404 });
    await expect({ path: mediaPath(other, id), actor: fixture.users[1], status: 403 });
    await expect({ path: `${mediaPath(scope, foreign)}/${imageId}`, status: 404 });
    await expect({ path: `${mediaPath(scope, foreign)}/${imageId}`, method: 'DELETE', status: 404 });
    for (const [label, options] of [
      ['upload', { path, method: 'POST', photo: photos[2] }],
      ['replacement', { path: `${path}/${imageId}`, method: 'PUT', photo: photos[2] }],
      ['reorder', { path: `${path}/order`, method: 'PATCH', body: { imageIds: before.images.map(row => row.id).reverse() } }],
      ['deletion', { path: `${path}/${imageId}`, method: 'DELETE' }],
    ]) {
      await expectInjected(/^INSERT INTO audit_logs\b/, `media audit after ${label}`, options);
      equal(`Committed gallery unchanged after failed ${label} audit`, await state(scope, id), before);
    }
  }],
  ['Two uploads competing for the fifth slot', ['T03', 'T04', 'T05'], async () => {
    const scope = mainStore();
    const id = await makeGallery(scope, 4);
    const path = mediaPath(scope, id);
    await race(scope, id,
      { path, method: 'POST', status: 201, photo: photos[4] },
      { path, method: 'POST', status: 409, photo: photos[5] }, (after, before) => {
        equal('Previously committed slots retained', after.images.slice(0, 4), before.images);
        equal('Exactly five slots and one additional audit',
          [after.images.map(row => row.position), after.audit.slice(before.audit.length).map(row => row.action)],
          [[1, 2, 3, 4, 5], ['product_media_uploaded']]);
      });
  }],
  ['Upload first, concurrent product deletion cascades the image', ['T03', 'T04', 'T05'], async () => {
    const scope = mainStore();
    const id = await create(scope);
    await race(scope, id,
      { path: mediaPath(scope, id), method: 'POST', status: 201, photo: photos[0] },
      { path: route(scope, id), method: 'DELETE', status: 204 }, (after, before) => {
        equal('No product, inventory or orphan media after serialized deletion',
          [after.product, after.inventory, after.images], [null, [], []]);
        equal('Commit-order audit actions', after.audit.slice(before.audit.length).map(row => row.action),
          ['product_media_uploaded', 'product_deleted']);
      });
  }],
  ['Deletion first, concurrent upload cannot create an orphan', ['T03', 'T04', 'T05'], async () => {
    const scope = mainStore();
    const id = await makeGallery(scope, 1);
    await race(scope, id,
      { path: route(scope, id), method: 'DELETE', status: 204 },
      { path: mediaPath(scope, id), method: 'POST', status: 404, photo: photos[1] }, (after, before) => {
        equal('No product, inventory or orphan media after rejected upload',
          [after.product, after.inventory, after.images], [null, [], []]);
        equal('Rejected upload adds no audit', after.audit.slice(before.audit.length).map(row => row.action), ['product_deleted']);
      });
  }],
  ['Full reorder first, concurrent media deletion compacts committed order', ['T04', 'T05'], async () => {
    const scope = mainStore();
    const id = await makeGallery(scope, 5);
    const path = mediaPath(scope, id);
    const initial = await state(scope, id);
    const target = [...initial.images].reverse();
    const deletedId = target[1].id;
    await race(scope, id,
      { path: `${path}/order`, method: 'PATCH', status: 200, body: { imageIds: target.map(row => row.id) } },
      { path: `${path}/${deletedId}`, method: 'DELETE', status: 204 }, (after, before) => {
        equal('Compaction follows committed reorder and preserves surviving content',
          after.images.map(({ id, position, sha256, createdAt }) => [id, position, sha256, createdAt]),
          target.filter(row => row.id !== deletedId).map((row, i) => [row.id, i + 1, row.sha256, row.createdAt]));
        equal('Commit-order gallery audits', after.audit.slice(before.audit.length).map(row => row.action),
          ['product_media_reordered', 'product_media_deleted']);
      });
  }],
];

async function cleanup() {
  if (!armed) return { required: false };
  // Freeze fixture IDs before deleting parents so post-commit checks remain
  // meaningful. Only marker-owned tenants, stores, users and products qualify.
  const deleted = await transaction('fixture cleanup', async conn => {
    const tenants = await sql(conn, 'SELECT id FROM tenants WHERE name=? AND slug IN (?,?) FOR UPDATE', [marker, ...tenantSlugs]);
    const users = await sql(conn, 'SELECT id FROM users WHERE full_name=? AND email IN (?,?,?) FOR UPDATE', [marker, ...emails]);
    const keys = {
      tenants: tenants.map(row => row.id), users: users.map(row => row.id),
    };
    const within = (column, values) => values.length ? `${column} IN (${values.map(() => '?').join(',')})` : 'FALSE';
    const find = (table, columns, where, params) =>
      sql(conn, `SELECT ${columns} FROM ${table} WHERE ${where} FOR UPDATE`, params);
    const tenantFilter = within('tenant_id', keys.tenants);
    const userFilter = within('user_id', keys.users);
    const storeSlugs = ['main', 'sibling', 'other'].map(suffix => `${marker}-${suffix}`);
    const stores = await find('stores', 'id', `${tenantFilter} AND name=? AND slug IN (?,?,?)`,
      [...keys.tenants, marker, ...storeSlugs]);
    const storeIds = stores.map(row => row.id);
    const storeFilter = within('store_id', storeIds);
    const scoped = `${tenantFilter} AND ${storeFilter}`;
    const scopeParams = [...keys.tenants, ...storeIds];
    const products = await find('products', 'id', `${scoped} AND name=? AND LEFT(sku,?)=?`,
      [...scopeParams, marker, skuPrefix.length, skuPrefix]);
    const productIds = products.map(row => row.id);
    const productFilter = within('product_id', productIds);
    const categories = await find('categories', 'id', `${scoped} AND name=? AND slug=?`, [...scopeParams, marker, marker]);
    const customers = await find('customers', 'id', userFilter, keys.users);
    const customerIds = customers.map(row => row.id);
    const customerFilter = within('customer_id', customerIds);
    const carts = await find('carts', 'id', customerFilter, customerIds);
    const orders = await find('orders', 'id', `${scoped} AND ${customerFilter} AND checkout_reference=?`,
      [...scopeParams, ...customerIds, fixture.orderReference ?? '']);
    const cartIds = carts.map(row => row.id);
    const orderIds = orders.map(row => row.id);
    const targets = {};
    targets.cart_items = await find('cart_items', 'id', `${scoped} AND ${productFilter} AND ${within('cart_id', cartIds)}`,
      [...scopeParams, ...productIds, ...cartIds]);
    targets.order_items = await find('order_items', 'id', `${scoped} AND ${productFilter} AND ${within('order_id', orderIds)}`,
      [...scopeParams, ...productIds, ...orderIds]);
    for (const table of ['inventory_movements', 'product_media', 'inventory']) {
      targets[table] = await find(table, table === 'inventory' ? 'product_id' : 'id',
        `${scoped} AND ${productFilter}`, [...scopeParams, ...productIds]);
    }
    targets.audit_logs = await find('audit_logs', 'id',
      `${tenantFilter} AND ${within('actor_user_id', keys.users)} AND entity_type='product'`,
      [...keys.tenants, ...keys.users]);
    Object.assign(targets, { products, categories, orders, carts, customers });
    targets.tenant_memberships = await find('tenant_memberships', 'tenant_id,user_id',
      `${tenantFilter} AND ${userFilter}`, [...keys.tenants, ...keys.users]);
    Object.assign(targets, { stores, tenants, users });

    for (const [table, rows] of Object.entries(targets)) {
      for (const row of rows) {
        const predicate = Object.keys(row).map(column => `${column}=?`).join(' AND ');
        assert.equal((await sql(conn, `DELETE FROM ${table} WHERE ${predicate}`, Object.values(row))).affectedRows, 1);
      }
      event('cleanup_delete', { table, rows });
    }
    return targets;
  });
  const remaining = {};
  for (const [table, rows] of Object.entries(deleted)) {
    remaining[table] = 0;
    for (const row of rows) {
      const predicate = Object.keys(row).map(column => `${column}=?`).join(' AND ');
      remaining[table] += await dbCount(`SELECT COUNT(*) count FROM ${table} WHERE ${predicate}`, Object.values(row));
    }
  }
  const rootRemainders = {
    tenants: await dbCount('SELECT COUNT(*) count FROM tenants WHERE name=? AND slug IN (?,?)', [marker, ...tenantSlugs]),
    users: await dbCount('SELECT COUNT(*) count FROM users WHERE full_name=? AND email IN (?,?,?)', [marker, ...emails]),
  };
  const verified = [...Object.values(remaining), ...Object.values(rootRemainders)].every(count => count === 0);
  return { verified, remaining, rootRemainders };
}

async function run() {
  assert.equal(process.argv.length, 2, 'No host, database, account, or password command-line arguments are accepted');
  assert.equal(Boolean(process.stdin.isTTY), false, 'Supply the local account password through stdin');
  const password = readFileSync(0, 'utf8');
  assert.ok(password && !/[\r\n]/.test(password), 'Expected a nonempty password without a newline');
  pool = mysql.createPool({
    socketPath, database, user: account, password, supportBigNumbers: true, bigNumberStrings: true,
    connectionLimit: 8, connectTimeout: 5000, multipleStatements: false,
  });
  const { createApp } = await import(join(root, 'apps/api/src/app.js'));
  await preflight();
  photos = await imageFixtures();
  await seed();
  server = createApp({ db: adapter, jwtSecret: secret }).listen(0, '127.0.0.1');
  await deadline(new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  }), 'local HTTP listener');
  base = `http://127.0.0.1:${server.address().port}`;

  for (const [index, [name, , work]] of scenarios.entries()) {
    currentCase = name;
    const record = evidence.cases[index];
    try {
      await work();
      record.status = 'passed';
    } catch (error) {
      record.status = 'failed';
      record.error = errorSummary(error);
    } finally {
      injection = undefined;
      await drainApi();
      currentCase = undefined;
    }
  }
}

evidence.cases = scenarios.map(([name, topics]) => ({ name, topics, status: 'unexecuted' }));
const failures = [];
try {
  await run();
} catch (error) {
  failures.push({ phase: 'run', error: errorSummary(error) });
} finally {
  beforeCommit?.release.resolve();
  beforeCommit = undefined;
  beforeLock = undefined;
  try {
    await drainApi();
    if (server) await deadline(new Promise(resolve => server.close(resolve)), 'close HTTP listener');
    evidence.cleanup = await cleanup();
    if (evidence.cleanup.verified === false) failures.push({ phase: 'cleanup', error: { code: 'FIXTURES_REMAIN' } });
  } catch (error) {
    evidence.cleanup ??= { verified: false, marker };
    failures.push({ phase: 'cleanup', error: errorSummary(error) });
    server?.closeAllConnections();
    server?.close();
    for (const conn of activeConnections) conn.destroy();
  }
  try {
    if (pool) await deadline(pool.end(), 'close MySQL pool');
  } catch (error) {
    failures.push({ phase: 'pool shutdown', error: errorSummary(error) });
  }
  const totals = { passed: 0, failed: 0, skipped: 0, unexecuted: 0 };
  for (const record of evidence.cases) totals[record.status]++;
  const lockObservations = { observed: 0, not_observed: 0, unavailable: 0 };
  for (const entry of evidence.events) {
    if (entry.type === 'lock_diagnostic') lockObservations[entry.outcome]++;
  }
  Object.assign(evidence, { finishedAt: new Date().toISOString(), totals, lockObservations, failures });
  const file = join(root, 'docs/db102/evidence', `${marker}.json`);
  await writeFile(file, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  for (const record of evidence.cases) console.log(`${record.status.toUpperCase()} ${record.name}`);
  console.log(`${totals.passed} passed, ${totals.failed} failed, ${totals.skipped} skipped, ${totals.unexecuted} unexecuted; ${failures.length} runner errors. Evidence: ${file}`);
  if (totals.failed || totals.unexecuted || failures.length) process.exitCode = 1;
}
