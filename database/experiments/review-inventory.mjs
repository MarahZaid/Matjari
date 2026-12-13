#!/usr/bin/env node
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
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
const database = 'matjari_dev';
const socketPath = '/run/mysqld/mysqld.sock';
const account = 'matjari_dev_user';
const marker = `p52-${randomUUID().replaceAll('-', '')}`;
const skuPrefix = marker.toUpperCase() + '-';
const secret = randomBytes(32).toString('hex');
const tenantSlugs = ['a', 'b'].map(suffix => `${marker}-${suffix}`);
const emails = ['owner', 'seller'].map(role => `${role}-${marker}@example.test`);
const receiptTable = 'inventory_adjustment_requests';
const tables = ['users', 'tenants', 'tenant_memberships', 'stores', 'products',
  'inventory', 'inventory_movements', 'audit_logs'];
const migration = join(root, 'database/migrations/008_proposed_inventory_adjustment_requests.sql');
const approvedMigrationHash = 'ac61c0685fdfaa4c48466693f4d8c380f745d5d9c6495b08d205fbc63c5e0adb';
const httpContext = new AsyncLocalStorage();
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
let loseNextResponse = false;
let skuNumber = 0;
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
    source: error.code === 'P52_INJECTED' ? 'injected_application_failure'
      : error.errno ? 'native_mysql_error' : 'runner_or_transport',
    ...(error instanceof assert.AssertionError || error.code === 'P52_DEADLINE'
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
      timer = setTimeout(() => reject(Object.assign(new Error(`Timed out: ${label}`), { code: 'P52_DEADLINE' })), ms);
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
    if (error.code === 'P52_DEADLINE') conn.destroy();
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
    second = request({ ...secondOptions, actor: secondOptions.actor ?? fixture.users[1] });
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
  await checkFinal(await state(scope, id), baseline, [one, two]);
}


async function preflight(conn) {
  const [identity] = await sql(conn, `SELECT DATABASE() AS db, @@hostname AS host, VERSION() AS version,
    @@socket AS socket, @@SESSION.sql_mode AS sqlMode, @@SESSION.transaction_isolation AS isolationLevel,
    @@SESSION.foreign_key_checks AS fk, CURRENT_USER() AS dbAccount`);
  assert.equal(identity.db, database);
  assert.equal(identity.host.toLowerCase(), 'desktop-feqilqq');
  assert.match(identity.version, /^8\.0\.46(?:[-+].*)?$/);
  assert.ok([socketPath, '/var/run/mysqld/mysqld.sock'].includes(identity.socket));
  assert.ok(identity.dbAccount === `${account}@localhost`, 'Expected the approved local account');
  assert.equal(Number(identity.fk), 1);
  assert.match(identity.sqlMode, /(?:^|,)STRICT_(?:TRANS|ALL)_TABLES(?:,|$)/);
  const { dbAccount, ...environment } = identity;
  evidence.environment = environment;

  const schema = evidence.schema = {};
  for (const table of tables) {
    const [row] = await sql(conn, `SHOW CREATE TABLE ${table}`);
    schema[table] = row['Create Table'];
    assert.match(schema[table], /ENGINE=InnoDB\b/);
  }
  assert.match(schema.products, /UNIQUE KEY `uq_products_scope_id` \(`tenant_id`,`store_id`,`id`\)/);
  assert.match(schema.users, /`id` bigint unsigned NOT NULL AUTO_INCREMENT/);
  assert.match(schema.users, /PRIMARY KEY \(`id`\)/);
  assert.match(schema.inventory, /`quantity_on_hand` int unsigned NOT NULL/);
  assert.match(schema.inventory, /`reserved_quantity` int unsigned NOT NULL/);
  assert.match(schema.inventory_movements, /`quantity_delta` bigint NOT NULL/);
  for (const [ddl, required] of [
    [schema.inventory, /`reserved_quantity` <= `quantity_on_hand`/],
    [schema.inventory_movements, /`quantity_delta` <> 0/],
  ]) assert.match(ddl, required);

  const checks = await sql(conn, `SELECT table_name AS tableName, constraint_name AS name,
    enforced AS enforcementStatus FROM information_schema.table_constraints
    WHERE constraint_schema=DATABASE() AND constraint_type='CHECK'
      AND table_name IN ('inventory','inventory_movements','products','inventory_adjustment_requests')`);
  evidence.enforcedChecks = checks;
  for (const [tableName, names] of [
    ['inventory', ['chk_inventory_reserved']], ['inventory_movements', ['chk_movements_nonzero']],
    ['products', ['chk_products_price', 'chk_products_sku_format', 'chk_products_active']],
  ]) {
    for (const name of names) assert.ok(checks.some(row =>
      row.tableName === tableName && row.name === name && row.enforcementStatus === 'YES'), `Missing enforced CHECK: ${name}`);
  }

  const rows = await sql(conn, `SELECT TABLE_TYPE AS tableType FROM information_schema.tables
    WHERE table_schema=DATABASE() AND table_name=?`, [receiptTable]);
  if (!rows.length) return false;
  assert.equal(rows[0].tableType, 'BASE TABLE', '008 object already exists with an incompatible type');
  await verifyReceiptTable(conn, checks);
  return true;
}

