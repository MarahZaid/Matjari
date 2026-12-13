#!/usr/bin/env node
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '../..');
const require = createRequire(join(root, 'apps/api/package.json'));
const mysql = require('mysql2/promise');
const jwt = require('jsonwebtoken');
const database = 'matjari_dev';
const socketPath = '/run/mysqld/mysqld.sock';
const marker = `p35-${randomUUID().replaceAll('-', '')}`;
const highId = '9007199254740993';
const secret = randomBytes(32).toString('hex');
const startedAt = performance.now();
const lockPredicate = "w.ENGINE='INNODB' AND req.OBJECT_SCHEMA=DATABASE() AND req.OBJECT_NAME='categories' AND wt.PROCESSLIST_ID=? AND bt.PROCESSLIST_ID=?";
const scenarioPlan = [
  ['Explicit BIGINT fixture', ['T03']],
  ['CRUD, owner/seller, suspended store and audit', ['T03', 'T04']],
  ['tenant/store isolation and direct scoped FK rejection', ['T03']],
  ['Arabic fallback, real collation and unique key', ['T03']],
  ['active and inactive product deletion conflicts', ['T03', 'T04']],
  ['injected audit failure rolls back real mutation', ['T04']],
  ['assignment commits before category deletion', ['T03', 'T04', 'T05']],
  ['category deletion commits before assignment', ['T03', 'T04', 'T05']],
  ['seller revoked after middleware before mutation lock', ['T03', 'T04', 'T05']],
];
const evidence = {
  started: new Date().toISOString(), marker,
  cases: scenarioPlan.map(([name, topics]) => ({ name, topics, outcome: 'unexecuted' })),
  events: [],
  fixtures: {}, cleanup: null, limitations: [
    'Single local MySQL 8.0.46 integration run. No MySQL 8.4 result.',
    'Audit failure is injected in the adapter before SQL, with real MySQL rollback.',
    'Product assignment uses direct SQL because product write endpoints are outside this scope.',
  ],
};
let pool, server, base, hook, armed = false, activeCase;
let runBigintFixture = false;
const requests = new Set();
const gates = new Set();
const fixture = evidence.fixtures;
const lockTimeout = 8;

function event(type, details = {}) {
  evidence.events.push({
    sequence: evidence.events.length + 1, elapsedMs: performance.now() - startedAt,
    at: new Date().toISOString(), case: activeCase, type, ...details,
  });
}

function sqlError(error) {
  const message = error.sqlMessage ?? '';
  const fk = message.match(/\bCONSTRAINT `([a-zA-Z0-9_]+)` FOREIGN KEY\b/);
  return {
    code: error.code ?? 'RUNNER_ERROR', errno: error.errno, sqlState: error.sqlState,
    constraint: fk?.[1],
    ...(fk?.[1] === 'fk_products_category' && { sqlMessage: message }),
  };
}

async function query(conn, sql, params = []) {
  const [rows] = await conn.execute(sql, params);
  return rows;
}

async function configuredConnection() {
  const conn = await pool.getConnection();
  try {
    await query(conn, `SET SESSION innodb_lock_wait_timeout = ${lockTimeout}`);
    const [session] = await query(conn, 'SELECT DATABASE() db, @@SESSION.foreign_key_checks fk');
    assert.equal(session.db, database);
    assert.equal(Number(session.fk), 1);
    return conn;
  } catch (error) {
    conn.destroy();
    throw error;
  }
}

async function transaction(label, work) {
  const conn = await configuredConnection();
  try {
    await conn.beginTransaction();
    event('begin', { label, connectionId: conn.threadId });
    const result = await work(conn);
    await conn.commit();
    event('commit', { label, connectionId: conn.threadId });
    return result;
  } catch (error) {
    try {
      await conn.rollback();
      event('rollback', { label, connectionId: conn.threadId, error: sqlError(error) });
    } catch {
      conn.destroy();
      event('rollback_failed', { label, connectionId: conn.threadId });
    }
    throw error;
  } finally {
    conn.release();
  }
}

