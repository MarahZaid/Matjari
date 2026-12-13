import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createApp } from '../../apps/api/src/app.js';
import { withTransaction } from '../../apps/api/src/transaction.js';
import { assertLocalElastic, openElastic, openLocalDb } from '../../apps/api/src/search/local-config.js';
import { bulkOperations, candidateSearch, indexDefinition } from '../../apps/api/src/search/index.js';
import { keyFor, uint } from '../../apps/api/src/search/projection.js';
import { claim, deliver, settle } from '../../apps/api/src/search/worker.js';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const jwt = require('jsonwebtoken');
const [mode, recoveryMarker] = process.argv.slice(2);
const recovering = mode === '--cleanup' && /^p84-[a-f0-9]{32}$/.test(recoveryMarker ?? '');
const marker = recovering ? recoveryMarker : `p84-${randomUUID().replaceAll('-', '')}`;
const index = `matjari-${marker}`;
const alias = `${index}-write`;
const secret = randomUUID() + randomUUID();
const evidence = { marker, index, startedAt: new Date().toISOString(), cases: [], http: [], fixtures: {}, cleanup: {} };
let db, client, server, ownedIndex = false;
const fixtures = evidence.fixtures;
const execute = async (conn, sql, params) => (await conn.execute({ sql, timeout: 10000 }, params))[0];
const insert = async (conn, sql, params) => {
  await execute(conn, sql, params);
  return (await execute(conn, 'SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id'))[0].id;
};

async function scenario(name, work) {
  const entry = { name, status: 'running' };
  evidence.cases.push(entry);
  try { entry.observed = await work(); entry.status = 'passed'; }
  catch (error) { entry.status = 'failed'; throw error; }
}

async function fixturesForRun() {
  await withTransaction(db, async conn => {
    fixtures.user = await insert(conn, `INSERT INTO users (full_name, email, password_hash)
      VALUES (?, ?, '!disabled-password-login!')`, [marker, `${marker}@example.test`]);
    for (const label of ['a', 'b']) {
      const slug = `${marker}-${label}`;
      const tenantId = await insert(conn, 'INSERT INTO tenants (name, slug) VALUES (?, ?)', [slug, slug]);
      fixtures[label] = { tenantId, slug };
      const storeId = await insert(conn, 'INSERT INTO stores (tenant_id, name, slug) VALUES (?, ?, ?)', [tenantId, slug, slug]);
      fixtures[label].storeId = storeId;
      await execute(conn, "INSERT INTO tenant_memberships (tenant_id, user_id, role) VALUES (?, ?, 'owner')", [tenantId, fixtures.user]);
    }
  });
}

