import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';

const secret = 'category-test-secret'.repeat(2);
const actor = '9007199254740993';
const tenant = '9007199254740995';
const store = '9007199254740997';
const categoryId = '18446744073709551615';
const path = (t = tenant, s = store) => `/api/tenants/${t}/stores/${s}/categories`;
const item = `${path()}/${categoryId}`;
const token = jwt.sign({}, secret, { subject: actor, expiresIn: '1h' });
const current = { name: 'Shoes', slug: 'shoes' };
const category = (fields = current, id = categoryId) => ({ id, tenantId: tenant, storeId: store, ...fields });
const error = (code, message = code) => Object.assign(new Error(message), { code });

const query = (pattern, params, result = []) => ({ pattern, params, result });
const user = (status = 'active', platformRole = 'customer') =>
  query(/^SELECT id, full_name .* FROM users WHERE id = \?$/, [actor], [{ id: actor, status, platformRole }]);
const member = (role = 'seller', status = 'active', t = tenant) =>
  query(/FROM tenant_memberships m JOIN tenants t .*WHERE m.tenant_id = \? AND m.user_id = \?$/, [t, actor], role ? [{ role, status }] : []);
const lockUser = (status = 'active') => query(/^SELECT status FROM users WHERE id = \? FOR UPDATE$/, [actor], [{ status }]);
const lockTenant = (status = 'active') => query(/^SELECT status FROM tenants WHERE id = \? FOR UPDATE$/, [tenant], [{ status }]);
const lockMember = (role = 'seller') => query(/^SELECT role FROM tenant_memberships WHERE tenant_id = \? AND user_id = \? FOR UPDATE$/, [tenant, actor], role ? [{ role }] : []);
const lockStore = (rows = [{ id: store, status: 'suspended' }], s = store) =>
  query(/^SELECT id FROM stores WHERE tenant_id = \? AND id = \? FOR UPDATE$/, [tenant, s], rows);
const lockCategory = (rows = [current], s = store) =>
  query(/^SELECT name, slug FROM categories WHERE tenant_id = \? AND store_id = \? AND id = \? FOR UPDATE$/, [tenant, s, categoryId], rows);
const locks = () => [lockUser(), lockTenant(), lockMember(), lockStore()];
const list = (rows, t = tenant, s = store) => query(
  /^SELECT s.id AS scopedStoreId, CAST\(c.id AS CHAR\) AS id, c.name, c.slug FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id AND t.status = 'active' JOIN users u ON u.id = m.user_id AND u.status = 'active' LEFT JOIN stores s ON s.tenant_id = m.tenant_id AND s.id = \? LEFT JOIN categories c ON c.tenant_id = s.tenant_id AND c.store_id = s.id WHERE m.tenant_id = \? AND m.user_id = \? ORDER BY c.name, c.id$/,
  [s, t, actor], rows,
);
const insert = (name, slug, result) => query(/^INSERT INTO categories \(tenant_id, store_id, name, slug\) VALUES \(\?, \?, \?, \?\)$/, [tenant, store, name, slug], result);
const lastId = () => query(/^SELECT CAST\(LAST_INSERT_ID\(\) AS CHAR\) AS id$/, [], [{ id: categoryId }]);
const update = (name, slug, result) => query(/^UPDATE categories SET name = \?, slug = \? WHERE tenant_id = \? AND store_id = \? AND id = \?$/, [name, slug, tenant, store, categoryId], result);
const remove = result => query(/^DELETE FROM categories WHERE tenant_id = \? AND store_id = \? AND id = \?$/, [tenant, store, categoryId], result);
const audit = (action, details = {}, result) => query(
  /^INSERT INTO audit_logs \(actor_user_id, tenant_id, entity_type, entity_id, action, details\) VALUES \(\?, \?, \?, \?, \?, \?\)$/,
  [actor, tenant, 'product_category', categoryId, `product_category_${action}`, JSON.stringify({ storeId: store, ...details })], result,
);

