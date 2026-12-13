import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import sharp from 'sharp';
import { createApp } from '../src/app.js';
import { productWebp } from '../src/image-processing.js';

const secret = 'test-product-media-secret'.repeat(2);
const actor = '7';
const tenant = '9007199254740993';
const store = '9007199254740995';
const product = '9007199254740997';
const id = '18446744073709551615';
const key = [tenant, store, product];
const path = `/api/tenants/${tenant}/stores/${store}/products/${product}/media`;
const token = jwt.sign({}, secret, { subject: actor, expiresIn: '1h' });
const png = await sharp({ create: { width: 40, height: 20, channels: 3, background: 'blue' } }).png().toBuffer();
const webp = await productWebp(png, 'image/png');
const mime = 'image/webp';
const image = (imageId = id, position = 1) => ({ id: imageId, position, contentType: mime, byteLength: webp.length });
const dbImage = row => ({ ...row, byteLength: String(row.byteLength) });
const gallery = images => ({ images, primaryImageId: images[0]?.id ?? null });
const step = (sql, params, result = []) => ({ sql, params, result });
const error = (code, sqlMessage) => Object.assign(new Error(code), { code, sqlMessage });
const auth = (status = 'active') => step(/^SELECT id, full_name .* FROM users WHERE id = \?$/, [actor], [{ id: actor, status }]);
const member = (rows = [{ role: 'seller', status: 'active' }]) =>
  step(/FROM tenant_memberships m JOIN tenants t .* WHERE m.tenant_id = \? AND m.user_id = \?$/, [tenant, actor], rows);
const preamble = () => [
  step(/^SELECT status FROM users WHERE id = \? FOR UPDATE$/, [actor], [{ status: 'active' }]),
  step(/^SELECT status FROM tenants WHERE id = \? FOR UPDATE$/, [tenant], [{ status: 'active' }]),
];
const locks = (products = [{ id: product }]) => [
  ...preamble(),
  step(/^SELECT role FROM tenant_memberships WHERE tenant_id = \? AND user_id = \? FOR UPDATE$/, [tenant, actor], [{ role: 'seller' }]),
  step(/^SELECT currency FROM stores WHERE tenant_id = \? AND id = \? FOR UPDATE$/, [tenant, store], [{ currency: 'USD', status: 'suspended' }]),
  step(/^SELECT CAST\(p.id AS CHAR\).*FROM products p WHERE tenant_id = \? AND store_id = \? AND id = \? FOR UPDATE$/, key, products),
];
const meta = /^SELECT CAST\(m.id AS CHAR\) AS id, m.position, m.content_type AS contentType, OCTET_LENGTH\(m.image_data\) AS byteLength FROM product_media m WHERE tenant_id = \? AND store_id = \? AND product_id = \? ORDER BY m.position FOR UPDATE$/;
const rows = images => step(meta, key, images.map(dbImage));
const list = result => step(
  /^SELECT CAST\(p.id AS CHAR\) AS scopedProductId, CAST\(m.id AS CHAR\) AS id, m.position, m.content_type AS contentType, OCTET_LENGTH\(m.image_data\) AS byteLength FROM tenant_memberships tm JOIN tenants t ON t.id = tm.tenant_id AND t.status = 'active' JOIN users u ON u.id = tm.user_id AND u.status = 'active' LEFT JOIN products p ON p.tenant_id = tm.tenant_id AND p.store_id = \? AND p.id = \? LEFT JOIN product_media m ON m.tenant_id = p.tenant_id AND m.store_id = p.store_id AND m.product_id = p.id WHERE tm.tenant_id = \? AND tm.user_id = \? ORDER BY m.position$/,
  [store, product, tenant, actor], result,
);
const binary = result => step(
  /^SELECT CAST\(p.id AS CHAR\) AS scopedProductId, m.content_type AS contentType, m.image_data AS imageData FROM tenant_memberships tm .*LEFT JOIN products p ON p.tenant_id = tm.tenant_id AND p.store_id = \? AND p.id = \? LEFT JOIN product_media m ON m.tenant_id = p.tenant_id AND m.store_id = p.store_id AND m.product_id = p.id AND m.id = \? WHERE tm.tenant_id = \? AND tm.user_id = \? ORDER BY m.position$/,
  [store, product, id, tenant, actor], result,
);
const insert = (position = 1, result) => step(
  /^INSERT INTO product_media \(tenant_id, store_id, product_id, position, content_type, image_data\) VALUES \(\?, \?, \?, \?, \?, \?\)$/,
  [...key, position, mime, webp], result,
);
const newId = step(/^SELECT CAST\(LAST_INSERT_ID\(\) AS CHAR\) AS id$/, [], [{ id }]);
const audit = (action, details = { mediaId: id }, result) => step(
  /^INSERT INTO audit_logs \(actor_user_id, tenant_id, entity_type, entity_id, action, details\) VALUES \(\?, \?, \?, \?, \?, \?\)$/,
  [actor, tenant, 'product', product, `product_media_${action}`, JSON.stringify({ storeId: store, ...details })], result,
);
const upload = { method: 'POST', body: png, contentType: 'image/png' };
const reorder = imageIds => ({ method: 'PATCH', url: `${path}/order`, body: { imageIds } });
const remove = { method: 'DELETE', url: `${path}/${id}` };
const replace = { ...upload, method: 'PUT', url: remove.url };
const readImage = { url: remove.url };