async function cleanup() {
  if (server) await new Promise(resolve => server.close(resolve));
  if (fixtures.user) {
    const owned = [fixtures.a, fixtures.b].filter(Boolean);
    await withTransaction(db, async conn => {
      const [actor] = await execute(conn, 'SELECT email FROM users WHERE id = ? FOR UPDATE', [fixtures.user]);
      if (actor) assert.equal(actor.email, `${marker}@example.test`);
      for (const fixture of owned) {
        const [tenant] = await execute(conn, 'SELECT slug FROM tenants WHERE id = ? FOR UPDATE', [fixture.tenantId]);
        if (!tenant) continue;
        assert.equal(tenant.slug, fixture.slug);
        const [store] = await execute(conn, 'SELECT slug FROM stores WHERE tenant_id = ? AND id = ? FOR UPDATE',
          [fixture.tenantId, fixture.storeId ?? '0']);
        if (store) assert.equal(store.slug, fixture.slug);
        const scope = [fixture.tenantId, fixture.storeId ?? '0'];
        const related = await execute(conn, 'SELECT id FROM products WHERE tenant_id = ? AND store_id = ? FOR UPDATE', scope);
        for (const product of related) assert.ok(fixture.ids?.includes(String(product.id)), 'Unexpected product in fixture scope');
        // All test products are created with zero initial stock and no adjustments. History FKs stay enforced.
        for (const id of fixture.ids || []) {
          const key = [...scope, id];
          for (const table of ['product_search_outbox', 'inventory']) {
            await execute(conn, `DELETE FROM ${table} WHERE tenant_id = ? AND store_id = ? AND product_id = ?`, key);
          }
          await execute(conn, 'DELETE FROM products WHERE tenant_id = ? AND store_id = ? AND id = ?', key);
        }
        await execute(conn, 'DELETE FROM audit_logs WHERE tenant_id = ? AND actor_user_id = ?', [fixture.tenantId, fixtures.user]);
        await execute(conn, 'DELETE FROM stores WHERE tenant_id = ? AND id = ?', scope);
        await execute(conn, 'DELETE FROM tenant_memberships WHERE tenant_id = ? AND user_id = ?', [fixture.tenantId, fixtures.user]);
        await execute(conn, 'DELETE FROM tenants WHERE id = ? AND slug = ?', [fixture.tenantId, fixture.slug]);
      }
      await execute(conn, 'DELETE FROM users WHERE id = ? AND email = ?', [fixtures.user, `${marker}@example.test`]);
    });
    const tables = ['tenants', 'stores', 'tenant_memberships', 'products', 'inventory', 'audit_logs', 'product_search_outbox'];
    for (const table of tables) {
      const column = table === 'tenants' ? 'id' : 'tenant_id';
      const rows = await execute(db, `SELECT COUNT(*) AS remaining FROM ${table}
        WHERE ${column} IN (?, ?)`, [fixtures.a?.tenantId ?? '0', fixtures.b?.tenantId ?? '0']);
      evidence.cleanup[table] = Number(rows[0].remaining);
    }
    const [user] = await execute(db, 'SELECT COUNT(*) AS remaining FROM users WHERE id = ? OR email = ?',
      [fixtures.user, `${marker}@example.test`]);
    evidence.cleanup.users = Number(user.remaining);
    assert.ok(Object.values(evidence.cleanup).every(count => count === 0));
  }
}

