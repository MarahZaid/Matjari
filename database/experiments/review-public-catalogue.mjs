#!/usr/bin/env node
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stat, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { createApp } from '../../apps/api/src/app.js';

const root = resolve(import.meta.dirname, '../..');
const require = createRequire(join(root, 'apps/api/package.json'));
const mysql = require('mysql2/promise');
const sharp = require('sharp');
const database = 'matjari_dev';
const socketPath = '/run/mysqld/mysqld.sock';
const user = 'matjari_dev_user';
const marker = `p63-${randomUUID().replaceAll('-', '')}`;
const output = join(root, 'docs/db102/evidence', `${marker}.json`);
const tables = ['tenants', 'stores', 'categories', 'products', 'inventory', 'product_media'];
const fixtures = Object.fromEntries(tables.map(table => [table, []]));
const context = new AsyncLocalStorage();
const started = performance.now();
const evidence = { marker, startedAt: new Date().toISOString(), fixtures, cases: [], events: [], cleanup: null };
let pool, listener, base, stage = 'configuration', currentCase;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const productsPath = '/api/products';
const productPath = id => `${productsPath}/${id}`;
const storePath = store => `/api/stores/${store.slug}`;
const errorInfo = error => ({
  code: error.code ?? 'RUNNER_ERROR', errno: error.errno, sqlState: error.sqlState,
  ...(error instanceof assert.AssertionError ? { diagnostic: error.message, actual: error.actual, expected: error.expected } : {}),
});

function event(type, details = {}) {
  evidence.events.push({ sequence: evidence.events.length + 1, elapsedMs: performance.now() - started,
    stage, case: currentCase, type, ...details });
}

async function command(conn, method, statement, params = []) {
  try {
    return (await conn[method]({ sql: statement, timeout: 8000 }, params))[0];
  } catch (error) {
    if (error.code === 'PROTOCOL_SEQUENCE_TIMEOUT') conn.destroy();
    throw error;
  }
}
const sql = (conn, statement, params) => command(conn, 'execute', statement, params);
// Transaction control and session settings use the text protocol with static SQL.
const transition = (conn, statement) => command(conn, 'query', statement);
const marks = values => values.map(() => '?').join(', ');

async function identity(conn) {
  const [[row]] = await conn.query({ sql: `SELECT DATABASE() AS db, VERSION() AS version, @@hostname AS host,
    @@socket AS socket, CURRENT_USER() AS account, @@session.foreign_key_checks AS fk,
    @@session.transaction_isolation AS isolationLevel, @@session.sql_mode AS sqlMode,
    @@session.autocommit AS autocommit`, timeout: 5000 });
  assert.equal(row.db, database);
  assert.equal(row.host.toLowerCase(), 'desktop-feqilqq');
  assert.match(row.version, /^8\.0\.46(?:[-+].*)?$/);
  assert.ok([socketPath, '/var/run/mysqld/mysqld.sock'].includes(row.socket));
  assert.equal(row.account, `${user}@localhost`);
  assert.equal(Number(row.fk), 1);
  assert.equal(Number(row.autocommit), 1);
  assert.match(row.sqlMode, /(?:^|,)STRICT_(?:TRANS|ALL)_TABLES(?:,|$)/);
  return row;
}

async function checkout() {
  const conn = await pool.getConnection();
  try {
    await identity(conn);
    return conn;
  } catch (error) {
    conn.destroy();
    throw error;
  }
}