async function verifyReceiptTable(conn, checks) {
  const [row] = await sql(conn, 'SHOW CREATE TABLE inventory_adjustment_requests');
  const ddl = evidence.schema[receiptTable] = row['Create Table'];
  assert.match(ddl, /ENGINE=InnoDB\b/);
  const columns = await sql(conn, `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS columnType,
    IS_NULLABLE AS nullable, COLUMN_DEFAULT AS defaultValue
    FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? ORDER BY ordinal_position`, [receiptTable]);
  assert.deepEqual(columns.map(({ name, columnType, nullable, defaultValue }) =>
    [name, columnType, nullable, defaultValue?.toUpperCase() ?? null]), [
    ['tenant_id', 'bigint unsigned', 'NO', null], ['store_id', 'bigint unsigned', 'NO', null],
    ['actor_user_id', 'bigint unsigned', 'NO', null], ['idempotency_key', 'varbinary(128)', 'NO', null],
    ['product_id', 'bigint unsigned', 'NO', null], ['request_fingerprint', 'binary(32)', 'NO', null],
    ['response_body', 'json', 'NO', null], ['created_at', 'datetime(3)', 'NO', 'CURRENT_TIMESTAMP(3)'],
  ], '008 column definitions');
  const indexes = await sql(conn, `SELECT INDEX_NAME AS name, NON_UNIQUE AS nonUnique,
    SUM(SUB_PART IS NOT NULL) AS prefixParts, INDEX_TYPE AS indexType, IS_VISIBLE AS visible,
    GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS columns
    FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name=?
    GROUP BY INDEX_NAME, NON_UNIQUE, INDEX_TYPE, IS_VISIBLE ORDER BY INDEX_NAME`, [receiptTable]);
  assert.deepEqual(indexes.map(index => [index.name, Number(index.nonUnique), index.columns]).sort(), [
    ['PRIMARY', 0, 'tenant_id,store_id,actor_user_id,idempotency_key'],
    ['ix_adjustment_requests_actor', 1, 'actor_user_id'],
    ['ix_adjustment_requests_product', 1, 'tenant_id,store_id,product_id'],
  ].sort(), '008 unique key and secondary indexes');
  assert.ok(indexes.every(index => Number(index.prefixParts) === 0 && index.indexType === 'BTREE' && index.visible === 'YES'),
    '008 indexes must be visible full-column BTREE indexes');
  assert.match(ddl, /CONSTRAINT `fk_adjustment_requests_product` FOREIGN KEY \(`tenant_id`, `store_id`, `product_id`\) REFERENCES `products` \(`tenant_id`, `store_id`, `id`\) ON DELETE RESTRICT,?$/m);
  assert.match(ddl, /CONSTRAINT `fk_adjustment_requests_actor` FOREIGN KEY \(`actor_user_id`\) REFERENCES `users` \(`id`\) ON DELETE RESTRICT,?$/m);
  assert.equal((ddl.match(/FOREIGN KEY \(/g) ?? []).length, 2);
  const expectedChecks = ['chk_adjustment_requests_body', 'chk_adjustment_requests_key'];
  assert.deepEqual(checks.filter(entry => entry.tableName === receiptTable).map(entry =>
    [entry.name, entry.enforcementStatus]).sort(), expectedChecks.map(name => [name, 'YES']));
  assert.match(ddl, /(?:octet_)?length\(`idempotency_key`\) between 1 and 128/i);
  assert.match(ddl, /json_type\(`response_body`\) = (?:_\w+)?'OBJECT'/i);
  evidence.receiptVerification = { columns, indexes, checks: expectedChecks, foreignKeys: 2 };
}

async function deploy(conn, mode) {
  const exists = await preflight(conn);
  const file = readFileSync(migration);
  assert.equal(digest(file), approvedMigrationHash, 'Migration 008 differs from the reviewed file');
  evidence.migration008 = { file: 'database/migrations/008_proposed_inventory_adjustment_requests.sql',
    sha256: approvedMigrationHash, existedBefore: exists, applied: false };
  if (exists || mode === '--check-008') return;
  // The expected hash fixes the file to the single approved statement.
  const ddl = file.toString('utf8').split('\n').filter(line => !line.startsWith('--')).join('\n').trim();
  await sql(conn, ddl);
  evidence.migration008.applied = true;
  assert.equal(await preflight(conn), true, '008 missing after DDL');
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
    const [owner, seller] = fixture.users;
    for (const membership of [[a, owner, 'owner'], [a, seller, 'seller'], [b, owner, 'owner']]) {
      await sql(conn, 'INSERT INTO tenant_memberships (tenant_id,user_id,role) VALUES (?,?,?)', membership);
    }
    fixture.stores = [];
    for (const [tenant, suffix, status] of [[a, 'main', 'active'], [a, 'sibling', 'suspended'], [b, 'other', 'active']]) {
      const id = await insert(conn, 'INSERT INTO stores (tenant_id,name,slug,currency,status) VALUES (?,?,?,?,?)',
        [tenant, marker, `${marker}-${suffix}`, 'EUR', status]);
      fixture.stores.push({ tenant, id });
    }
  });
}