async function run(request, { reads = [auth(), member()], transactions = [] } = {}) {
  const problems = [];
  const events = [];
  let attempt = 0;
  async function execute(queue, sql, params = []) {
    const expected = queue.shift();
    try {
      assert.ok(expected, `Unexpected SQL: ${sql}`);
      assert.match(sql.replace(/\s+/g, ' ').trim(), expected.sql);
      assert.deepEqual(params, expected.params);
    } catch (e) {
      problems.push(e);
      throw e;
    }
    if (expected.result instanceof Error) throw expected.result;
    return [expected.result];
  }
  const db = {
    execute: (...args) => execute(reads, ...args),
    async getConnection() {
      const index = attempt++;
      const tx = transactions[index];
      if (!tx) throw new Error('Unexpected transaction');
      return {
        beginTransaction: async () => { events.push([index, 'begin']); },
        execute: (...args) => execute(tx.steps, ...args),
        commit: async () => {
          events.push([index, 'commit']);
          if (tx.commitError) throw tx.commitError;
        },
        rollback: async () => { events.push([index, 'rollback']); },
        release: () => { events.push([index, 'release']); },
      };
    },
  };
  const server = createApp({ db, jwtSecret: secret }).listen(0, '127.0.0.1');
  try {
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const { method = 'GET', url = path, jwt: authToken = token, body, contentType,
      status = 200, expected } = request;
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method,
      headers: {
        ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
        ...(body !== undefined && { 'content-type': contentType ?? 'application/json' }),
      },
      body: Buffer.isBuffer(body) ? body : body === undefined ? undefined : JSON.stringify(body),
    });
    assert.deepEqual(problems, []);
    assert.equal(response.status, status);
    if (typeof expected === 'function') await expected(response);
    else if (status === 204) assert.equal(await response.text(), '');
    else if (expected !== undefined) assert.deepEqual(await response.json(), expected);
    else assert.equal(typeof (await response.json()).error, 'string');
    assert.deepEqual(reads, []);
    assert.equal(attempt, transactions.length);
    transactions.forEach(({ steps }) => assert.deepEqual(steps, []));
    assert.deepEqual(events, transactions.flatMap((tx, index) => [
      [index, 'begin'],
      ...(tx.commitError ? [[index, 'commit'], [index, 'rollback']] : [[index, tx.end ?? 'commit']]),
      [index, 'release'],
    ]));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('listing maps SQL byte lengths to numbers and preserves ordered BIGINT IDs', () => {
  const images = [image(id, 2), image('10', 5)];
  return run({ expected: gallery(images) }, {
    reads: [auth(), member([{ role: 'owner', status: 'active' }]),
      list(images.map(row => ({ ...dbImage(row), scopedProductId: product })))],
  });
});

test('empty gallery has no primary image', () => run({ expected: gallery([]) }, {
  reads: [auth(), member(), list([{ scopedProductId: product, id: null }])],
}));

test('binary read preserves bytes and sets private WebP and nosniff headers', () => run({
  ...readImage, expected: async response => {
    assert.equal(response.headers.get('content-type'), mime);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), webp);
  },
}, { reads: [auth(), member(), binary([{ scopedProductId: product, contentType: mime, imageData: webp }])] }));