const expectedSchema = {
  tenants: [/\x60id\x60 bigint unsigned NOT NULL AUTO_INCREMENT/, /\x60status\x60 enum\('active','suspended'\)/],
  stores: [/UNIQUE KEY `uq_stores_slug` \(`slug`\)/, /\x60status\x60 enum\('active','suspended'\)/,
    /FOREIGN KEY \(`tenant_id`\) REFERENCES `tenants` \(`id`\)/],
  categories: [/FOREIGN KEY \(`tenant_id`,`store_id`\) REFERENCES `stores` \(`tenant_id`,`id`\)/,
    /UNIQUE KEY `uq_categories_scope_id` \(`tenant_id`,`store_id`,`id`\)/],
  products: [/\x60id\x60 bigint unsigned NOT NULL AUTO_INCREMENT/, /\x60price\x60 decimal\(13,2\) NOT NULL/,
    /\x60created_at\x60 datetime\(3\) NOT NULL/, /KEY `ix_products_store_active` \(`tenant_id`,`store_id`,`active`\)/,
    /KEY `ix_products_category` \(`tenant_id`,`store_id`,`category_id`\)/,
    /FOREIGN KEY \(`tenant_id`,`store_id`\) REFERENCES `stores` \(`tenant_id`,`id`\)/,
    /FOREIGN KEY \(`tenant_id`,`store_id`,`category_id`\) REFERENCES `categories` \(`tenant_id`,`store_id`,`id`\)/],
  inventory: [/PRIMARY KEY \(`product_id`\)/, /\x60quantity_on_hand\x60 int unsigned NOT NULL/,
    /\x60reserved_quantity\x60 int unsigned NOT NULL/,
    /FOREIGN KEY \(`tenant_id`,`store_id`,`product_id`\) REFERENCES `products` \(`tenant_id`,`store_id`,`id`\)/],
  product_media: [/\x60id\x60 bigint unsigned NOT NULL AUTO_INCREMENT/, /\x60image_data\x60 mediumblob NOT NULL/,
    /UNIQUE KEY `uq_product_media_scope_position` \(`tenant_id`,`store_id`,`product_id`,`position`\)/,
    /FOREIGN KEY \(`tenant_id`,`store_id`,`product_id`\) REFERENCES `products` \(`tenant_id`,`store_id`,`id`\) ON DELETE CASCADE/],
};

async function preflight(conn) {
  evidence.environment = await identity(conn);
  evidence.schema = {};
  for (const table of tables) {
    const [row] = await sql(conn, `SHOW CREATE TABLE ${table}`);
    const ddl = row['Create Table'];
    evidence.schema[table] = ddl.replace(/\bAUTO_INCREMENT=\d+ /g, '');
    assert.match(ddl, /ENGINE=InnoDB\b/);
    const normalized = ddl.replaceAll('`, `', '`,`');
    for (const required of expectedSchema[table]) assert.match(normalized, required, `Unexpected ${table} schema`);
  }
  const checks = await sql(conn, `SELECT constraint_name AS name, enforced AS enforcementStatus
    FROM information_schema.table_constraints WHERE constraint_schema = DATABASE()
    AND constraint_type = 'CHECK' AND table_name IN ('products','inventory','product_media')`);
  evidence.checks = checks;
  for (const name of ['chk_products_price', 'chk_products_active', 'chk_products_sku_format', 'chk_inventory_reserved',
    'chk_product_media_position', 'chk_product_media_type', 'chk_product_media_size']) {
    assert.ok(checks.some(row => row.name === name && row.enforcementStatus === 'YES'), `Missing enforced ${name}`);
  }
  const columns = await sql(conn, `SELECT column_name AS name, collation_name AS collation
    FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'products'
    AND column_name IN ('name','description') ORDER BY column_name`);
  evidence.searchCollations = columns;
  assert.equal(columns.length, 2);
  assert.ok(columns.every(row => row.collation === 'utf8mb4_0900_ai_ci'), 'Expected local catalogue collation');
}

async function insert(conn, table, columns, params, label) {
  const result = await sql(conn, `INSERT INTO ${table} (${columns}) VALUES (${marks(params)})`, params);
  const id = table === 'inventory' ? params[0] : String(result.insertId);
  fixtures[table].push({ id, label });
  event('fixture_insert', { table, id, label, connectionId: conn.threadId, affectedRows: result.affectedRows });
  assert.match(id, /^[1-9][0-9]*$/);
  assert.equal(result.affectedRows, 1);
  return id;
}