async function preflight(user) {
  const [identity] = await query(pool, `SELECT DATABASE() db, @@hostname host, VERSION() version,
    @@socket socket, @@SESSION.foreign_key_checks fk, @@SESSION.sql_mode sqlMode,
    @@SESSION.transaction_isolation isolationLevel, CURRENT_USER() authenticatedAccount`);
  assert.equal(identity.db, database);
  assert.equal(identity.host.toLowerCase(), 'desktop-feqilqq');
  assert.match(identity.version, /^8\.0\.46(?:[-+].*)?$/);
  assert.ok([socketPath, '/var/run/mysqld/mysqld.sock'].includes(identity.socket));
  assert.equal(Number(identity.fk), 1);
  assert.equal(identity.authenticatedAccount, `${user}@localhost`);
  assert.match(identity.sqlMode, /(?:^|,)STRICT_(?:TRANS|ALL)_TABLES(?:,|$)/);
  evidence.environment = identity;

  const tables = ['users', 'tenants', 'stores', 'tenant_memberships', 'categories', 'products', 'audit_logs'];
  evidence.schema = {};
  for (const table of tables) {
    const [row] = await query(pool, `SHOW CREATE TABLE ${table}`);
    const ddl = row['Create Table'];
    assert.match(ddl, /ENGINE=InnoDB\b/);
    evidence.schema[table] = ddl;
  }
  const { categories, products, audit_logs: audit } = evidence.schema;
  assert.match(categories, /`id` bigint unsigned NOT NULL AUTO_INCREMENT/);
  assert.match(categories, /`name` varchar\(120\) NOT NULL/);
  assert.match(categories, /`slug` varchar\(140\) NOT NULL/);
  const [slug] = await query(pool, `SELECT collation_name collation FROM information_schema.columns
    WHERE table_schema=DATABASE() AND table_name='categories' AND column_name='slug'`);
  assert.equal(slug.collation, 'utf8mb4_0900_ai_ci');
  assert.match(categories, /UNIQUE KEY `uq_categories_scope_id` \(`tenant_id`,`store_id`,`id`\)/);
  assert.match(categories, /UNIQUE KEY `uq_categories_store_slug` \(`store_id`,`slug`\)/);
  assert.match(categories, /CONSTRAINT `fk_categories_store` FOREIGN KEY \(`tenant_id`, `store_id`\) REFERENCES `stores` \(`tenant_id`, `id`\)/);
  assert.match(products, /`category_id` bigint unsigned DEFAULT NULL/);
  assert.match(products, /CONSTRAINT `fk_products_category` FOREIGN KEY \(`tenant_id`, `store_id`, `category_id`\) REFERENCES `categories` \(`tenant_id`, `store_id`, `id`\) ON DELETE RESTRICT/);
  assert.match(products, /CONSTRAINT `chk_products_sku_format` CHECK/);
  assert.match(products, /CONSTRAINT `chk_products_active` CHECK/);
  assert.match(audit, /`details` json/);
  // Probe the exact diagnostics used for races before creating any data.
  await lockRows(0, 0);
  if (runBigintFixture) {
    assert.equal((await query(pool, 'SELECT id FROM categories WHERE id=?', [highId])).length, 0,
      'Reserved BIGINT fixture ID is occupied');
  }
  assert.equal((await query(pool, 'SELECT id FROM tenants WHERE slug IN (?, ?)', tenantSlugs())).length, 0);
  assert.equal((await query(pool, 'SELECT id FROM users WHERE email IN (?, ?)', userEmails())).length, 0);
}

const tenantSlugs = () => [`${marker}-a`, `${marker}-b`];
const userEmails = () => [`owner-${marker}@example.test`, `seller-${marker}@example.test`];

async function insert(conn, sql, params) {
  const result = await query(conn, sql, params);
  assert.equal(result.affectedRows, 1);
  const [{ id }] = await query(conn, 'SELECT CAST(LAST_INSERT_ID() AS CHAR) id');
  return id;
}

async function seed() {
  armed = true;
  await transaction('setup', async conn => {
    fixture.tenants = [];
    for (const slug of tenantSlugs()) {
      fixture.tenants.push(await insert(conn, 'INSERT INTO tenants (name,slug) VALUES (?,?)', [marker, slug]));
    }
    fixture.users = [];
    for (const email of userEmails()) {
      fixture.users.push(await insert(conn,
        'INSERT INTO users (full_name,email,password_hash) VALUES (?,?,?)', [marker, email, 'unusable-fixture']));
    }
    const [a, b] = fixture.tenants;
    const [owner, seller] = fixture.users;
    fixture.memberships = [[a, owner, 'owner'], [a, seller, 'seller'], [b, owner, 'owner']];
    for (const membership of fixture.memberships) {
      await query(conn, 'INSERT INTO tenant_memberships (tenant_id,user_id,role) VALUES (?,?,?)', membership);
    }
    fixture.stores = [];
    for (const [tenant, suffix, status] of [[a, 'a1', 'active'], [a, 'a2', 'suspended'], [b, 'b1', 'active']]) {
      const id = await insert(conn, 'INSERT INTO stores (tenant_id,name,slug,status) VALUES (?,?,?,?)',
        [tenant, marker, `${marker}-${suffix}`, status]);
      fixture.stores.push({ id, tenant, status });
    }
    fixture.categories = [];
    fixture.products = [];
    if (runBigintFixture) {
      const { id, tenant } = fixture.stores[0];
      await query(conn, 'INSERT INTO categories (id,tenant_id,store_id,name,slug) VALUES (?,?,?,?,?)',
        [highId, tenant, id, 'BIGINT fixture', 'bigint-fixture']);
      fixture.categories.push(highId);
    }
  });
}