for (const [label, request, reads] of [
  ['missing token', { jwt: null, status: 401 }, []],
  ['invalid token', { jwt: 'bad', status: 401 }, []],
  ['disabled user', { status: 401 }, [auth('disabled')]],
  ['suspended tenant', { status: 403 }, [auth(), member([{ role: 'seller', status: 'suspended' }])]],
  ['missing tenant membership', { status: 403 }, [auth(), member([])]],
  ['revocation during read', { status: 403 }, [auth(), member(), list([])]],
  ['wrong scope or missing product', { status: 404 }, [auth(), member(), list([{ scopedProductId: null, id: null }])]],
  ['image outside product', { ...readImage, status: 404 }, [auth(), member(), binary([{ scopedProductId: product, imageData: null }])]],
  ['overflow media ID', { url: `${path}/18446744073709551616`, status: 400 }, [auth(), member()]],
  ['overflow product ID', { url: path.replace(product, '18446744073709551616'), status: 400 }, [auth()]],
]) {
  test(`media rejects ${label}`, () => run(request, { reads }));
}

test('upload binds genuine WebP to the scoped product and appends after existing images', () => run({
  ...upload, status: 201, expected: { image: image(id, 2), primaryImageId: '20' },
}, { transactions: [{ steps: [...locks(), rows([image('20')]), insert(2), newId, audit('uploaded')] }] }));

test('first upload returns a numeric byte length and its exact BIGINT ID as primary', () => run({
  ...upload, status: 201, expected: { image: image(), primaryImageId: id },
}, { transactions: [{ steps: [...locks(), rows([]), insert(), newId, audit('uploaded')] }] }));

test('replacement preserves image ID and position, returns numeric byte length, and never audits bytes', () => run({
  ...replace, expected: { image: image(id, 5), primaryImageId: '20' },
}, { transactions: [{ steps: [...locks(), rows([image('20'), image(id, 5)]), step(
  /^UPDATE product_media SET content_type = \?, image_data = \? WHERE tenant_id = \? AND store_id = \? AND product_id = \? AND id = \?$/,
  [mime, webp, ...key, id],
), audit('replaced')] }] }));

const full = [image(id), ...['2', '3', '4', '5'].map((value, index) => image(value, index + 2))];
const positionConflict = error('ER_DUP_ENTRY', "Duplicate entry for key 'product_media.uq_product_media_scope_position'");
const foreignKey = error('ER_NO_REFERENCED_ROW_2', 'CONSTRAINT `fk_product_media_product` FOREIGN KEY');
for (const [label, steps, status] of [
  ['already at five', [...locks(), rows(full)], 409],
  ['late slot conflict', [...locks(), rows(full.slice(0, 4)), insert(5, positionConflict)], 409],
  ['product deleted before product lock', locks([]), 404],
  ['late product FK failure', [...locks(), rows([]), insert(1, foreignKey)], 404],
  ['membership revoked before write', [...preamble(), step(/^SELECT role FROM tenant_memberships .* FOR UPDATE$/, [tenant, actor], [])], 403],
  ['audit failure', [...locks(), rows([]), insert(), newId, audit('uploaded', { mediaId: id }, error('ER_QUERY_INTERRUPTED'))], 500],
]) {
  test(`upload rolls back when ${label}`, () => run({ ...upload, status }, {
    transactions: [{ steps, end: 'rollback' }],
  }));
}

const changePosition = (position, imageId) => step(
  /^UPDATE product_media SET position = \? WHERE tenant_id = \? AND store_id = \? AND product_id = \? AND id = \?$/,
  [position, ...key, imageId],
);
const deleteOne = step(/^DELETE FROM product_media WHERE tenant_id = \? AND store_id = \? AND product_id = \? AND id = \?$/, [...key, id]);

test('append compacts a legacy gallery ending at position five before allocating the next slot', () => run({
  ...upload, status: 201, expected: { image: image(id, 3), primaryImageId: '2' },
}, { transactions: [{ steps: [...locks(), rows([image('2', 2), image('3', 5)]),
  changePosition(1, '2'), changePosition(2, '3'), insert(3), newId, audit('uploaded')] }] }));

test('deletion compacts the remainder in ascending order and audits atomically', () => run({ ...remove, status: 204 }, {
  transactions: [{ steps: [...locks(), rows(full.slice(0, 3)), deleteOne,
    changePosition(1, '2'), changePosition(2, '3'), audit('deleted')] }],
}));