const route = ({ tenant, id }, productId = '') =>
  `/api/tenants/${tenant}/stores/${id}/products${productId ? `/${productId}` : ''}`;
const inventoryPath = (scope, id) => `${route(scope, id)}/inventory`;
const listPath = scope => `/api/tenants/${scope.tenant}/stores/${scope.id}/inventory`;
const mainStore = () => fixture.stores[0];

function request({ path, method = 'GET', status, actor = fixture.users[0], body, key }) {
  const pending = (async () => {
    const response = await fetch(base + path, {
      method, signal: AbortSignal.timeout(24000),
      headers: {
        authorization: `Bearer ${jwt.sign({}, secret, { subject: actor, expiresIn: '10m' })}`,
        ...(key === undefined ? {} : { 'Idempotency-Key': key }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const actual = { status: response.status, body: await response.json() };
    event('http', { actor, method, path, expectedStatus: status, actual });
    return actual;
  })();
  requests.add(pending);
  pending.then(() => requests.delete(pending), error => {
    requests.delete(pending);
    event('http_transport_error', { actor, method, path, expectedStatus: status, error: errorSummary(error) });
  });
  return pending;
}

async function expect(options) {
  const response = await request(options);
  assert.equal(response.status, options.status, `${options.method ?? 'GET'} ${options.path}`);
  return response;
}

const adapter = {
  execute: (statement, params) => pool.execute({ sql: statement, timeout: 12000 }, params),
  async getConnection() {
    const conn = await connection();
    const connectionId = conn.threadId;
    const response = httpContext.getStore();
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
            throw Object.assign(new Error(label), { code: 'P52_INJECTED' });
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
            ? { rows: result[0].length } : { affectedRows: result[0].affectedRows } });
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
        if (loseNextResponse) {
          loseNextResponse = false;
          assert.ok(response, 'Missing HTTP response context');
          event('response_dropped_after_commit', { connectionId });
          response.destroy();
        }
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

async function create(scope = mainStore(), { onHand = 0, reserved = 0, missing = false } = {}) {
  const { body } = await expect({ path: route(scope), method: 'POST', status: 201,
    body: { sku: `${skuPrefix}${++skuNumber}`, name: marker, price: '0.10', initialQuantity: onHand } });
  const { id } = body.product;
  assert.match(id, /^[1-9]\d*$/);
  if (missing || reserved) {
    await transaction('prepare fixture balance', async conn => {
      const where = 'WHERE tenant_id=? AND store_id=? AND product_id=?';
      const [statement, params] = missing
        ? [`DELETE FROM inventory ${where}`, [scope.tenant, scope.id, id]]
        : [`UPDATE inventory SET reserved_quantity=? ${where}`, [reserved, scope.tenant, scope.id, id]];
      assert.equal((await sql(conn, statement, params)).affectedRows, 1);
    });
  }
  return id;
}

function adjust(scope, id, key, quantityDelta, status = 201, note, actor) {
  const body = { quantityDelta };
  if (note !== undefined) body.note = note;
  return { path: `${inventoryPath(scope, id)}/adjustments`, method: 'POST', key, body, status, actor };
}

async function state(scope, id, conn = pool) {
  const key = [scope.tenant, scope.id, id];
  const where = 'tenant_id=? AND store_id=? AND product_id=?';
  const [[inventory], movements, receipts, audit] = await Promise.all([
    sql(conn, `SELECT quantity_on_hand AS quantityOnHand, reserved_quantity AS reservedQuantity FROM inventory WHERE ${where}`, key),
    sql(conn, `SELECT CAST(im.id AS CHAR) AS id, CAST(actor_user_id AS CHAR) AS actorUserId, movement_type AS movementType,
      CAST(quantity_delta AS CHAR) AS quantityDelta, note, created_at AS createdAt
      FROM inventory_movements im WHERE ${where} ORDER BY im.id`, key),
    sql(conn, `SELECT CAST(actor_user_id AS CHAR) AS actorUserId, CAST(idempotency_key AS CHAR) AS requestKey,
      LOWER(HEX(request_fingerprint)) AS fingerprint, response_body AS responseBody
      FROM inventory_adjustment_requests WHERE ${where} ORDER BY actor_user_id, idempotency_key`, key),
    sql(conn, `SELECT action, CAST(actor_user_id AS CHAR) AS actorUserId, details
      FROM audit_logs WHERE tenant_id=? AND entity_type='product' AND entity_id=? ORDER BY id`, [scope.tenant, id]),
  ]);
  // BIGINT results can be strings with mysql2 bigNumberStrings. Normalize
  // numeric quantities for API comparisons while keeping identifiers exact.
  return {
    inventory: inventory ? balance(Number(inventory.quantityOnHand), Number(inventory.reservedQuantity)) : null,
    movements: movements.map(row => ({
      ...row, productId: id, quantityDelta: Number(row.quantityDelta), createdAt: new Date(row.createdAt).toISOString(),
    })),
    receipts: receipts.map(row => ({ ...row, responseBody: json(row.responseBody) })),
    audit: audit.map(row => ({ ...row, details: json(row.details) })),
  };
}

const json = value => typeof value === 'string' ? JSON.parse(value) : value;
const balance = (quantityOnHand, reservedQuantity) => ({
  quantityOnHand, reservedQuantity, availableQuantity: quantityOnHand - reservedQuantity,
});

function equal(label, actual, expected) {
  event('assertion', { label, expected, actual });
  assert.deepEqual(actual, expected, label);
}

function changed(scope, before, after, body, key, delta, note, actor = fixture.users[0]) {
  const { inventory, movement } = body;
  equal('Committed balance retains reserved stock',
    after.inventory, balance(before.inventory.quantityOnHand + delta, before.inventory.reservedQuantity));
  equal('HTTP response matches persisted balance and movement',
    { inventory, movement }, { inventory: after.inventory, movement: after.movements.at(-1) });
  equal('Movement classification, note and actor',
    [movement.movementType, movement.quantityDelta, movement.note, movement.actorUserId],
    [delta > 0 ? 'restock' : 'adjustment', delta, note, actor]);
  assert.match(movement.id, /^[1-9]\d*$/);
  assert.match(movement.productId, /^[1-9]\d*$/);
  equal('One new movement and audit', [after.movements.length, after.audit.length],
    [before.movements.length + 1, before.audit.length + 1]);
  equal('Audit records the actual inventory change',
    [after.audit.at(-1).action, after.audit.at(-1).actorUserId, after.audit.at(-1).details],
    ['inventory_adjusted', actor, {
      storeId: scope.id, movementId: movement.id, quantityDelta: delta,
      beforeOnHand: before.inventory.quantityOnHand, afterOnHand: inventory.quantityOnHand,
    }]);
  const fingerprint = digest(Buffer.from(JSON.stringify(['inventory-adjustment-v1', movement.productId, delta, note])));
  equal('Exactly one additional persisted replay record', after.receipts.length, before.receipts.length + 1);
  equal('Receipt stores original response and normalized fingerprint',
    after.receipts.find(row => row.actorUserId === actor && row.requestKey === key),
    { actorUserId: actor, requestKey: key, fingerprint, responseBody: body });
}

const scenarios = [
  ['Scoped inventory and movement history with exact response types', ['T03'], async () => {
    const [scope, sibling, other] = fixture.stores;
    const out = await create(scope, { onHand: 2, reserved: 2 });
    const low = await create(scope, { onHand: 12, reserved: 2 });
    const high = await create(scope, { onHand: 12, reserved: 1 });
    const missing = await create(scope, { missing: true });
    await create(sibling, { onHand: 4 });
    await create(other, { onHand: 4 });
    const list = listPath(scope);
    for (const [id, status, expectedInventory] of [
      [out, 'OUT', balance(2, 2)], [low, 'LOW', balance(12, 2)],
      [high, 'IN', balance(12, 1)], [missing, 'UNKNOWN', null],
    ]) {
      const { body } = await expect({ path: inventoryPath(scope, id), status: 200, actor: fixture.users[1] });
      equal('Scoped inventory detail and stock status',
        [body.product.id, body.product.tenantId, body.product.storeId, body.stockStatus, body.inventory],
        [id, scope.tenant, scope.id, status, expectedInventory]);
      const filtered = await expect({ path: `${list}?stockStatus=${status}`, status: 200 });
      equal('Stock-status filter returns only matching scoped product', [filtered.body.items, filtered.body.nextCursor], [[body], null]);
    }
    const first = await expect({ path: `${list}?limit=2`, status: 200 });
    equal('First inventory page and exact cursor', [first.body.items.map(row => row.product.id), first.body.nextCursor], [[out, low], low]);
    const second = await expect({ path: `${list}?limit=2&cursor=${low}`, status: 200 });
    equal('Exclusive inventory cursor', [second.body.items.map(row => row.product.id), second.body.nextCursor], [[high, missing], null]);

    await expect({ path: inventoryPath(sibling, out), status: 404 });
    await expect({ path: inventoryPath(other, out), status: 404 });
    await expect({ path: inventoryPath(other, out), status: 403, actor: fixture.users[1] });
    const before = await state(scope, low);
    await expect(adjust(scope, low, 'history-a', 4, 201, 'Delivery'));
    await expect(adjust(scope, low, 'history-b', -3, 201, 'Damaged'));
    const after = await state(scope, low);
    const history = `${inventoryPath(scope, low)}/movements`;
    const page = await expect({ path: `${history}?limit=1`, status: 200, actor: fixture.users[1] });
    equal('Recent history, note, JSON number delta and exact cursor', page.body,
      { movements: [after.movements.at(-1)], nextCursor: after.movements.at(-1).id });
    const older = await expect({ path: `${history}?limit=2&cursor=${page.body.nextCursor}`, status: 200 });
    equal('Descending exclusive history cursor includes original opening note', older.body,
      { movements: [after.movements.at(-2), before.movements[0]], nextCursor: null });
    const legacy = await state(scope, missing);
    await expect(adjust(scope, missing, 'missing', 1, 409));
    equal('Missing inventory was not silently initialized', await state(scope, missing), legacy);
  }],
  ['Adjustments, reservation floor, overflow and native BIGINT range', ['T03', 'T04'], async () => {
    const scope = mainStore();
    const id = await create(scope, { onHand: 10, reserved: 8 });
    let before = await state(scope, id);
    const plus = await expect(adjust(scope, id, 'restock', 4, 201));
    let after = await state(scope, id);
    changed(scope, before, after, plus.body, 'restock', 4, null);
    before = after;
    const minus = await expect(adjust(scope, id, 'reduction', -6, 201, ' Recount ', fixture.users[1]));
    after = await state(scope, id);
    changed(scope, before, after, minus.body, 'reduction', -6, 'Recount', fixture.users[1]);
    await expect(adjust(scope, id, 'reserved-conflict', -1, 409, 'Would reduce reserved stock'));
    equal('Reserved floor rejection preserves state and consumes no key', await state(scope, id), after);

    const boundary = await create(scope);
    const maximum = 4294967295;
    const empty = await state(scope, boundary);
    const fill = await expect(adjust(scope, boundary, 'max-fill', maximum));
    const filled = await state(scope, boundary);
    changed(scope, empty, filled, fill.body, 'max-fill', maximum, null);
    await expect(adjust(scope, boundary, 'overflow', 1, 409));
    await expect(adjust(scope, boundary, 'invalid-delta', maximum + 1, 400));
    equal('Overflow attempts leave state unchanged', await state(scope, boundary), filled);
    const drain = await expect(adjust(scope, boundary, 'max-drain', -maximum, 201, 'Full recount'));
    const drained = await state(scope, boundary);
    changed(scope, filled, drained, drain.body, 'max-drain', -maximum, 'Full recount');
    await expect(adjust(scope, boundary, 'negative', -1, 409, 'Count'));
    equal('Negative result leaves state unchanged', await state(scope, boundary), drained);
  }],
  ['Durable replay, different requests and separate key namespaces', ['T03', 'T04'], async () => {
    const [scope, sibling, other] = fixture.stores;
    const [owner, seller] = fixture.users;
    const id = await create(scope, { onHand: 6 });
    const otherProduct = await create(scope);
    const siblingProduct = await create(sibling);
    const otherTenantProduct = await create(other);
    const original = await expect(adjust(scope, id, 'same-key', 3, 201, ' Delivery ', owner));
    const once = await state(scope, id);
    equal('Normalized retry replays without writing', (await expect(adjust(scope, id, 'same-key', 3, 201, 'Delivery', owner))).body, original.body);
    equal('Matching replay leaves committed state unchanged', await state(scope, id), once);
    await expect(adjust(scope, id, 'same-key', 4, 409, 'Delivery', owner));
    const otherBefore = await state(scope, otherProduct);
    await expect(adjust(scope, otherProduct, 'same-key', 3, 409, 'Delivery', owner));
    equal('Cross-product key conflict leaves other product unchanged', await state(scope, otherProduct), otherBefore);
    equal('Different request leaves original stock, audit and receipt unchanged', await state(scope, id), once);

    // Different actor on identical scope and product, then same actor on
    // another store in this tenant, then on a store in another tenant.
    for (const [target, productId, actor] of [
      [scope, id, seller], [sibling, siblingProduct, owner], [other, otherTenantProduct, owner],
    ]) {
      const before = await state(target, productId);
      const independent = await expect(adjust(target, productId, 'same-key', 2, 201, undefined, actor));
      changed(target, before, await state(target, productId), independent.body, 'same-key', 2, null, actor);
    }
    const updated = await state(scope, id);
    assert.notEqual(updated.inventory.quantityOnHand, original.body.inventory.quantityOnHand);
    equal('Older replay returns its original balance and movement',
      (await expect(adjust(scope, id, 'same-key', 3, 201, 'Delivery', owner))).body, original.body);
    equal('Older replay does not rewrite current stock', await state(scope, id), updated);

    await expect(adjust(other, otherTenantProduct, 'same-key', 2, 403, undefined, seller));
    await expect(adjust(sibling, id, 'same-key', 3, 404, 'Delivery', owner));
    await transaction('revoke fixture seller', conn => sql(conn,
      'DELETE FROM tenant_memberships WHERE tenant_id=? AND user_id=?', [scope.tenant, seller]));
    try {
      await expect(adjust(scope, id, 'same-key', 2, 403, undefined, seller));
      equal('Revoked actor cannot replay a committed receipt', await state(scope, id), updated);
    } finally {
      await transaction('restore fixture seller', conn => sql(conn,
        "INSERT INTO tenant_memberships (tenant_id,user_id,role) VALUES (?,?,'seller')", [scope.tenant, seller]));
    }
  }],
  ['Reply lost after commit can be recovered with the same key', ['T04'], async () => {
    const scope = mainStore();
    const id = await create(scope, { onHand: 4 });
    const before = await state(scope, id);
    const startIndex = evidence.events.length;
    const options = adjust(scope, id, 'lost-response', 3, 201, 'Delivery');
    loseNextResponse = true;
    try {
      await assert.rejects(request(options), error => ['UND_ERR_SOCKET', 'ECONNRESET'].includes(error.cause?.code));
    } finally {
      loseNextResponse = false;
      await drainApi();
    }
    const events = evidence.events.slice(startIndex);
    const drop = events.find(entry => entry.type === 'response_dropped_after_commit');
    assert.ok(drop);
    assert.ok(events.some(entry => entry.type === 'api_commit' && entry.connectionId === drop.connectionId
      && entry.sequence < drop.sequence));
    const after = await state(scope, id);
    const { body } = await expect(options);
    changed(scope, before, after, body, 'lost-response', 3, 'Delivery');
    equal('Recovery adds no inventory, movements, audits or receipts', await state(scope, id), after);
  }],
  ['Four injected failures leave no partial adjustment or successful receipt', ['T04'], async () => {
    const scope = mainStore();
    const id = await create(scope, { onHand: 10, reserved: 3 });
    const before = await state(scope, id);
    const failures = [
      ['update', /^UPDATE inventory SET quantity_on_hand/],
      ['movement', /^INSERT INTO inventory_movements/],
      ['audit', /^INSERT INTO audit_logs/],
      ['receipt', /^INSERT INTO inventory_adjustment_requests/],
    ];
    for (const [label, pattern] of failures) {
      const startIndex = evidence.events.length;
      injection = { pattern, label };
      try {
        await expect(adjust(scope, id, 'reusable-after-rollback', -1, 500, 'Recount'));
        assert.equal(injection, undefined, 'Expected write reached the injection point');
      } finally {
        injection = undefined;
      }
      const events = evidence.events.slice(startIndex);
      const failure = events.find(entry => entry.type === 'api_sql_error' && entry.error.code === 'P52_INJECTED');
      assert.ok(failure && events.some(entry => entry.type === 'api_rollback' && entry.connectionId === failure.connectionId));
      equal(`Committed state unchanged after injected ${label} failure`, await state(scope, id), before);
    }
    const { body } = await expect(adjust(scope, id, 'reusable-after-rollback', -1, 201, 'Recount'));
    changed(scope, before, await state(scope, id), body, 'reusable-after-rollback', -1, 'Recount');
  }],
  ['Two concurrent reductions preserve the reserved floor', ['T04', 'T05'], async () => {
    const scope = mainStore();
    const id = await create(scope, { onHand: 10, reserved: 3 });
    await race(scope, id,
      adjust(scope, id, 'reduction-first', -4, 201, 'First count'),
      adjust(scope, id, 'reduction-second', -4, 409, 'Second count'),
      (after, before, [first]) => changed(scope, before, after, first.body, 'reduction-first', -4, 'First count'));
  }],
  ['Concurrent restocks both persist without lost update', ['T04', 'T05'], async () => {
    const scope = mainStore();
    const id = await create(scope, { onHand: 5, reserved: 2 });
    await race(scope, id, adjust(scope, id, 'restock-first', 3), adjust(scope, id, 'restock-second', 4),
      (after, before, [first, second]) => {
        const secondMovementId = second.body.movement.id;
        const intermediate = {
          inventory: first.body.inventory,
          movements: after.movements.filter(row => row.id !== secondMovementId),
          receipts: after.receipts.filter(row => row.requestKey !== 'restock-second'),
          audit: after.audit.slice(0, -1),
        };
        changed(scope, before, intermediate, first.body, 'restock-first', 3, null);
        changed(scope, intermediate, after, second.body, 'restock-second', 4, null, fixture.users[1]);
        equal('Both replenishments retained', after.inventory, balance(12, 2));
      });
  }],
  ['Concurrent duplicate submissions replay exactly one committed adjustment', ['T03', 'T04', 'T05'], async () => {
    const scope = mainStore();
    const id = await create(scope, { onHand: 5 });
    await race(scope, id, adjust(scope, id, 'duplicate', 3, 201, 'Delivery'),
      adjust(scope, id, 'duplicate', 3, 201, ' Delivery ', fixture.users[0]),
      (after, before, [first, second]) => {
        equal('Concurrent duplicate returns the original response', second.body, first.body);
        changed(scope, before, after, first.body, 'duplicate', 3, 'Delivery');
      });
  }],
  ['Concurrent conflicting requests using the same key apply only the winner', ['T03', 'T04', 'T05'], async () => {
    const scope = mainStore();
    const id = await create(scope, { onHand: 5 });
    await race(scope, id, adjust(scope, id, 'conflict', 3),
      adjust(scope, id, 'conflict', 4, 409, undefined, fixture.users[0]),
      (after, before, [first]) => changed(scope, before, after, first.body, 'conflict', 3, null));
  }],
];

async function cleanup() {
  if (!armed) return { required: false };
  const deleted = await transaction('fixture cleanup', async conn => {
    const tenants = await sql(conn, 'SELECT id FROM tenants WHERE name=? AND slug IN (?,?) FOR UPDATE', [marker, ...tenantSlugs]);
    const users = await sql(conn, 'SELECT id FROM users WHERE full_name=? AND email IN (?,?) FOR UPDATE', [marker, ...emails]);
    const tenantIds = tenants.map(row => row.id);
    const userIds = users.map(row => row.id);
    const within = (column, ids) => ids.length ? `${column} IN (${ids.map(() => '?').join(',')})` : 'FALSE';
    const find = (table, columns, where, params) =>
      sql(conn, `SELECT ${columns} FROM ${table} WHERE ${where} FOR UPDATE`, params);
    const tenantScope = within('tenant_id', tenantIds);
    const stores = await find('stores', 'id', `${tenantScope} AND name=? AND slug IN (?,?,?)`,
      [...tenantIds, marker, ...['main', 'sibling', 'other'].map(suffix => `${marker}-${suffix}`)]);
    const storeIds = stores.map(row => row.id);
    const scope = `${tenantScope} AND ${within('store_id', storeIds)}`;
    const scopeParams = [...tenantIds, ...storeIds];
    const products = await find('products', 'id', `${scope} AND name=? AND LEFT(sku,?)=?`,
      [...scopeParams, marker, skuPrefix.length, skuPrefix]);
    const productIds = products.map(row => row.id);
    const productScope = `${scope} AND ${within('product_id', productIds)}`;
    const productParams = [...scopeParams, ...productIds];
    const actorScope = within('actor_user_id', userIds);
    const receiptRows = await find(receiptTable,
      'tenant_id,store_id,actor_user_id,CAST(idempotency_key AS CHAR) AS idempotency_key',
      `${productScope} AND ${actorScope}`, [...productParams, ...userIds]);
    const targets = {
      [receiptTable]: receiptRows,
      inventory_movements: await find('inventory_movements', 'id', productScope, productParams),
      inventory: await find('inventory', 'product_id', productScope, productParams),
      audit_logs: await find('audit_logs', 'id',
        `${tenantScope} AND ${actorScope} AND entity_type='product' AND ${within('entity_id', productIds)}`,
        [...tenantIds, ...userIds, ...productIds]),
      products,
      tenant_memberships: await find('tenant_memberships', 'tenant_id,user_id',
        `${tenantScope} AND ${within('user_id', userIds)}`, [...tenantIds, ...userIds]),
      stores, tenants, users,
    };
    for (const [table, rows] of Object.entries(targets)) {
      for (const row of rows) {
        const { predicate, params } = cleanupKey(row);
        assert.equal((await sql(conn, `DELETE FROM ${table} WHERE ${predicate}`, params)).affectedRows, 1);
      }
      event('cleanup_delete', { table, rows: rows.length });
    }
    return targets;
  });
  const remaining = {};
  for (const [table, rows] of Object.entries(deleted)) {
    remaining[table] = 0;
    for (const row of rows) {
      const { predicate, params } = cleanupKey(row);
      remaining[table] += await count(`SELECT COUNT(*) AS count FROM ${table} WHERE ${predicate}`, params);
    }
  }
  const rootRemainders = {
    tenants: await count('SELECT COUNT(*) AS count FROM tenants WHERE name=? AND slug IN (?,?)', [marker, ...tenantSlugs]),
    users: await count('SELECT COUNT(*) AS count FROM users WHERE full_name=? AND email IN (?,?)', [marker, ...emails]),
  };
  return { verified: [...Object.values(remaining), ...Object.values(rootRemainders)].every(value => value === 0),
    remaining, rootRemainders };
}

function cleanupKey(row) {
  return {
    predicate: Object.keys(row).map(column => `${column}=?`).join(' AND '),
    params: Object.entries(row).map(([column, value]) => column === 'idempotency_key' ? Buffer.from(value, 'ascii') : value),
  };
}

async function count(statement, params) {
  const [row] = await sql(pool, statement, params);
  return Number(row.count);
}

const [mode = '--exercise'] = process.argv.slice(2);
const validModes = ['--exercise', '--check-008', '--apply-008'];
evidence.mode = mode;
evidence.cases = mode === '--exercise' ? scenarios.map(([name, topics]) => ({ name, topics, status: 'unexecuted' })) : [];

async function run() {
  assert.ok(process.argv.length <= 3 && validModes.includes(mode), 'Use --check-008, --apply-008, or --exercise');
  assert.equal(Boolean(process.stdin.isTTY), false, 'Supply the local account password through stdin');
  const password = readFileSync(0, 'utf8');
  assert.ok(password && !/[\r\n]/.test(password), 'Expected a nonempty password without a newline');
  pool = mysql.createPool({
    socketPath, database, user: account, password, supportBigNumbers: true, bigNumberStrings: true,
    connectionLimit: 8, connectTimeout: 5000, multipleStatements: false,
  });
  const guard = await connection();
  try {
    if (mode !== '--exercise') {
      await deploy(guard, mode);
      return;
    }
    assert.equal(await preflight(guard), true, 'Migration 008 must be deployed before running fixtures');
    assert.deepEqual(await sql(guard, 'SELECT id FROM tenants WHERE slug IN (?,?)', tenantSlugs), []);
    assert.deepEqual(await sql(guard, 'SELECT id FROM users WHERE email IN (?,?)', emails), []);
  } finally {
    guard.release();
  }

  const { createApp } = await import(join(root, 'apps/api/src/app.js'));
  await seed();
  const app = createApp({ db: adapter, jwtSecret: secret });
  server = createServer((req, res) => httpContext.run(res, () => app(req, res))).listen(0, '127.0.0.1');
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
      loseNextResponse = false;
      await drainApi();
      currentCase = undefined;
    }
  }
}

const failures = [];
try {
  await run();
} catch (error) {
  failures.push({ phase: mode === '--exercise' ? 'run' : 'migration verification', error: errorSummary(error) });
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
  const output = join(root, 'docs/db102/evidence', `${marker}.json`);
  await writeFile(output, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  for (const record of evidence.cases) console.log(`${record.status.toUpperCase()} ${record.name}`);
  for (const failure of failures) console.error(failure.phase, failure.error.diagnostic ?? failure.error.code);
  if (evidence.migration008) {
    const { existedBefore, applied } = evidence.migration008;
    console.log(applied ? '008 applied. See evidence for post-DDL verification.'
      : existedBefore ? '008 already exists and matched the approved definition.'
      : '008 is absent. Read-only preflight verified the target and approved file.');
  }
  console.log(`${totals.passed} passed, ${totals.failed} failed, ${totals.skipped} skipped, ${totals.unexecuted} unexecuted; ${failures.length} runner errors. Evidence: ${output}`);
  if (totals.failed || totals.unexecuted || failures.length) process.exitCode = 1;
}