async function run({ reads = [user(), member()], transactions = [], requests, afterResponse }) {
  const unexpected = [];
  const events = [];
  const committedAudits = [];
  let acquired = 0;
  function verify(fn) {
    try { return fn(); } catch (e) {
      unexpected.push(e);
      throw e;
    }
  }
  async function execute(queue, channel, sql, params = []) {
    const expected = verify(() => {
      const step = queue.shift();
      assert.ok(step, `Unexpected ${channel} SQL: ${sql}`);
      assert.match(sql.replace(/\s+/g, ' ').trim(), step.pattern);
      if (typeof step.params === 'function') step.params(params);
      else assert.deepEqual(params, step.params);
      return step;
    });
    if (expected.result instanceof Error) throw expected.result;
    return [expected.result];
  }
  const db = {
    execute: (sql, params) => execute(reads, 'pool', sql, params),
    async getConnection() {
      const index = acquired++;
      const tx = verify(() => {
        assert.ok(transactions[index], 'Unexpected transaction');
        return transactions[index];
      });
      let pendingAudit;
      events.push([index, 'acquire']);
      return {
        async beginTransaction() { events.push([index, 'begin']); },
        async execute(sql, params) {
          const result = await execute(tx.steps, `connection ${index}`, sql, params);
          if (sql.startsWith('INSERT INTO audit_logs')) pendingAudit = params;
          return result;
        },
        async commit() {
          events.push([index, 'commit']);
          if (tx.commitError) throw tx.commitError;
          if (pendingAudit) committedAudits.push(pendingAudit);
        },
        async rollback() { events.push([index, 'rollback']); pendingAudit = undefined; },
        release() { events.push([index, 'release']); },
      };
    },
  };
  const server = createApp({ db, jwtSecret: secret }).listen(0, '127.0.0.1');
  try {
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    for (const req of requests) {
      const { method = 'GET', url = path(), jwt: auth = token, body, raw, status, expected } = req;
      const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
        method,
        headers: {
          ...(auth ? { authorization: `Bearer ${auth}` } : {}),
          ...(body !== undefined || raw !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      });
      assert.equal(response.status, status, `${method} ${url} ${JSON.stringify(body)}`);
      if (status === 204) assert.equal(await response.text(), '');
      else if (expected !== undefined) {
        assert.deepEqual(await response.json(), typeof expected === 'function' ? expected() : expected);
      }
      else assert.equal(typeof (await response.json()).error, 'string');
    }
    assert.deepEqual(unexpected, []);
    assert.deepEqual(reads, []);
    assert.equal(acquired, transactions.length);
    transactions.forEach(({ steps }) => assert.deepEqual(steps, []));
    assert.deepEqual(events, transactions.flatMap((tx, index) => [
      [index, 'acquire'], [index, 'begin'],
      ...(tx.commitError ? [[index, 'commit'], [index, 'rollback']] : [[index, tx.end ?? 'commit']]),
      [index, 'release'],
    ]));
    assert.equal(committedAudits.length, transactions.filter(tx => tx.audited).length);
    afterResponse?.(committedAudits);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

for (const [label, auth] of [
  ['missing', null],
  ['invalid', jwt.sign({}, 'wrong-secret', { subject: actor })],
  ['expired', jwt.sign({}, secret, { subject: actor, expiresIn: -60 })],
]) {
  test(`category authentication rejects ${label} JWT with 401`, () =>
    run({ reads: [], requests: [{ jwt: auth, status: 401 }] }));
}

for (const [label, reads, status] of [
  ['inactive user', [user('disabled')], 401],
  ['inactive tenant', [user(), member('owner', 'suspended')], 403],
  ['missing membership', [user(), member(null)], 403],
  ['platform admin without membership', [user('active', 'platform_admin'), member(null)], 403],
]) {
  test(`category authorization rejects ${label}`, () => run({ reads, requests: [{ status }] }));
}

for (const [label, lockSteps] of [
  ['user disabled', [lockUser('disabled')]],
  ['tenant suspended', [lockUser(), lockTenant('suspended')]],
  ['membership revoked', [lockUser(), lockTenant(), lockMember(null)]],
]) {
  test(`mutation returns 403 when ${label} after middleware`, () => run({
    transactions: [{ steps: lockSteps, end: 'rollback' }],
    requests: [{ method: 'POST', body: current, status: 403 }],
  }));
}

test('route IDs reject zero, negatives, malformed values, and unsigned overflow before scope SQL', () => {
  const requests = ['0', '-1', '01', '5x', '1.5', '18446744073709551616', '100000000000000000000'].flatMap(id => [
    { url: path(id), status: 400 },
    { url: path(tenant, id), status: 400 },
    { method: 'DELETE', url: `${path()}/${id}`, status: 400 },
  ]);
  return run({ reads: requests.map(() => user()), requests });
});

test('owner can list a suspended store with maximum unsigned scope and exact string IDs', () => {
  const rows = [
    { id: '2', name: 'A', slug: 'a-two' },
    { id: '10', name: 'A', slug: 'a-ten' },
    { id: categoryId, name: 'Z', slug: 'z' },
  ];
  return run({
    reads: [user(), member('owner', 'active', categoryId),
      list(rows.map(row => ({ scopedStoreId: categoryId, ...row })), categoryId, categoryId)],
    requests: [{
      url: path(categoryId, categoryId), status: 200,
      expected: { categories: rows.map(row => ({ ...row, tenantId: categoryId, storeId: categoryId })) },
    }],
  });
});

for (const [label, t, s, rows, status, expected] of [
  ['empty store', tenant, store, [{ scopedStoreId: store, id: null }], 200, { categories: [] }],
  ['missing store', tenant, '30', [{ scopedStoreId: null }], 404],
  ['store outside tenant', '40', store, [{ scopedStoreId: null }], 404],
  ['other store in tenant', tenant, '50', [{ scopedStoreId: '50', id: '5', name: 'Other', slug: 'other' }],
    200, { categories: [{ id: '5', tenantId: tenant, storeId: '50', name: 'Other', slug: 'other' }] }],
  ['membership revoked before list query', tenant, store, [], 403],
]) {
  test(`GET categories: ${label}`, () => run({
    reads: [user(), member('seller', 'active', t), list(rows, t, s)],
    requests: [{ url: path(t, s), status, expected }],
  }));
}

test('mutation rejects a missing or out-of-scope store before category SQL', () => run({
  transactions: [{ steps: [...locks().slice(0, -1), lockStore([], '30')], end: 'rollback' }],
  requests: [{ method: 'POST', url: path(tenant, '30'), body: current, status: 404 }],
}));

for (const [label, body, fields] of [
  ['explicit slug', { name: '  Shoes  ', slug: 'custom-2' }, { name: 'Shoes', slug: 'custom-2' }],
  ['accented names, Unicode and punctuation', { name: '  Café & 🛍 Ｔｅａ!  ' }, { name: 'Café & 🛍 Ｔｅａ!', slug: 'cafe-tea' }],
  ['minimum lengths', { name: 'A', slug: 'a' }, { name: 'A', slug: 'a' }],
  ['maximum lengths by code point', { name: '🛍'.repeat(120), slug: 'a'.repeat(140) }, { name: '🛍'.repeat(120), slug: 'a'.repeat(140) }],
  ['generated slug capped at 140', { name: 'ﬃ'.repeat(50) }, { name: 'ﬃ'.repeat(50), slug: 'ffi'.repeat(47).slice(0, 140) }],
  ['generated slug cutoff removes a hyphen', { name: 'ﬃ'.repeat(46) + 'a b' }, { name: 'ﬃ'.repeat(46) + 'a b', slug: 'ffi'.repeat(46) + 'a' }],
]) {
  test(`POST categories: ${label}`, () => run({
    transactions: [{ steps: [...locks(), insert(fields.name, fields.slug), lastId(), audit('created')], audited: true }],
    requests: [{ method: 'POST', body, status: 201, expected: { category: category(fields) } }],
  }));
}

test('POST allows two categories with the same name and distinct slugs', () => {
  const bodies = [current, { ...current, slug: 'other-shoes' }];
  return run({
    reads: bodies.flatMap(() => [user(), member()]),
    transactions: bodies.map((body, index) => {
      const id = String(BigInt(categoryId) - BigInt(index));
      const idRead = { ...lastId(), result: [{ id }] };
      const entry = audit('created');
      entry.params[3] = id;
      return { steps: [...locks(), insert(body.name, body.slug), idRead, entry], audited: true };
    }),
    requests: bodies.map((body, index) => ({
      method: 'POST', body, status: 201,
      expected: { category: category(body, String(BigInt(categoryId) - BigInt(index))) },
    })),
  });
});

for (const [label, name, collisions, status] of [
  ['Arabic fallback', 'أحذية', 0, 201],
  ['punctuation fallback retries collisions', '?!', 2, 201],
  ['fallback exhaustion', 'أحذية', 3, 409],
]) {
  test(`POST categories: ${label}`, () => {
    const candidates = new Set();
    let slug;
    const bind = params => {
      assert.deepEqual(params.slice(0, 3), [tenant, store, name]);
      assert.match(params[3], /^category-[a-f0-9]{32}$/);
      assert.ok(!candidates.has(params[3]));
      slug = params[3];
      candidates.add(slug);
    };
    const steps = [...locks()];
    for (let i = 0; i < collisions + Number(status === 201); i++) {
      const step = insert(name, '', i < collisions ? error('ER_DUP_ENTRY') : []);
      steps.push({ ...step, params: bind });
    }
    if (status === 201) steps.push(lastId(), audit('created'));
    const request = {
      method: 'POST', body: { name }, status,
      expected: status === 201 ? () => ({ category: category({ name, slug }) }) : undefined,
    };
    return run({ transactions: [{ steps, audited: status === 201, end: status === 201 ? 'commit' : 'rollback' }],
      requests: [request] });
  });
}

for (const body of [current, { name: 'Shoes' }]) {
  test(`POST returns 409 for ordinary ${body.slug ? 'explicit' : 'generated'} duplicate slug without retry`, () => run({
    transactions: [{ steps: [...locks(), insert('Shoes', 'shoes', error('ER_DUP_ENTRY'))], end: 'rollback' }],
    requests: [{ method: 'POST', body, status: 409 }],
  }));
}

for (const method of ['POST', 'PATCH']) {
  test(`${method} rejects invalid JSON bodies and category fields without opening a transaction`, () => {
    const bodies = [null, [], {}, { id: categoryId }, { tenantId: tenant }, { storeId: store },
      { name: 'Shoes', extra: true }, { name: null }, { name: 1 }, { name: '   ' },
      { name: 'a'.repeat(121) }, { name: '\ud800' },
      ...[null, true, '', 'A', 'a b', 'a--b', '-a', 'a-', 'أ', 'a\n', 'a'.repeat(141)]
        .map(slug => ({ name: 'Shoes', slug }))];
    if (method === 'POST') bodies.push({ slug: 'missing-name' });
    const url = method === 'POST' ? path() : item;
    const requests = bodies.map(body => ({ method, url, body, status: 400 }));
    return run({ reads: bodies.slice(1).flatMap(() => [user(), member()]),
      requests: [...requests, { method, url, raw: '{"name":', status: 400 }] });
  });
}

for (const [label, body, fields, changedFields] of [
  ['name only', { name: ' Boots ' }, { name: 'Boots', slug: 'shoes' }, ['name']],
  ['slug only', { slug: 'new-slug' }, { name: 'Shoes', slug: 'new-slug' }, ['slug']],
  ['combined', { name: 'Boots', slug: 'boots' }, { name: 'Boots', slug: 'boots' }, ['name', 'slug']],
  ['no-op', { name: ' Shoes ', slug: 'shoes' }, current, []],
]) {
  test(`PATCH categories: ${label}`, () => run({
    transactions: [{
      steps: [...locks(), lockCategory(), ...(changedFields.length
        ? [update(fields.name, fields.slug), audit('updated', { changedFields })] : [])],
      audited: changedFields.length > 0,
    }],
    requests: [{ method: 'PATCH', url: item, body, status: 200, expected: { category: category(fields) } }],
  }));
}

test('PATCH returns 409 for duplicate slug and rolls back before audit', () => run({
  transactions: [{ steps: [...locks(), lockCategory(), update('Shoes', 'taken', error('ER_DUP_ENTRY'))], end: 'rollback' }],
  requests: [{ method: 'PATCH', url: item, body: { slug: 'taken' }, status: 409 }],
}));

for (const method of ['PATCH', 'DELETE']) {
  for (const [label, s] of [['missing', store], ['out of scope', '40']]) {
    test(`${method} returns 404 for ${label} category`, () => run({
      transactions: [{ steps: [...locks().slice(0, -1), lockStore([{ id: s }], s), lockCategory([], s)], end: 'rollback' }],
      requests: [{ method, url: `${path(tenant, s)}/${categoryId}`,
        body: method === 'PATCH' ? { name: 'Boots' } : undefined, status: 404 }],
    }));
  }
}

test('DELETE commits and returns 204 with empty body', () => run({
  transactions: [{ steps: [...locks(), lockCategory(), remove(), audit('deleted')], audited: true }],
  requests: [{ method: 'DELETE', url: item, status: 204 }],
}));

for (const [label, failure, status] of [
  ['product reference', Object.assign(error('ER_ROW_IS_REFERENCED_2'), {
    sqlMessage: 'Cannot delete or update a parent row: a foreign key constraint fails (`matjari_dev`.`products`, CONSTRAINT `fk_products_category` FOREIGN KEY (`tenant_id`, `store_id`, `category_id`) REFERENCES `categories` (`tenant_id`, `store_id`, `id`))',
  }), 409],
  ['unrelated FK error', error('ER_ROW_IS_REFERENCED_2', 'Cannot delete: CONSTRAINT `fk_other_category` FOREIGN KEY'), 500],
  ['unrelated SQL error', error('ER_LOCK_WAIT_TIMEOUT'), 500],
]) {
  test(`DELETE rolls back on ${label} and returns ${status}`, () => run({
    transactions: [{ steps: [...locks(), lockCategory(), remove(failure)], end: 'rollback' }],
    requests: [{ method: 'DELETE', url: item, status }],
  }));
}

for (const [label, rows, status] of [
  ['referenced by an inactive product', [{ id: '12', active: 0 }], 409],
  ['without a scoped product reference', [], 500],
]) {
  test(`DELETE handles a legacy FK error ${label}`, () => run({
    transactions: [{ steps: [
      ...locks(), lockCategory(),
      remove(error('ER_ROW_IS_REFERENCED', 'Cannot delete or update a parent row: a foreign key constraint fails')),
      query(/^SELECT id FROM products WHERE tenant_id = \? AND store_id = \? AND category_id = \? LIMIT 1 FOR SHARE$/,
        [tenant, store, categoryId], rows),
    ], end: 'rollback' }],
    requests: [{ method: 'DELETE', url: item, status,
      expected: status === 409 ? { error: 'Category is referenced by a product. Inactive products also prevent deletion.' } : undefined }],
  }));
}

test('audit failure rolls back the mutation on the same connection', () => run({
  transactions: [{ steps: [...locks(), insert('Shoes', 'shoes'), lastId(),
    audit('created', {}, error('ER_QUERY_INTERRUPTED'))], end: 'rollback' }],
  requests: [{ method: 'POST', body: current, status: 500 }],
}));

test('DELETE commit failure prevents a successful HTTP response or committed audit', () => run({
  transactions: [{ steps: [...locks(), lockCategory(), remove(), audit('deleted')], commitError: error('COMMIT_FAILED') }],
  requests: [{ method: 'DELETE', url: item, status: 500 }],
}));

test('deadlock retry uses a fresh transaction and commits only one audit', () => {
  const steps = () => [...locks(), insert('Shoes', 'shoes'), lastId(), audit('created')];
  return run({
    transactions: [
      { steps: steps(), commitError: error('ER_LOCK_DEADLOCK') },
      { steps: steps(), audited: true },
    ],
    requests: [{ method: 'POST', body: current, status: 201, expected: { category: category() } }],
    afterResponse: audits => assert.equal(audits[0][4], 'product_category_created'),
  });
});

test('deadlock retries stop after three attempts without a successful audit', () => run({
  transactions: Array.from({ length: 3 }, () => ({
    steps: [...locks(), insert('Shoes', 'shoes', error('ER_LOCK_DEADLOCK'))], end: 'rollback',
  })),
  requests: [{ method: 'POST', body: current, status: 500 }],
}));

test('admin audit redacts category details by action and preserves existing allowlists', async () => {
  const rows = [
    ['product_category', 'product_category_updated', JSON.stringify({
      storeId: categoryId, changedFields: ['name', 'slug', 'name', 'secret', 1], secret: 'hidden', from: 'active',
    }), { storeId: categoryId, changedFields: ['name', 'slug'] }],
    ['product_category', 'product_category_created', { storeId: store, changedFields: ['name'], password: 'hidden' }, { storeId: store }],
    ['product_category', 'product_category_deleted', { storeId: '18446744073709551616', changedFields: ['slug'] }, {}],
    ['product_category', 'product_category_deleted', { storeId: 5 }, {}],
    ['product_category', 'unexpected', { storeId: store, from: 'active' }, {}],
    ['store', 'store_updated', { fields: ['name', 'secret'], storeId: store, secret: 'hidden' }, { fields: ['name'] }],
    ['membership', 'membership_changed', { from: 'owner', to: 'seller', secret: 'hidden' }, { from: 'owner', to: 'seller' }],
  ];
  const logs = rows.map(([entityType, action, details]) => ({ entityType, action, details }));
  await run({
    reads: [user('active', 'platform_admin'), query(/SELECT COUNT\(\*\).*FROM audit_logs/, [], [{ total: logs.length }]),
      query(/SELECT a.id.*FROM audit_logs/, [20, 0], logs)],
    requests: [{ url: '/api/admin/audit-logs', status: 200, expected: {
      logs: logs.map((row, i) => ({ ...row, details: rows[i][3] })), total: logs.length, page: 1, pageSize: 20,
    } }],
  });
});