test('missing or foreign image cannot be replaced', () => run({ ...replace, status: 404 }, {
  transactions: [{ steps: [...locks(), rows([image('2')])], end: 'rollback' }],
}));

test('missing or foreign image cannot be deleted', () => run({ ...remove, status: 404 }, {
  transactions: [{ steps: [...locks(), rows([image('2')])], end: 'rollback' }],
}));

test('failed deletion audit rolls back the removal and compaction', () => run({ ...remove, status: 500 }, {
  transactions: [{ steps: [...locks(), rows(full.slice(0, 2)), deleteOne, changePosition(1, '2'),
    audit('deleted', { mediaId: id }, error('ER_QUERY_INTERRUPTED'))], end: 'rollback' }],
}));

const permuted = [...full].reverse().map((row, index) => ({ ...row, position: index + 1 }));
const imageIds = permuted.map(row => row.id);
const staged = full.map((row, index) => ({
  id: row.id, imageData: Buffer.from([index, 10]), createdAt: '2026-12-08 10:00:00.123', updatedAt: '2026-12-08 10:00:01.456',
}));
const rewrite = () => [
  step(/^SELECT CAST\(id AS CHAR\) AS id, image_data AS imageData, CAST\(created_at AS CHAR\) AS createdAt, CAST\(updated_at AS CHAR\) AS updatedAt FROM product_media WHERE tenant_id = \? AND store_id = \? AND product_id = \? FOR UPDATE$/, key, staged),
  step(/^DELETE FROM product_media WHERE tenant_id = \? AND store_id = \? AND product_id = \?$/, key),
  ...permuted.map(row => {
    const original = staged.find(entry => entry.id === row.id);
    return step(/^INSERT INTO product_media \(id, tenant_id, store_id, product_id, position, content_type, image_data, created_at, updated_at\) VALUES \(\?, \?, \?, \?, \?, \?, \?, \?, \?\)$/,
      [row.id, ...key, row.position, mime, original.imageData, original.createdAt, original.updatedAt]);
  }),
];

test('full reorder preserves identities and timestamps and returns numeric byte lengths', () =>
  run({ ...reorder(imageIds), expected: gallery(permuted) }, {
    transactions: [{ steps: [...locks(), rows(full), ...rewrite(), audit('reordered', { imageIds })] }],
  }));

test('reorder audit failure rolls back all staged writes', () => run({ ...reorder(imageIds), status: 500 }, {
  transactions: [{ steps: [...locks(), rows(full), ...rewrite(), audit('reordered', { imageIds }, error('ER_QUERY_INTERRUPTED'))],
    end: 'rollback' }],
}));

test('failed reinsert rolls back staged deletion and prevents any audit', () => {
  const steps = rewrite().slice(0, 4);
  steps.at(-1).result = error('ER_QUERY_INTERRUPTED');
  return run({ ...reorder(imageIds), status: 500 }, {
    transactions: [{ steps: [...locks(), rows(full), ...steps], end: 'rollback' }],
  });
});

test('no-op reorder reads only metadata and skips writes and audit', () =>
  run({ ...reorder(full.map(row => row.id)), expected: gallery(full) }, {
    transactions: [{ steps: [...locks(), rows(full)] }],
  }));

for (const [label, ids, transactions] of [
  ['duplicate', [id, id], []],
  ['numeric IDs', [1], []],
  ['too many IDs', ['1', '2', '3', '4', '5', '6'], []],
  ['missing image', [], [{ steps: [...locks(), rows([image()])], end: 'rollback' }]],
  ['foreign/unknown image ID', ['2'], [{ steps: [...locks(), rows([image()])], end: 'rollback' }]],
]) {
  test(`reorder rejects ${label}`, () => run({ ...reorder(ids), status: 400 }, { transactions }));
}

test('deadlock retries the whole upload through fresh authorization and commits once', () => {
  const uploaded = () => [...locks(), rows([]), insert(), newId, audit('uploaded')];
  return run({ ...upload, status: 201, expected: { image: image(), primaryImageId: id } }, {
    transactions: [{ steps: uploaded(), commitError: error('ER_LOCK_DEADLOCK') }, { steps: uploaded() }],
  });
});