async function transact(conn, label, work, outcome = 'COMMIT') {
  try {
    await transition(conn, 'START TRANSACTION');
    event('transaction_begin', { label, connectionId: conn.threadId });
    const value = await work();
    await transition(conn, outcome);
    event(outcome === 'COMMIT' ? 'transaction_commit' : 'transaction_rollback', { label, connectionId: conn.threadId });
    return value;
  } catch (error) {
    try {
      await transition(conn, 'ROLLBACK');
      event('transaction_rollback', { label, connectionId: conn.threadId, error: errorInfo(error) });
    } catch (rollbackError) {
      conn.destroy();
      event('rollback_error', { label, connectionId: conn.threadId, error: errorInfo(rollbackError) });
    }
    throw error;
  }
}

async function seed(conn) {
  const webp = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#3333aa' } }).webp().toBuffer();
  const replacement = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#dd4400' } }).webp().toBuffer();
  const slug = suffix => `${marker}-${suffix}`;
  const tenant = suffix => insert(conn, 'tenants', 'name, slug', [slug(suffix), slug(suffix)], suffix);
  const store = async (tenantId, suffix, status = 'active') => ({
    id: await insert(conn, 'stores', 'tenant_id, name, slug, status', [tenantId, slug(suffix), slug(suffix), status], suffix),
    tenantId, slug: slug(suffix),
  });
  const category = (scope, name, suffix) => insert(conn, 'categories', 'tenant_id,store_id,name,slug',
    [scope.tenantId, scope.id, name, suffix], suffix);
  const product = (scope, label, { categoryId = null, name = label, description = '', price = '0.00', currency = 'USD', active = 1 } = {}) =>
    insert(conn, 'products', 'tenant_id,store_id,category_id,sku,name,description,price,currency,active,created_at,image_url',
      [scope.tenantId, scope.id, categoryId, label.toUpperCase(), name, `${marker} ${description}`, price, currency,
        active, '2026-01-02 03:04:05.007', 'https://example.invalid/legacy'], label);
  const media = (scope, id, position, bytes) => insert(conn, 'product_media', 'tenant_id,store_id,product_id,position,content_type,image_data',
    [scope.tenantId, scope.id, id, position, 'image/webp', bytes], `position ${position}`);
  const stock = (scope, id, onHand, reserved) => insert(conn, 'inventory', 'product_id,tenant_id,store_id,quantity_on_hand,reserved_quantity',
    [id, scope.tenantId, scope.id, onHand, reserved], 'inventory');
  const one = await tenant('tenant-a');
  const two = await tenant('tenant-b');
  const a = await store(one, 'store-a');
  const b = await store(one, 'store-b');
  const c = await store(two, 'store-c');
  const empty = await store(two, 'empty');
  const suspended = await store(one, 'suspended', 'suspended');
  const categoryA = await category(a, 'Coffee', 'coffee');
  const categoryTie = await category(a, 'Coffee', 'coffee-2');
  const categoryHidden = await category(a, 'Hidden', 'hidden');
  const categoryB = await category(b, 'Coffee', 'coffee');
  const first = await product(a, 'first', {
    categoryId: categoryA, name: 'قهوة Café', description: 'decaf 50%_! العربية', price: '99999999999.99',
  });
  const second = await product(a, 'second', {
    categoryId: categoryTie, name: 'قهوة Café', price: '99999999999.99',
  });
  const zero = await product(a, 'zero', { name: 'Zero', currency: 'EUR' });
  const other = await product(b, 'other', { categoryId: categoryB, name: 'Other', currency: 'EUR' });
  const foreign = await product(c, 'foreign');
  const hidden = await product(a, 'hidden', { categoryId: categoryHidden, active: 0 });
  const hiddenStore = await product(suspended, 'hidden-store');
  await stock(a, first, 9, 2);
  await stock(a, second, 9, 9);
  const trailingImage = await media(a, first, 4, replacement);
  const primary = await media(a, first, 2, webp);
  const otherImage = await media(b, other, 1, webp);
  const hiddenImage = await media(a, hidden, 1, webp);
  const hiddenStoreImage = await media(suspended, hiddenStore, 1, webp);
  const foreignImage = await media(c, foreign, 1, webp);
  return { a, b, c, empty, suspended, categoryA, categoryTie, categoryB, first, second, zero, other, foreign,
    hidden, hiddenStore, primary, trailingImage, otherImage, hiddenImage, hiddenStoreImage, foreignImage, webp, replacement };
}