const route = ({ tenant, id }, category) =>
  `/api/tenants/${tenant}/stores/${id}/categories${category ? `/${category}` : ''}`;

async function request(actor, path, method = 'GET', body) {
  const pending = (async () => {
    const response = await fetch(base + path, {
      method, signal: AbortSignal.timeout(25000),
      headers: {
        authorization: `Bearer ${jwt.sign({}, secret, { subject: actor, expiresIn: '10m' })}`,
        'content-type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const actual = { status: response.status, body: text ? JSON.parse(text) : null };
    if (method === 'POST' && actual.status === 201 && actual.body?.category?.id) {
      fixture.categories.push(actual.body.category.id);
    }
    event('http', { actor, method, path, body, actual });
    return actual;
  })();
  requests.add(pending);
  pending.then(() => requests.delete(pending), () => requests.delete(pending));
  return pending;
}

function expectHttp(actual, status, body) {
  assert.equal(actual.status, status);
  if (body !== undefined) assert.deepEqual(actual.body, body);
  return actual.body;
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function deadline(promise, label, ms = 10000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function gate(pattern, phase) {
  assert.equal(hook, undefined);
  const reached = deferred();
  const proceed = deferred();
  const point = { pattern, phase, reached, proceed };
  hook = point;
  gates.add(point);
  return point;
}

function release(point) {
  point.proceed.resolve();
  gates.delete(point);
  if (hook === point) hook = undefined;
}

async function pause(point, connectionId) {
  event('gate_reached', { phase: point.phase, connectionId });
  point.reached.resolve(connectionId);
  await deadline(point.proceed.promise, 'API gate release', 15000);
  event('gate_released', { phase: point.phase, connectionId });
}

let failAudit = false;
const adapter = {
  execute: (...args) => pool.execute(...args),
  async getConnection() {
    const conn = await configuredConnection();
    const connectionId = conn.threadId;
    return {
      async beginTransaction() { await conn.beginTransaction(); event('api_begin', { connectionId }); },
      async commit() { await conn.commit(); event('api_commit', { connectionId }); },
      async rollback() {
        try { await conn.rollback(); event('api_rollback', { connectionId }); }
        catch (error) { conn.destroy(); throw error; }
      },
      release() { conn.release(); event('api_release', { connectionId }); },
      async execute(sql, params) {
        const point = hook?.pattern.test(sql) ? hook : undefined;
        if (point) hook = undefined;
        try {
          if (point?.phase === 'before') await pause(point, connectionId);
          if (failAudit && /^INSERT INTO audit_logs /.test(sql)) {
            failAudit = false;
            throw Object.assign(new Error('Injected category audit failure'), { code: 'P35_AUDIT_INJECTED' });
          }
          const result = await conn.execute(sql, params);
          event('api_sql', { connectionId, sql, outcome: Array.isArray(result[0])
            ? { rows: result[0].length } : { affectedRows: result[0].affectedRows } });
          if (point?.phase === 'after') await pause(point, connectionId);
          return result;
        } catch (error) {
          event('api_sql_error', { connectionId, sql, error: sqlError(error) });
          throw error;
        }
      },
    };
  },
};

const lockJoins = `FROM performance_schema.data_lock_waits w
    JOIN performance_schema.data_locks req ON req.ENGINE=w.ENGINE AND req.ENGINE_LOCK_ID=w.REQUESTING_ENGINE_LOCK_ID
    JOIN performance_schema.data_locks blk ON blk.ENGINE=w.ENGINE AND blk.ENGINE_LOCK_ID=w.BLOCKING_ENGINE_LOCK_ID
    JOIN performance_schema.threads wt ON wt.THREAD_ID=w.REQUESTING_THREAD_ID
    JOIN performance_schema.threads bt ON bt.THREAD_ID=w.BLOCKING_THREAD_ID`;

async function lockRows(waiter, blocker) {
  return query(pool, `SELECT wt.PROCESSLIST_ID waiter, bt.PROCESSLIST_ID blocker,
      req.OBJECT_NAME objectName, req.INDEX_NAME indexName,
      req.LOCK_MODE waitingMode, blk.LOCK_MODE blockingMode
    ${lockJoins} WHERE ${lockPredicate}`, [waiter, blocker]);
}

async function waitForLock(waiter, blocker, phase, assignmentPending) {
  assert.notEqual(waiter, blocker);
  const start = performance.now();
  let pollCount = 0;
  while (performance.now() - start < 5000) {
    pollCount++;
    const rows = await lockRows(waiter, blocker);
    if (rows.length) {
      event('innodb_lock_wait', { rows });
      return;
    }
    await delay(30);
  }
  const observation = {
    scenario: activeCase, expectedWaiter: waiter, expectedBlocker: blocker, phase,
    pollCount, elapsedMs: performance.now() - start, expectedPredicate: lockPredicate,
    assignmentPending: assignmentPending(),
  };
  try {
    observation.waits = await deadline(query(pool, `SELECT /*+ MAX_EXECUTION_TIME(500) */
        wt.PROCESSLIST_ID waiter, bt.PROCESSLIST_ID blocker,
        req.OBJECT_SCHEMA waitingSchema, req.OBJECT_NAME waitingTable, req.INDEX_NAME waitingIndex,
        blk.OBJECT_SCHEMA blockingSchema, blk.OBJECT_NAME blockingTable, blk.INDEX_NAME blockingIndex,
        req.LOCK_MODE waitingMode, blk.LOCK_MODE blockingMode
      ${lockJoins}
      WHERE w.ENGINE='INNODB'
        AND ((wt.PROCESSLIST_ID=? AND bt.PROCESSLIST_ID=?)
          OR (wt.PROCESSLIST_ID=? AND bt.PROCESSLIST_ID=?))
      LIMIT 20`, [waiter, blocker, blocker, waiter]), 'lock diagnostic snapshot', 500);
  } catch (error) {
    observation.snapshotError = publicFailure(error);
  }
  event('lock_observation_timeout', observation);
  throw Object.assign(new Error(
    `Lock observation timed out in ${activeCase} at ${phase}: waiter ${waiter}, blocker ${blocker}, ${pollCount} polls in ${observation.elapsedMs.toFixed(1)} ms. Expected ${lockPredicate}`,
  ), { code: 'P35_LOCK_OBSERVATION_TIMEOUT', observation });
}

async function scenario(name, work) {
  activeCase = name;
  const record = evidence.cases.find(item => item.name === name);
  try {
    await work();
    record.outcome = 'passed';
  } catch (error) {
    record.outcome = 'failed';
    record.error = publicFailure(error);
    throw error;
  } finally {
    activeCase = undefined;
  }
}

async function snapshot(scope, label) {
  const tables = {
    categories: await query(pool, 'SELECT id,name,slug FROM categories WHERE tenant_id=? AND store_id=? ORDER BY id',
      [scope.tenant, scope.id]),
    products: await query(pool, 'SELECT id,category_id categoryId,active FROM products WHERE tenant_id=? AND store_id=? ORDER BY id',
      [scope.tenant, scope.id]),
    audits: await query(pool, `SELECT id,actor_user_id actorId,entity_id categoryId,action,details
      FROM audit_logs WHERE tenant_id=? AND entity_type='product_category' ORDER BY id`, [scope.tenant]),
  };
  event('snapshot', { label, scope, ...tables });
  return tables;
}

async function create(actor, scope, body) {
  const { category } = expectHttp(await request(actor, route(scope), 'POST', body), 201);
  assert.match(category.id, /^[1-9]\d*$/);
  assert.equal(category.tenantId, scope.tenant);
  assert.equal(category.storeId, scope.id);
  return category;
}

async function product(scope, categoryId, active) {
  const id = await transaction('product fixture', conn => insert(conn,
    'INSERT INTO products (tenant_id,store_id,category_id,sku,name,price,active) VALUES (?,?,?,?,?,1.00,?)',
    [scope.tenant, scope.id, categoryId, randomBytes(12).toString('hex').toUpperCase(), marker, active]));
  fixture.products.push(id);
  return id;
}

async function race(scope, owner, assignmentFirst) {
  const category = await create(owner, scope, { name: assignmentFirst ? 'Assignment wins' : 'Delete wins' });
  const id = await product(scope, null, 0);
  const assignment = await configuredConnection();
  let pendingDelete, pendingAssignment, point, failure;
  let assignmentPending = false;
  const assign = async () => {
    assignmentPending = true;
    event('assignment_started', { connectionId: assignment.threadId, categoryId: category.id, productId: id });
    try {
      const result = await query(assignment,
        'UPDATE products SET category_id=? WHERE tenant_id=? AND store_id=? AND id=?',
        [category.id, scope.tenant, scope.id, id]);
      event('assignment_sql', { connectionId: assignment.threadId, affectedRows: result.affectedRows });
      return { affectedRows: result.affectedRows };
    } catch (error) {
      const outcome = sqlError(error);
      event('assignment_sql_error', { connectionId: assignment.threadId, error: outcome });
      return outcome;
    } finally {
      assignmentPending = false;
    }
  };
  try {
    await assignment.beginTransaction();
    event('begin', { label: 'assignment', connectionId: assignment.threadId });
    if (assignmentFirst) {
      pendingAssignment = assign();
      assert.deepEqual(await pendingAssignment, { affectedRows: 1 });
      point = gate(/^SELECT name, slug FROM categories .* FOR UPDATE$/, 'before');
      pendingDelete = request(owner, route(scope, category.id), 'DELETE');
      const apiId = await deadline(point.reached.promise, 'delete reached category lock');
      release(point);
      await waitForLock(apiId, assignment.threadId, 'before category row lock', () => assignmentPending);
      await assignment.commit();
      event('commit', { label: 'assignment', connectionId: assignment.threadId });
      expectHttp(await pendingDelete, 409);
    } else {
      point = gate(/^DELETE FROM categories /, 'after');
      pendingDelete = request(owner, route(scope, category.id), 'DELETE');
      const apiId = await deadline(point.reached.promise, 'category deleted before commit');
      pendingAssignment = assign();
      await waitForLock(assignment.threadId, apiId, 'after category delete, before commit', () => assignmentPending);
      release(point);
      expectHttp(await pendingDelete, 204, null);
      const outcome = await pendingAssignment;
      assert.equal(outcome.errno, 1452);
      assert.equal(outcome.constraint, 'fk_products_category');
    }
    const state = await snapshot(scope, 'race committed state');
    assert.equal(state.categories.some(row => row.id === category.id), assignmentFirst);
    assert.equal(state.products.find(row => row.id === id).categoryId, assignmentFirst ? category.id : null);
    assert.equal(state.audits.filter(row => row.categoryId === category.id && row.action === 'product_category_deleted').length,
      assignmentFirst ? 0 : 1);
  } catch (error) {
    failure = error;
  } finally {
    if (point) release(point);
    // The delete-first gate is open before joining the waiting assignment.
    // In assignment-first, release the assignment's locks before joining DELETE.
    const [assignmentResult] = await Promise.allSettled([pendingAssignment]);
    try {
      await assignment.rollback();
      event('rollback', { label: 'assignment connection reset', connectionId: assignment.threadId });
    } catch (error) {
      assignment.destroy();
      event('assignment_reset_error', { error: publicFailure(error) });
      failure ??= error;
    } finally {
      assignment.release();
    }
    const [deleteResult] = await Promise.allSettled([pendingDelete]);
    if (failure) {
      const outcome = result => result.status === 'fulfilled'
        ? { status: result.status, value: result.value }
        : { status: result.status, error: publicFailure(result.reason) };
      event('race_settled_after_failure', {
        categoryId: category.id, productId: id,
        assignment: pendingAssignment ? outcome(assignmentResult) : 'no pending assignment',
        deletion: pendingDelete ? outcome(deleteResult) : 'not started',
      });
      try {
        await snapshot(scope, 'race committed state after failure');
      } catch (error) {
        event('race_snapshot_error', { error: publicFailure(error) });
      }
    }
  }
  if (failure) throw failure;
}

async function exercise() {
  const [owner, seller] = fixture.users;
  const [main, suspended, other] = fixture.stores;

  if (runBigintFixture) {
    await scenario('Explicit BIGINT fixture', async () => {
      expectHttp(await request(owner, route(main)), 200, { categories: [
        { id: highId, tenantId: main.tenant, storeId: main.id, name: 'BIGINT fixture', slug: 'bigint-fixture' },
      ] });
      const { category } = expectHttp(await request(seller, route(main, highId), 'PATCH', { name: 'BIGINT updated' }), 200);
      assert.equal(category.id, highId);
    });
  }

  await scenario('CRUD, owner/seller, suspended store and audit', async () => {
    const created = await create(seller, suspended, { name: '  Café & Tea  ' });
    assert.deepEqual(created, { id: created.id, tenantId: suspended.tenant, storeId: suspended.id, name: 'Café & Tea', slug: 'cafe-tea' });
    expectHttp(await request(owner, route(suspended)), 200, { categories: [created] });
    const renamed = { ...created, name: 'Tea' };
    expectHttp(await request(owner, route(suspended, created.id), 'PATCH', { name: 'Tea' }), 200, { category: renamed });
    expectHttp(await request(owner, route(suspended, created.id), 'PATCH', { name: 'Tea' }), 200, { category: renamed });
    expectHttp(await request(seller, route(suspended, created.id), 'DELETE'), 204, null);
    const state = await snapshot(suspended, 'CRUD complete');
    assert.deepEqual(state.categories, []);
    assert.deepEqual(state.audits.filter(row => row.categoryId === created.id).map(
      ({ actorId, action, details }) => [actorId, action, typeof details === 'string' ? JSON.parse(details) : details],
    ), [
      [seller, 'product_category_created', { storeId: suspended.id }],
      [owner, 'product_category_updated', { storeId: suspended.id, changedFields: ['name'] }],
      [seller, 'product_category_deleted', { storeId: suspended.id }],
    ]);
  });

  await scenario('tenant/store isolation and direct scoped FK rejection', async () => {
    const mainCategory = await create(owner, main, { name: 'Main store' });
    const privateCategory = await create(owner, other, { name: 'Other tenant' });
    expectHttp(await request(seller, route(other)), 403);
    expectHttp(await request(seller, route({ ...other, tenant: main.tenant })), 404);
    expectHttp(await request(owner, route(suspended, mainCategory.id), 'PATCH', { name: 'Wrong store' }), 404);
    expectHttp(await request(owner, route(main, privateCategory.id), 'DELETE'), 404);
    expectHttp(await request(owner, route(other)), 200, { categories: [privateCategory] });
    await assert.rejects(product(main, privateCategory.id, 1),
      error => error.errno === 1452 && sqlError(error).constraint === 'fk_products_category');
  });

  await scenario('Arabic fallback, real collation and unique key', async () => {
    const arabic = await create(owner, main, { name: 'أحذية' });
    assert.equal(arabic.name, 'أحذية');
    assert.match(arabic.slug, /^category-[a-f0-9]{32}$/);
    const ascii = await create(seller, main, { name: 'Shoes', slug: 'shoes' });
    expectHttp(await request(owner, route(main), 'POST', { name: 'Another', slug: 'shoes' }), 409);
    const { slug } = await create(owner, suspended, { name: 'Shoes', slug: 'shoes' });
    assert.equal(slug, ascii.slug);
    // Bypass API slug validation to prove the database collation independently.
    for (const variant of ['SHOES', 'shóes']) {
      await assert.rejects(transaction('collation duplicate', async conn => {
        const id = await insert(conn, 'INSERT INTO categories (tenant_id,store_id,name,slug) VALUES (?,?,?,?)',
          [main.tenant, main.id, marker, variant]);
        fixture.categories.push(id);
        assert.fail('Collation unexpectedly allowed the duplicate');
      }), error => error.errno === 1062 && error.sqlMessage.includes('uq_categories_store_slug'));
    }
    const state = await snapshot(main, 'unique key and original row');
    assert.equal(state.categories.filter(row => row.slug === 'shoes').length, 1);
    assert.equal(state.audits.filter(row => row.categoryId === ascii.id).length, 1);
  });

  await scenario('active and inactive product deletion conflicts', async () => {
    for (const active of [1, 0]) {
      const category = await create(owner, main, { name: `Referenced ${active}` });
      const id = await product(main, category.id, active);
      const start = evidence.events.length;
      expectHttp(await request(owner, route(main, category.id), 'DELETE'), 409,
        { error: 'Category is referenced by a product' });
      const failure = evidence.events.slice(start).find(entry =>
        entry.type === 'api_sql_error' && entry.error.constraint === 'fk_products_category');
      assert.equal(failure?.error.errno, 1451);
      assert.match(failure.error.sqlMessage, /CONSTRAINT `fk_products_category` FOREIGN KEY/);
      const state = await snapshot(main, 'reference survived delete');
      assert.ok(state.categories.some(row => row.id === category.id));
      assert.equal(state.products.find(row => row.id === id).categoryId, category.id);
      assert.ok(!state.audits.some(row => row.categoryId === category.id && row.action === 'product_category_deleted'));
    }
  });

  await scenario('injected audit failure rolls back real mutation', async () => {
    const before = await snapshot(main, 'before audit failure');
    const start = evidence.events.length;
    failAudit = true;
    try {
      expectHttp(await request(seller, route(main), 'POST', { name: 'Audit rollback' }), 500,
        { error: 'Internal server error' });
      assert.equal(failAudit, false);
      const events = evidence.events.slice(start);
      const failure = events.find(entry => entry.type === 'api_sql_error' && entry.error.code === 'P35_AUDIT_INJECTED');
      assert.ok(failure);
      assert.ok(events.some(entry => entry.type === 'api_sql' && entry.connectionId === failure.connectionId
        && entry.sql.startsWith('INSERT INTO categories') && entry.outcome.affectedRows === 1));
      assert.ok(events.some(entry => entry.type === 'api_rollback' && entry.connectionId === failure.connectionId));
      assert.deepEqual(await snapshot(main, 'after audit failure'), before);
    } finally {
      failAudit = false;
    }
  });

  await scenario('assignment commits before category deletion',
    () => race(main, owner, true));
  await scenario('category deletion commits before assignment',
    () => race(main, owner, false));

  await scenario('seller revoked after middleware before mutation lock', async () => {
    const before = await snapshot(main, 'before seller revocation');
    const point = gate(/^SELECT status FROM users WHERE id = \? FOR UPDATE$/, 'before');
    const pending = request(seller, route(main), 'POST', { name: 'Revocation race' });
    try {
      const apiId = await deadline(point.reached.promise, 'seller passed middleware');
      await transaction('revoke seller', async conn => {
        assert.notEqual(conn.threadId, apiId);
        const result = await query(conn, 'DELETE FROM tenant_memberships WHERE tenant_id=? AND user_id=?',
          [main.tenant, seller]);
        assert.equal(result.affectedRows, 1);
      });
      release(point);
      expectHttp(await pending, 403);
      expectHttp(await request(seller, route(main)), 403);
      assert.deepEqual(await snapshot(main, 'after seller revocation'), before);
      assert.deepEqual(await query(pool, 'SELECT role FROM tenant_memberships WHERE tenant_id=? AND user_id=?',
        [main.tenant, seller]), []);
    } finally {
      release(point);
      await Promise.allSettled([pending]);
    }
  });
}

async function cleanup() {
  if (!armed) return { required: false };
  // Discover committed roots by the unique marker, even if a response or
  // commit acknowledgement failed. Scope dependent rows to those roots.
  const [a, b] = tenantSlugs();
  const [owner, seller] = userEmails();
  const t = 'SELECT id FROM tenants WHERE name=? AND slug IN (?,?)';
  const u = 'SELECT id FROM users WHERE full_name=? AND email IN (?,?)';
  const tenantArgs = [marker, a, b];
  const userArgs = [marker, owner, seller];
  const ids = await transaction('cleanup', async conn => {
    const tracked = {};
    for (const [table, where, args, idColumns] of [
      ['audit_logs', `tenant_id IN (${t}) AND actor_user_id IN (${u}) AND entity_type='product_category'`, [...tenantArgs, ...userArgs], 'id'],
      ['products', `tenant_id IN (${t}) AND name=?`, [...tenantArgs, marker], 'id'],
      ['categories', `tenant_id IN (${t})`, tenantArgs, 'id'],
      ['tenant_memberships', `tenant_id IN (${t}) AND user_id IN (${u})`, [...tenantArgs, ...userArgs], 'tenant_id,user_id'],
      ['stores', `tenant_id IN (${t}) AND name=? AND slug IN (?,?,?)`,
        [...tenantArgs, marker, ...['a1', 'a2', 'b1'].map(suffix => `${marker}-${suffix}`)], 'id'],
      ['tenants', 'name=? AND slug IN (?,?)', tenantArgs, 'id'],
      ['users', 'full_name=? AND email IN (?,?)', userArgs, 'id'],
    ]) {
      tracked[table] = await query(conn, `SELECT ${idColumns} FROM ${table} WHERE ${where}`, args);
      const result = await query(conn, `DELETE FROM ${table} WHERE ${where}`, args);
      assert.equal(result.affectedRows, tracked[table].length);
      event('cleanup_delete', { table, rows: tracked[table] });
    }
    return tracked;
  });
  const checks = {};
  for (const [table, rows] of Object.entries(ids)) {
    const remaining = [];
    for (const row of rows) {
      const columns = Object.keys(row);
      remaining.push(...await query(pool, `SELECT 1 FROM ${table} WHERE ${columns.map(col => `${col}=?`).join(' AND ')}`, Object.values(row)));
    }
    checks[table] = remaining.length;
    assert.equal(remaining.length, 0, `Remaining fixtures in ${table}`);
  }
  return { verified: true, remaining: checks };
}

async function main() {
  // stdin carries the password only. No dotenv, CLI password flag, or DSN.
  assert.ok([3, 4].includes(process.argv.length),
    'Usage: node review-product-categories.mjs LOCAL_USER [--allow-bigint-counter-advance]');
  const [user, consent] = process.argv.slice(2);
  assert.match(user, /^[A-Za-z0-9_]+$/);
  assert.notEqual(user, 'root');
  assert.ok(consent === undefined || consent === '--allow-bigint-counter-advance');
  runBigintFixture = consent === '--allow-bigint-counter-advance';
  if (runBigintFixture) {
    evidence.limitations.push('The explicit large category ID can advance the local categories AUTO_INCREMENT counter.');
  } else {
    const reason = 'Deferred to a future isolated benchmark database to avoid advancing the local category ID counter.';
    Object.assign(evidence.cases[0], { outcome: 'skipped', reason });
    evidence.limitations.push('Real IDs above JavaScript’s safe integer range were not verified because the explicit BIGINT fixture was skipped.');
  }
  assert.equal(Boolean(process.stdin.isTTY), false, 'Provide the password through stdin');
  const password = readFileSync(0, 'utf8');
  assert.ok(password && !/[\r\n]/.test(password), 'Expected a nonempty password without a newline');
  pool = mysql.createPool({
    socketPath, database, user, password, supportBigNumbers: true, bigNumberStrings: true,
    connectionLimit: 6, connectTimeout: 5000, multipleStatements: false,
  });
  const { createApp } = await import(join(root, 'apps/api/src/app.js'));
  await preflight(user);
  await seed();
  server = createApp({ db: adapter, jwtSecret: secret }).listen(0, '127.0.0.1');
  await new Promise((done, reject) => {
    server.once('listening', done);
    server.once('error', reject);
  });
  base = `http://127.0.0.1:${server.address().port}`;
  await exercise();
}

const failures = [];
const publicFailure = error => ({
  ...sqlError(error),
  ...(error.observation ? { observation: error.observation } : {}),
  ...(error instanceof assert.AssertionError || error.code === 'P35_LOCK_OBSERVATION_TIMEOUT'
    || error.message?.startsWith('Timed out:')
    ? { diagnostic: error.message } : {}),
});
try {
  await main();
} catch (error) {
  failures.push({ phase: 'run', ...publicFailure(error) });
} finally {
  for (const point of gates) release(point);
  await Promise.allSettled(requests);
  if (server) await new Promise(done => server.close(done));
  try {
    evidence.cleanup = await cleanup();
  } catch (error) {
    failures.push({ phase: 'cleanup', ...publicFailure(error) });
    evidence.cleanup = { verified: false, marker };
  }
  try {
    if (pool) await pool.end();
  } catch (error) {
    failures.push({ phase: 'pool shutdown', ...publicFailure(error) });
  }
  evidence.finished = new Date().toISOString();
  evidence.failures = failures;
  const totals = { passed: 0, failed: 0, skipped: 0, unexecuted: 0 };
  for (const item of evidence.cases) totals[item.outcome]++;
  evidence.totals = totals;
  const output = join(root, 'docs/db102/evidence', `${marker}.json`);
  await writeFile(output, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  for (const item of evidence.cases) {
    if (item.outcome === 'skipped') console.log(`SKIP ${item.name}: ${item.reason}`);
    if (item.outcome === 'failed') console.error(`FAIL ${item.name}: ${item.error.diagnostic ?? item.error.code}`);
  }
  console.log(`${totals.passed} cases passed; ${totals.failed} failed; ${totals.skipped} skipped; ${totals.unexecuted} unexecuted; ${failures.length} errors. Evidence: ${output}`);
  if (failures.length) process.exitCode = 1;
}