test('upload deadlock retry is bounded at three attempts', () => run({ ...upload, status: 500 }, {
  transactions: Array.from({ length: 3 }, () => ({
    steps: [...locks(), rows([]), insert(1, error('ER_LOCK_DEADLOCK'))], end: 'rollback',
  })),
}));

test('JPEG EXIF rotation is applied without cover cropping', async () => {
  const jpeg = await sharp(png).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const output = await productWebp(jpeg, 'image/jpeg');
  const { info } = await sharp(output).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [20, 40]);
  assert.equal((await sharp(output).metadata()).format, 'webp');
});

test('WebP input is decoded and genuine WebP output retains original aspect and small size', async () => {
  const output = await productWebp(webp, mime);
  const { width, height, format } = await sharp(output).metadata();
  assert.deepEqual([width, height, format], [40, 20, 'webp']);
  await sharp(output).raw().toBuffer();
});

test('high-entropy image is resized/compressed below 256 KiB without cropping', async () => {
  const width = 1600, height = 800;
  const raw = randomBytes(width * height * 3);
  const bytes = await sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
  const initial = await sharp(bytes).webp({ quality: 80 }).toBuffer();
  assert.ok(initial.length > 262144);
  const output = await productWebp(bytes, 'image/png');
  assert.ok(output.length <= 262144);
  const info = (await sharp(output).raw().toBuffer({ resolveWithObject: true })).info;
  assert.equal(info.width, info.height * 2);
});

test('pixel limit rejects a small compressed image with over twenty million pixels', async () => {
  const bytes = await sharp({ create: { width: 5000, height: 4200, channels: 3, background: 'white' } })
    .png().toBuffer();
  await assert.rejects(productWebp(bytes, 'image/png'), /pixel limit/i);
});

test('animated WebP is rejected before the write transaction', async () => {
  const bytes = await sharp(randomBytes(16 * 32 * 3), { raw: { width: 16, height: 32, pageHeight: 16, channels: 3 } })
    .webp({ delay: [60, 60] }).toBuffer();
  assert.equal((await sharp(bytes).metadata()).pages, 2);
  await run({ ...upload, body: bytes, contentType: mime, status: 400 });
});

for (const [label, body, contentType, status] of [
  ['unsupported MIME', png, 'image/gif', 415],
  ['mismatched declared MIME', png, 'image/jpeg', 400],
  ['malformed PNG', Buffer.from('bad image'), 'image/png', 400],
  ['truncated pixels', png.subarray(0, 45), 'image/png', 400],
  ['empty image', Buffer.alloc(0), 'image/png', 400],
  ['over 5 MiB', Buffer.alloc(5 * 1024 * 1024 + 1), 'image/png', 413],
]) {
  test(`upload rejects ${label} before opening a transaction`, () =>
    run({ ...upload, body, contentType, status }));
}

test('replacement audit failure rolls back the byte update', () => run({ ...replace, status: 500 }, {
  transactions: [{ steps: [...locks(), rows([image()]), step(
    /^UPDATE product_media SET content_type = \?, image_data = \? WHERE tenant_id = \? AND store_id = \? AND product_id = \? AND id = \?$/,
    [mime, webp, ...key, id],
  ), audit('replaced', { mediaId: id }, error('ER_QUERY_INTERRUPTED'))], end: 'rollback' }],
}));

test('failed media deletion commit prevents a successful HTTP response', () => run({ ...remove, status: 500 }, {
  transactions: [{ steps: [...locks(), rows([image()]), deleteOne, audit('deleted')],
    commitError: error('COMMIT_FAILED') }],
}));

test('PNG animation control chunk is rejected even if the decoder returns a single image', async () => {
  // A valid acTL chunk announcing two frames. Insert it directly after IHDR.
  const animationControl = Buffer.from('000000086163544c0000000200000000f38d9370', 'hex');
  const bytes = Buffer.concat([png.subarray(0, 33), animationControl, png.subarray(33)]);
  assert.equal(await productWebp(bytes, 'image/png'), null);
});

test('product WebP preserves transparent pixels', async () => {
  const transparent = await sharp({ create: { width: 8, height: 4, channels: 4, background: 'transparent' } })
    .png().toBuffer();
  const encoded = await productWebp(transparent, 'image/png');
  const { data, info } = await sharp(encoded).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels, data[3]], [8, 4, 4, 0]);
});