async function http(path, expectedStatus = 200) {
  const response = await fetch(base + path, { signal: AbortSignal.timeout(6500) });
  const headers = { type: response.headers.get('content-type'), cache: response.headers.get('cache-control'),
    nosniff: response.headers.get('x-content-type-options') };
  const bytes = headers.type === 'image/webp' ? Buffer.from(await response.arrayBuffer()) : null;
  const body = bytes ? { byteLength: bytes.length, sha256: digest(bytes) } : await response.json();
  event('http', { path, expectedStatus, status: response.status, headers, body });
  assert.equal(response.status, expectedStatus, path);
  assert.equal(headers.cache, 'no-store');
  if (bytes) assert.equal(headers.nosniff, 'nosniff');
  return bytes ?? body;
}

function filtered(path, params) {
  return `${path}?${new URLSearchParams(params)}`;
}

const ids = rows => rows.map(row => row.id);
const itemIds = async (path, params) => ids((await http(filtered(path, params))).products);
const imagePath = (product, media) => `${productPath(product)}/media/${media}`;

async function traverse(path, params, collection, expected) {
  const actual = [];
  let cursor;
  for (let page = 0; page < expected.length; page++) {
    const result = await http(filtered(path, { ...params, limit: '1', ...(cursor ? { cursor } : {}) }));
    assert.equal(result[collection].length, 1);
    actual.push(result[collection][0].id);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  assert.equal(cursor, null);
  assert.deepEqual(actual, expected);
}

const scenarios = [
  ['Catalogue eligibility and scoped relationships', ['T03'], async (f, writer) => {
    assert.deepEqual((await itemIds(productsPath, { q: marker })).sort(),
      [f.first, f.second, f.zero, f.other, f.foreign].sort());
    const expected = { products: [], nextCursor: null };
    assert.deepEqual(await http(`${storePath(f.empty)}/products`), expected);
    assert.deepEqual(await http(`${storePath(f.empty)}/product-categories`), { categories: [], nextCursor: null });
    assert.deepEqual(await http(filtered(`${storePath(f.a)}/products`, { categoryId: f.categoryB })), expected);
    assert.deepEqual(await itemIds(`${storePath(f.a)}/products`, { categoryId: f.categoryA }), [f.first]);
    for (const slug of [f.suspended.slug, `${marker}-absent`]) {
      for (const resource of ['products', 'product-categories']) {
        assert.deepEqual(await http(`/api/stores/${slug}/${resource}`, 404), { error: 'Store not found' });
      }
    }
    for (const id of [f.hidden, f.hiddenStore]) {
      assert.deepEqual(await http(productPath(id), 404), { error: 'Product not found' });
    }
    const imageMissing = { error: 'Image not found' };
    for (const pair of [[f.first, f.otherImage], [f.first, f.foreignImage], [f.hidden, f.hiddenImage],
      [f.hiddenStore, f.hiddenStoreImage]]) assert.deepEqual(await http(imagePath(...pair), 404), imageMissing);

    await change(writer, 'suspend fixture tenant', "UPDATE tenants SET status='suspended' WHERE id=?", [f.c.tenantId]);
    try {
      assert.deepEqual(await http(`${storePath(f.c)}/products`, 404), { error: 'Store not found' });
      assert.deepEqual(await http(`${storePath(f.c)}/product-categories`, 404), { error: 'Store not found' });
      assert.deepEqual(await http(productPath(f.foreign), 404), { error: 'Product not found' });
      assert.deepEqual(await http(imagePath(f.foreign, f.foreignImage), 404), imageMissing);
      assert.ok(!(await itemIds(productsPath, { q: marker })).includes(f.foreign));
    } finally {
      await change(writer, 'restore fixture tenant', "UPDATE tenants SET status='active' WHERE id=?", [f.c.tenantId]);
    }
  }],
  ['Currency, exact prices and committed availability', ['T01', 'T03', 'T04'], async f => {
    const { products } = await http(filtered(productsPath, { q: marker }));
    const actual = Object.fromEntries(products.map(({ id, price, currency, availability }) => [id, [price, currency, availability]]));
    assert.deepEqual(actual, {
      [f.first]: ['99999999999.99', 'USD', 'IN_STOCK'], [f.second]: ['99999999999.99', 'USD', 'OUT_OF_STOCK'],
      [f.zero]: ['0.00', 'EUR', 'UNKNOWN'], [f.other]: ['0.00', 'EUR', 'UNKNOWN'], [f.foreign]: ['0.00', 'USD', 'UNKNOWN'],
    });
    const path = `${storePath(f.a)}/products`;
    for (const [availability, id] of [['IN_STOCK', f.first], ['OUT_OF_STOCK', f.second], ['UNKNOWN', f.zero]]) {
      assert.deepEqual(await itemIds(path, { availability }), [id]);
    }
    assert.deepEqual(await itemIds(path, { categoryId: 'none' }), [f.zero]);
    assert.deepEqual(await itemIds(path, { currency: 'EUR', minPrice: '0', maxPrice: '0' }), [f.zero]);
    assert.deepEqual(await itemIds(path, { currency: 'USD', minPrice: '99999999999.99', maxPrice: '99999999999.99' }),
      [f.second, f.first]);
    await http(filtered(path, { minPrice: '0' }), 400);
    await http(filtered(path, { currency: 'USD', maxPrice: '100000000000' }), 400);
  }],
  ['Arabic and English collation and literal substring search', ['T01'], async f => {
    const path = `${storePath(f.a)}/products`;
    for (const q of ['CAFE', 'قهوة', 'قهوة cAfE']) assert.deepEqual(await itemIds(path, { q }), [f.second, f.first]);
    for (const q of ['DECAF', 'العربية', '50%_!', '%', '_', '!']) assert.deepEqual(await itemIds(path, { q }), [f.first]);
    assert.deepEqual(await itemIds(path, { q: "' OR 1=1 --" }), []);
  }],
  ['Product and category keyset traversal with sort ties', ['T02', 'T03'], async f => {
    const path = `${storePath(f.a)}/products`;
    await traverse(path, { sort: 'newest' }, 'products', [f.zero, f.second, f.first]);
    await traverse(path, { sort: 'name-asc', q: 'café' }, 'products', [f.first, f.second]);
    await traverse(path, { sort: 'price-asc', currency: 'USD' }, 'products', [f.first, f.second]);
    await traverse(path, { sort: 'price-desc', currency: 'USD' }, 'products', [f.second, f.first]);
    await traverse(`${storePath(f.a)}/product-categories`, {}, 'categories', [f.categoryA, f.categoryTie]);
    const { nextCursor } = await http(filtered(path, { limit: '1' }));
    await http(filtered(`${storePath(f.b)}/products`, { cursor: nextCursor }), 400);
  }],
  ['WebP gallery, primary image and live image visibility', ['T03', 'T04'], async (f, writer) => {
    const path = imagePath(f.first, f.primary);
    const { product } = await http(productPath(f.first));
    assert.deepEqual(Object.keys(product).sort(),
      ['availability', 'category', 'currency', 'description', 'id', 'images', 'name', 'price', 'primaryImage', 'store']);
    assert.deepEqual(product.store, { slug: f.a.slug, name: f.a.slug });
    assert.equal(product.description, `${marker} decaf 50%_! العربية`);
    assert.deepEqual(product.primaryImage, { id: f.primary, url: path });
    assert.deepEqual(product.images, [
      { id: f.primary, position: 2, url: path },
      { id: f.trailingImage, position: 4, url: imagePath(f.first, f.trailingImage) },
    ]);
    const [{ primaryImage }] = (await http(filtered(`${storePath(f.a)}/products`, { q: 'decaf' }))).products;
    assert.deepEqual(primaryImage, product.primaryImage);
    const bytes = await http(path);
    assert.deepEqual(bytes, f.webp);
    assert.equal((await sharp(bytes).metadata()).format, 'webp');
    const { product: legacy } = await http(productPath(f.zero));
    assert.equal(legacy.primaryImage, null);
    assert.deepEqual(legacy.images, []);
    await change(writer, 'deactivate fixture product', 'UPDATE products SET active=0 WHERE id=?', [f.first]);
    try {
      await http(path, 404);
      await http(productPath(f.first), 404);
    } finally {
      await change(writer, 'reactivate fixture product', 'UPDATE products SET active=1 WHERE id=?', [f.first]);
    }
    assert.deepEqual(await http(path), f.webp);
  }],
  ['Independent reads while inventory and media writes are open, then commit or rollback', ['T04', 'T05'],
    async (f, writer) => {
      const path = imagePath(f.first, f.primary);
      async function observed(expectedStock, expectedImage) {
        assert.equal((await http(productPath(f.first))).product.availability, expectedStock);
        assert.deepEqual(await http(path), expectedImage);
      }
      await observed('IN_STOCK', f.webp);
      await transact(writer, 'commit fixture stock change and image replacement', async () => {
        await change(writer, 'consume available stock', 'UPDATE inventory SET quantity_on_hand=2 WHERE product_id=?', [f.first]);
        await change(writer, 'replace fixture image', 'UPDATE product_media SET image_data=? WHERE id=?', [f.replacement, f.primary]);
        const [uncommitted] = await sql(writer, `SELECT i.quantity_on_hand AS onHand, i.reserved_quantity AS reserved,
          SHA2(m.image_data, 256) AS image FROM inventory i JOIN product_media m ON m.tenant_id=i.tenant_id
          AND m.store_id=i.store_id AND m.product_id=i.product_id WHERE i.product_id=? AND m.id=?`, [f.first, f.primary]);
        event('writer_view', { connectionId: writer.threadId, row: uncommitted });
        assert.deepEqual(uncommitted, { onHand: 2, reserved: 2, image: digest(f.replacement) });
        await observed('IN_STOCK', f.webp);
      });
      await observed('OUT_OF_STOCK', f.replacement);
      await transact(writer, 'rollback fixture restock and image replacement', async () => {
        await change(writer, 'restock fixture stock', 'UPDATE inventory SET quantity_on_hand=6 WHERE product_id=?', [f.first]);
        await change(writer, 'change fixture image again', 'UPDATE product_media SET image_data=? WHERE id=?', [f.webp, f.primary]);
        await observed('OUT_OF_STOCK', f.replacement);
      }, 'ROLLBACK');
      await observed('OUT_OF_STOCK', f.replacement);
    }],
  ['Real stored BIGINT beyond JavaScript safe integer', ['T02', 'T03'], null],
];

async function change(conn, label, statement, params) {
  const { affectedRows } = await sql(conn, statement, params);
  event('fixture_update', { label, connectionId: conn.threadId, affectedRows });
  assert.equal(affectedRows, 1);
}

async function readOnlyAdapter(writerId) {
  const conn = await checkout();
  try {
    assert.notEqual(conn.threadId, writerId);
    await transition(conn, 'SET SESSION TRANSACTION READ ONLY');
  } catch (error) {
    conn.destroy();
    throw error;
  }
  return {
    conn,
    db: {
      async execute(statement, params) {
        assert.match(statement, /^(SELECT|WITH)\s/i);
        const path = context.getStore();
        const label = { path, connectionId: conn.threadId };
        try {
          const rows = await sql(conn, statement, params);
          event('catalogue_sql', { ...label, rows: rows.length });
          return [rows];
        } catch (error) {
          event('catalogue_sql_error', { ...label, error: errorInfo(error) });
          throw error;
        }
      },
    },
  };
}

async function listen(writerId) {
  const { conn, db } = await readOnlyAdapter(writerId);
  try {
    const app = createApp({ db, jwtSecret: randomBytes(32).toString('hex') });
    listener = createServer((req, res) => context.run(req.url, () => app(req, res))).listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
      listener.once('listening', resolve);
      listener.once('error', reject);
    });
    base = `http://127.0.0.1:${listener.address().port}`;
    event('independent_connections', { writer: writerId, reader: conn.threadId });
    return conn;
  } catch (error) {
    conn.destroy();
    throw error;
  }
}