try {
  assert.ok(process.argv.length === 2 || (recovering && process.argv.length === 4), 'Unexpected arguments');
  db = await openLocalDb(process.env);
  if (recovering) {
    const prior = JSON.parse(await readFile(new URL(`../../docs/db102/evidence/${marker}.json`, import.meta.url)));
    assert.equal(prior.marker, marker);
    assert.equal(prior.index, index);
    assert.equal(prior.cleanup.indexAbsent, true);
    assert.ok(prior.cleanup.mysqlError && uint(prior.fixtures.user));
    for (const label of ['a', 'b']) {
      const fixture = prior.fixtures[label];
      assert.ok(uint(fixture.tenantId) && uint(fixture.storeId) && fixture.ids.every(id => uint(id)));
      assert.equal(fixture.slug, `${marker}-${label}`);
    }
    Object.assign(fixtures, prior.fixtures);
  } else {
    client = openElastic(process.env);
    await assertLocalElastic(client);
    await client.indices.create({ index, ...indexDefinition, aliases: { [alias]: { is_write_index: true } } });
    ownedIndex = true;
    await fixturesForRun();
    const engine = candidateSearch({
      openPointInTime: args => client.openPointInTime({ ...args, index }),
      closePointInTime: args => client.closePointInTime(args),
      search: args => client.search(args),
    }, secret);
    let bulkResults;
    const worker = { bulk: async args => {
      const response = await client.bulk({ ...args, operations: args.operations.map(operation =>
        operation.update ? { update: { ...operation.update, _index: alias } } : operation) });
      bulkResults = response.items.map(item => item.update.result);
      return response;
    } };
    let injectOutboxFailure = false;
    const apiDb = {
      execute: (...args) => db.execute(...args),
      async getConnection() {
        const connection = await db.getConnection();
        return {
          beginTransaction: () => connection.beginTransaction(),
          commit: () => connection.commit(),
          rollback: () => connection.rollback(),
          release: () => connection.release(),
          execute(sql, params) {
            if (injectOutboxFailure && sql.startsWith('INSERT INTO product_search_outbox')) {
              throw new Error('P84 test-only outbox failure');
            }
            return connection.execute({ sql, timeout: 10000 }, params);
          },
        };
      },
    };
    server = createApp({ db: apiDb, jwtSecret: secret, productSearch: engine }).listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    const token = jwt.sign({}, secret, { subject: fixtures.user, expiresIn: '10m' });
    const base = `http://127.0.0.1:${server.address().port}`;
    const productPath = fixture => `/api/tenants/${fixture.tenantId}/stores/${fixture.storeId}/products`;
    const publicPath = fixture => `/api/stores/${fixture.slug}/products?q=${encodeURIComponent('قهوة Café')}&sort=relevance`;
    async function request(path, expected, method = 'GET', body) {
      const response = await fetch(base + path, { method, signal: AbortSignal.timeout(15000),
        headers: method === 'GET' ? {} : { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body && { body: JSON.stringify(body) }) });
      const result = response.status === 204 ? null : await response.json();
      evidence.http.push({ method, path, status: response.status, expected, result });
      assert.equal(response.status, expected);
      return result;
    }
    async function publish(fixture) {
      const rows = await claim(db, 25, fixture.tenantId);
      const result = await deliver(db, worker, rows);
      assert.equal(result.states.delivered, rows.length);
      await client.indices.refresh({ index });
      return rows;
    }

    let original;
    await scenario('Commit outbox, publish bilingual search, hydrate live scope and exact decimal', async () => {
      for (const name of ['a', 'b']) {
        const fixture = fixtures[name];
        fixture.ids = [];
        const { product } = await request(productPath(fixture), 201, 'POST', {
          name: 'قهوة Café', sku: 'P84-SEARCH', price: '99999999999.99', active: true,
        });
        fixture.ids.push(product.id);
        const [committed] = await execute(db, `SELECT CAST(p.search_revision AS CHAR) AS revision,
          (SELECT COUNT(*) FROM audit_logs WHERE tenant_id=p.tenant_id AND entity_type='product' AND entity_id=p.id AND action='product_created') AS audits,
          (SELECT COUNT(*) FROM product_search_outbox WHERE tenant_id=p.tenant_id AND store_id=p.store_id AND product_id=p.id AND state='pending') AS events
          FROM products p WHERE p.tenant_id=? AND p.store_id=? AND p.id=?`, [fixture.tenantId, fixture.storeId, product.id]);
        assert.deepEqual([committed.revision, Number(committed.audits), Number(committed.events)], ['1', 1, 1]);
        fixture.createdCommit = committed;
        const rows = await publish(fixture);
        assert.equal(rows.length, 1);
        if (name === 'a') original = rows[0];
      }
      const a = await request(publicPath(fixtures.a), 200);
      const b = await request(publicPath(fixtures.b), 200);
      assert.deepEqual(a.products.map(p => [p.id, p.price, p.availability]), [[fixtures.a.ids[0], '99999999999.99', 'OUT_OF_STOCK']]);
      assert.deepEqual(b.products.map(p => p.id), fixtures.b.ids);
      return { a: a.products[0].id, b: b.products[0].id, originalRevision: original.revision };
    });

    await scenario('Injected enqueue failure rolls back the actual MySQL product transaction', async () => {
      const a = fixtures.a;
      const key = [a.tenantId, a.storeId, a.ids[0]];
      const before = await execute(db, 'SELECT name, search_revision AS revision FROM products WHERE tenant_id=? AND store_id=? AND id=?', key);
      const [beforeAudit] = await execute(db,
        "SELECT COUNT(*) AS total FROM audit_logs WHERE tenant_id=? AND entity_type='product' AND entity_id=?", [a.tenantId, a.ids[0]]);
      const [beforeOutbox] = await execute(db,
        'SELECT COUNT(*) AS total FROM product_search_outbox WHERE tenant_id=? AND store_id=? AND product_id=?', key);
      injectOutboxFailure = true;
      try { await request(`${productPath(a)}/${a.ids[0]}`, 500, 'PATCH', { name: 'Uncommitted fixture' }); }
      finally { injectOutboxFailure = false; }
      assert.deepEqual(await execute(db, 'SELECT name, search_revision AS revision FROM products WHERE tenant_id=? AND store_id=? AND id=?', key), before);
      const [afterAudit] = await execute(db,
        "SELECT COUNT(*) AS total FROM audit_logs WHERE tenant_id=? AND entity_type='product' AND entity_id=?", [a.tenantId, a.ids[0]]);
      const [afterOutbox] = await execute(db,
        'SELECT COUNT(*) AS total FROM product_search_outbox WHERE tenant_id=? AND store_id=? AND product_id=?', key);
      assert.deepEqual(afterAudit, beforeAudit);
      assert.deepEqual(afterOutbox, beforeOutbox);
      return { product: before[0], audits: Number(afterAudit.total), outbox: Number(afterOutbox.total) };
    });

    await scenario('Stale revisions hide obsolete matches, lease expiry recovers, and tombstones win', async () => {
      const a = fixtures.a;
      const id = a.ids[0];
      await request(`${productPath(a)}/${id}`, 200, 'PATCH', { name: 'قهوة Café Blend' });
      assert.deepEqual((await request(publicPath(a), 200)).products, []);
      const contenders = await Promise.all([claim(db, 1, a.tenantId), claim(db, 1, a.tenantId)]);
      assert.deepEqual(contenders.map(rows => rows.length).sort(), [0, 1]);
      const [firstLease] = contenders.flat();
      const appliedWithoutAck = await client.bulk({
        operations: bulkOperations(alias, [firstLease.payload]), require_alias: true,
      });
      assert.equal(appliedWithoutAck.items[0].update.result, 'updated');
      await execute(db, `UPDATE product_search_outbox SET lease_expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND
        WHERE id = ? AND tenant_id = ? AND lease_token = ?`, [firstLease.id, a.tenantId, firstLease.leaseToken]);
      const [secondLease] = await publish(a);
      assert.deepEqual(bulkResults, ['noop']);
      assert.equal(firstLease.id, secondLease.id);
      assert.notDeepEqual(firstLease.leaseToken, secondLease.leaseToken);
      assert.equal(await settle(db, firstLease, { success: true }), 'lease_lost');
      await request(`${productPath(a)}/${id}`, 204, 'DELETE');
      const [tombstone] = await publish(a);
      assert.equal(tombstone.eventType, 'tombstone');
      const late = await client.bulk({ operations: bulkOperations(alias, [original.payload]), require_alias: true });
      assert.equal(late.items[0].update.result, 'noop');
      const stored = await client.get({ index, id: keyFor(original.payload) });
      assert.equal(stored._source.deleted, true);
      assert.deepEqual((await request(publicPath(a), 200)).products, []);
      return { claimedCounts: contenders.map(rows => rows.length), expiredRow: firstLease.id, appliedWithoutAck: true, recoveredReplay: 'noop', tombstone: stored._source.revision, delayedUpsert: 'noop' };
    });
    await scenario('Ranked results and scoped cursor continuation without duplicates', async () => {
      const a = fixtures.a;
      const ranked = [];
      for (const [sku, name, description] of [
        ['P84-LOW', 'Accessories', 'Café قهوة'],
        ['P84-MID', 'Café قهوة', null],
        ['P84-HIGH', 'قهوة Café', null],
      ]) {
        const { product } = await request(productPath(a), 201, 'POST', {
          name, description, sku, price: '10.00', active: true,
        });
        a.ids.push(product.id);
        ranked.unshift(product.id);
      }
      assert.equal((await publish(a)).length, 3);
      const pit = await engine.open();
      let latest = pit;
      let hits;
      try {
        const page = await engine.batch({ pit, size: 10, q: 'قهوة Café', store: a });
        latest = page.pit;
        hits = page.hits;
        assert.deepEqual(hits.map(hit => hit.productId), ranked);
        assert.ok(hits[0].sort[0] > hits[1].sort[0] && hits[1].sort[0] > hits[2].sort[0]);
      } finally {
        await engine.close(latest);
      }
      const path = publicPath(a) + '&limit=1&currency=USD&maxPrice=10.00&availability=OUT_OF_STOCK';
      const ids = [];
      let cursor;
      for (let page = 0; page < ranked.length; page++) {
        const result = await request(path + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), 200);
        assert.equal(result.products.length, 1);
        assert.equal(result.products[0].store.slug, a.slug);
        ids.push(result.products[0].id);
        cursor = result.nextCursor;
        if (page === 0) {
          assert.ok(cursor);
          const wrongScope = path.replace(a.slug, fixtures.b.slug);
          await request(wrongScope + '&cursor=' + encodeURIComponent(cursor), 400);
        }
        if (page < ranked.length - 1) assert.ok(cursor);
      }
      assert.equal(cursor, null);
      assert.equal(new Set(ids).size, ranked.length);
      assert.deepEqual(ids, ranked);
      const excluded = await request(path.replace('maxPrice=10.00', 'maxPrice=9.99'), 200);
      assert.deepEqual(excluded, { products: [], nextCursor: null });
      const global = '/api/products?q=' + encodeURIComponent('قهوة Café') + '&sort=relevance';
      await execute(db, "UPDATE stores SET status='suspended' WHERE tenant_id=? AND id=?", [a.tenantId, a.storeId]);
      await request(publicPath(a), 404);
      assert.deepEqual((await request(global, 200)).products.map(product => product.id), fixtures.b.ids);
      await execute(db, "UPDATE stores SET status='active' WHERE tenant_id=? AND id=?", [a.tenantId, a.storeId]);
      await execute(db, "UPDATE tenants SET status='suspended' WHERE id=?", [fixtures.b.tenantId]);
      await request(publicPath(fixtures.b), 404);
      assert.deepEqual((await request(global, 200)).products.map(product => product.id), ranked);
      return { rankedIds: ids, scores: hits.map(hit => hit.sort[0]), pageSize: 1,
        pages: ids.length, crossScopeCursorStatus: 400, maximumPriceExcludedAll: true, suspendedScopesExcluded: [a.slug, fixtures.b.slug] };
    });

  }
} catch (error) {
  evidence.failure = { name: error.name, code: error.code, status: error.meta?.statusCode,
    ...(error.code === 'ERR_ASSERTION' && { assertion: error.stack.split('\n').find(line => line.includes('review-product-search.mjs'))?.trim() }),
    ...(error.meta?.body?.error?.type && { elasticErrorType: error.meta.body.error.type }) };
  process.exitCode = 1;
} finally {
  try { await cleanup(); }
  catch (error) {
    evidence.cleanup.mysqlError = true;
    evidence.cleanup.error = { name: error.name, code: error.code, errno: error.errno,
      location: error.stack.split('\n').find(line => line.includes('review-product-search.mjs'))?.trim() };
    process.exitCode = 1;
  }
  try {
    if (ownedIndex) {
      await client.indices.delete({ index });
      evidence.cleanup.indexAbsent = !(await client.indices.exists({ index }));
      if (!evidence.cleanup.indexAbsent) process.exitCode = 1;
    }
  } catch { evidence.cleanup.indexError = true; process.exitCode = 1; }
  await Promise.allSettled([client?.close(), db?.end()]);
  evidence.finishedAt = new Date().toISOString();
  const file = new URL(`../../docs/db102/evidence/${marker}${recovering ? `-cleanup-${randomUUID().slice(0, 8)}` : ''}.json`, import.meta.url);
  await writeFile(file, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(file.pathname);
}