async function cleanup() {
  if (tables.every(table => fixtures[table].length === 0)) return { verified: null, reason: 'No fixtures created' };
  const conn = await checkout();
  const removalOrder = ['product_media', 'inventory', 'products', 'categories', 'stores', 'tenants'];
  const keys = table => {
    const values = fixtures[table].map(row => row.id);
    const column = table === 'inventory' ? 'product_id' : 'id';
    return { values, predicate: values.length ? `${column} IN (${values.map(() => 'CAST(? AS UNSIGNED)').join(', ')})` : 'FALSE' };
  };
  let deletionError;
  try {
    try {
      await transact(conn, 'delete only recorded fixture keys', async () => {
        const productKeys = keys('products');
        const mediaKeys = keys('product_media');
        const productScope = productKeys.predicate.replace(/^id /, 'product_id ');
        // Hold parent locks so an unrelated insertion cannot race the cascade check.
        await sql(conn, `SELECT id FROM products WHERE ${productKeys.predicate} FOR UPDATE`, productKeys.values);
        const unexpected = await sql(conn, `SELECT CAST(id AS CHAR) AS id FROM product_media
          WHERE ${productScope} AND NOT (${mediaKeys.predicate}) LIMIT 1 FOR UPDATE`,
        [...productKeys.values, ...mediaKeys.values]);
        assert.deepEqual(unexpected, [], 'Unexpected media attached to a fixture product; cleanup aborted');
        for (const table of removalOrder) {
          const { predicate, values } = keys(table);
          const result = await sql(conn, `DELETE FROM ${table} WHERE ${predicate}`, values);
          event('cleanup_delete', { table, affectedRows: result.affectedRows });
        }
      });
    } catch (error) {
      deletionError = errorInfo(error);
    }
  } finally {
    conn.release();
  }
  const verifier = await checkout();
  try {
    const counts = {};
    for (const table of tables) {
      const { predicate, values } = keys(table);
      const [row] = await sql(verifier, `SELECT COUNT(*) AS remaining FROM ${table} WHERE ${predicate}`, values);
      counts[table] = Number(row.remaining);
    }
    const tenantSlugs = ['tenant-a', 'tenant-b'].map(suffix => `${marker}-${suffix}`);
    const storeSlugs = ['store-a', 'store-b', 'store-c', 'empty', 'suspended'].map(suffix => `${marker}-${suffix}`);
    const [tenantMarker] = await sql(verifier, `SELECT COUNT(*) AS remaining FROM tenants WHERE slug IN (${marks(tenantSlugs)})`, tenantSlugs);
    const [storeMarker] = await sql(verifier, `SELECT COUNT(*) AS remaining FROM stores WHERE slug IN (${marks(storeSlugs)})`, storeSlugs);
    counts.tenantMarker = Number(tenantMarker.remaining);
    counts.storeMarker = Number(storeMarker.remaining);
    return { counts, connectionId: verifier.threadId, verified: !deletionError && Object.values(counts).every(count => count === 0),
      ...(deletionError ? { deletionError } : {}) };
  } finally {
    verifier.release();
  }
}

const largeIdDeferral = 'Deferred to an isolated benchmark database. This run uses only generated IDs and never forces an AUTO_INCREMENT counter to a large value.';
evidence.cases = scenarios.map(([name, topics, run]) => ({
  name, topics, status: run ? 'unexecuted' : 'skipped', ...(!run ? { reason: largeIdDeferral } : {}),
}));
let writer, reader;
try {
  assert.equal(process.argv.length, 2, 'This runner accepts no connection overrides or other arguments');
  assert.ok(!process.stdin.isTTY, 'Supply the approved local account password on stdin');
  assert.equal(await realpath(socketPath), socketPath);
  assert.ok((await stat(socketPath)).isSocket(), 'Expected the approved local Unix socket');
  const password = readFileSync(0, 'utf8');
  assert.ok(password && !/[\r\n\0]/.test(password), 'Expected a nonempty password without line terminators');
  pool = mysql.createPool({ socketPath, database, user, password, connectionLimit: 3, waitForConnections: false,
    supportBigNumbers: true, bigNumberStrings: true, multipleStatements: false, connectTimeout: 5000 });
  stage = 'preflight';
  writer = await checkout();
  await preflight(writer);
  await transition(writer, 'SET SESSION innodb_lock_wait_timeout=5, SESSION lock_wait_timeout=5');
  stage = 'fixtures';
  const f = await transact(writer, 'seed isolated fixtures', () => seed(writer));
  stage = 'listen';
  reader = await listen(writer.threadId);
  stage = 'scenarios';
  for (const [index, [name, , run]] of scenarios.entries()) {
    if (!run) continue;
    currentCase = name;
    const result = evidence.cases[index];
    const begin = performance.now();
    try {
      await run(f, writer);
      result.status = 'passed';
    } catch (error) {
      result.status = 'failed';
      result.error = errorInfo(error);
    } finally {
      result.elapsedMs = performance.now() - begin;
      currentCase = undefined;
    }
    // A failed case can leave fixture state unsuitable for the following scenarios.
    if (result.status === 'failed') break;
  }
} catch (error) {
  evidence.runnerError = { stage, ...errorInfo(error) };
} finally {
  stage = 'cleanup';
  if (listener?.listening) {
    const closing = new Promise(resolve => listener.close(resolve));
    listener.closeAllConnections();
    await closing;
  }
  reader?.destroy();
  writer?.release();
  try {
    evidence.cleanup = await cleanup();
  } catch (error) {
    evidence.cleanup = { verified: false, error: errorInfo(error) };
  }
  if (pool) {
    try {
      await pool.end();
    } catch (error) {
      evidence.shutdownError = errorInfo(error);
    }
  }
  evidence.totals = Object.fromEntries(['passed', 'failed', 'skipped', 'unexecuted'].map(status =>
    [status, evidence.cases.filter(result => result.status === status).length]));
  evidence.finishedAt = new Date().toISOString();
  await writeFile(output, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ ...evidence.totals, cleanup: evidence.cleanup.verified, evidence: output,
    runnerErrors: Number(Boolean(evidence.runnerError)) + Number(Boolean(evidence.shutdownError)) }));
  if (evidence.totals.failed || evidence.totals.unexecuted || evidence.cleanup.verified !== true
    || evidence.runnerError || evidence.shutdownError) process.exitCode = 1;
}
