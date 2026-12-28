// End-to-end checks of search, isolation, synchronisation, failure and recovery through the real API, on the private lab.
//   node database/experiments/search-bonus/verify.mjs [evidence.json]
// Every write goes to the lab. Elasticsearch is reached through a local relay, so an outage does not stop the real service.
import { createServer, connect } from 'node:net';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createApp } from '../../../apps/api/src/app.js';
import { createProductSearch } from '../../../apps/api/src/search/service.js';
import { createIndexSync, rebuildFromMysql, readOnly, activeIndex } from '../../../apps/api/src/search/sync.js';
import { indexNames } from '../../../apps/api/src/search/projection.js';
import { jwt, listen, openElastic, openLab } from './lab.mjs';

const sharp = createRequire(new URL('../../../apps/api/package.json', import.meta.url))('sharp');
const checks = [], timings = {}, started = new Date().toISOString();
const check = (group, name, ok, detail) => { checks.push({ group, name, ok: Boolean(ok), ...(detail !== undefined && { detail }) }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${group}: ${name}${ok || detail === undefined ? '' : ' ' + JSON.stringify(detail)}`); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(name, test, limit = 15000) { const start = performance.now(); while (performance.now() - start < limit) { if (await test()) { timings[name] = Math.round(performance.now() - start); return true; } await sleep(50); } return false; }

// The relay can refuse connections (stopped server) or accept them and stay silent (hanging server).
let mode = 'up'; const sockets = new Set();
const relay = createServer(socket => { sockets.add(socket); socket.on('error', () => {}).on('close', () => sockets.delete(socket)); if (mode === 'silent') return;
  const upstream = connect(19200, '127.0.0.1'); upstream.on('error', () => socket.destroy()).on('close', () => socket.destroy()); socket.on('close', () => upstream.destroy()); socket.pipe(upstream).pipe(socket); });
const relayUp = (port = 0) => new Promise(resolve => relay.listen(port, '127.0.0.1', () => resolve(relay.address().port)));
const relayPort = await relayUp();
async function outage(kind) { mode = kind; for (const socket of sockets) socket.destroy(); if (kind === 'down') await new Promise(resolve => relay.close(resolve)); }
async function restore() { const wasDown = mode === 'down'; mode = 'up'; for (const socket of sockets) socket.destroy(); if (wasDown) await relayUp(relayPort); }

const names = indexNames('-lab'), db = await openLab(), secret = randomUUID() + randomUUID();
const direct = openElastic(), via = key => openElastic(key, `https://localhost:${relayPort}`);
const old = await activeIndex(direct, names); if (old) await direct.indices.delete({ index: old });
const sync = createIndexSync({ db, client: via('sync-key'), names, pollMs: 500, reconcileMs: 5000, maxAgeMs: 4000 });
const productSearch = createProductSearch({ client: via('read-key'), secret, names, sync, probeMs: 500 });
const options = { db, jwtSecret: secret, publicEventsEnabled: false, searchOutbox: true, logError: error => console.error('API', error.code ?? error.message) };
const elastic = await listen(createApp({ ...options, productSearch })), plain = await listen(createApp(options));
productSearch.start();

async function call(server, method, path, { token, body, raw, type, headers } = {}) {
  const response = await fetch(`${server.base}/api${path}`, { method, headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body && { 'content-type': 'application/json' }), ...(type && { 'content-type': type }), ...headers }, body: raw ?? (body && JSON.stringify(body)) });
  const text = Buffer.from(await response.arrayBuffer());
  let json = null; try { json = JSON.parse(text); } catch { /* an image */ }
  return { status: response.status, json, bytes: text, type: response.headers.get('content-type') };
}
const get = (server, path) => call(server, 'GET', path);
const search = async (query, server = elastic) => (await get(server, `/products?${new URLSearchParams(query)}`)).json;
async function all(server, path, query) {
  const products = []; let cursor, matching, total, pages = 0;
  do {
    const { json, status } = await get(server, `${path}?${new URLSearchParams({ limit: '100', ...query, ...(cursor && { cursor }) })}`);
    if (status !== 200) throw new Error(`${path} ${status}`);
    if (!pages++) ({ matching, total } = json);
    products.push(...json.products); cursor = json.nextCursor;
  } while (cursor);
  return { products, matching, total, pages };
}

try {
  check('setup', 'the index is built from MySQL and search becomes ready', await until('firstBuildMs', () => productSearch.blocked() === null));

  // 1. The same question to both engines, all pages. Products, prices, stock and pictures must be equal, in the same order.
  const ids = list => list.map(product => product.id);
  const [[{ cur }]] = await db.query("SELECT currency AS cur FROM products WHERE active = 1 GROUP BY currency ORDER BY COUNT(*) DESC LIMIT 1");
  const [[place]] = await db.query("SELECT s.slug, CAST(s.id AS CHAR) AS id, CAST(MIN(p.category_id) AS CHAR) AS category, p.currency FROM products p JOIN stores s ON s.id = p.store_id JOIN tenants t ON t.id = s.tenant_id WHERE s.status = 'active' AND t.status = 'active' AND p.active = 1 AND p.name LIKE '%lamp%' GROUP BY s.id, p.currency ORDER BY COUNT(*) DESC LIMIT 1");
  const [[group]] = await db.query("SELECT CAST(s.store_category_id AS CHAR) AS id FROM stores s JOIN products p ON p.store_id = s.id WHERE p.name LIKE '%lamp%' AND s.store_category_id IS NOT NULL GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 1");
  const same = { 'a common word': { q: 'lamp' }, 'two words': { q: 'desk lamp' }, 'part of a word': { q: 'eram' }, 'punctuation': { q: 'lamp / Model 1' }, 'upper case': { q: 'DESK' }, 'a word of the description': { q: 'beauty catalogue' },
    'price ascending': { q: 'lamp', sort: 'price-asc', currency: cur }, 'price descending': { q: 'lamp', sort: 'price-desc', currency: cur }, 'name': { q: 'bowl', sort: 'name-asc' },
    'price range': { q: 'lamp', currency: cur, minPrice: '50', maxPrice: '99.99' }, 'in stock': { q: 'lamp', availability: 'IN_STOCK' }, 'out of stock': { q: 'lamp', availability: 'OUT_OF_STOCK' },
    'store category': { q: 'lamp', storeCategoryId: group?.id ?? '1' }, 'nothing': { q: 'zzqxv' } };
  await Promise.all(Object.entries(same).map(async ([name, query]) => {
    const [a, b] = await Promise.all([all(elastic, '/products', query), all(plain, '/products', query)]);
    check('same results', `${name} (${b.products.length} products)`, a.matching === 'ranked' && b.matching === 'exact' && JSON.stringify(a.products) === JSON.stringify(b.products) && (a.total === undefined || a.total === b.products.length),
      { elastic: a.products.length, mysql: b.products.length, totals: [a.total, b.total], firstDifference: a.products.findIndex((p, i) => p.id !== b.products[i]?.id) });
  }));
  const inStore = { q: 'lamp', categoryId: place.category, currency: place.currency };
  const [sa, sb] = await Promise.all([elastic, plain].map(server => all(server, `/stores/${place.slug}/products`, inStore)));
  check('same results', `one store and category (${sb.products.length} products)`, sb.products.length && JSON.stringify(sa.products) === JSON.stringify(sb.products));
  const ranked = await all(elastic, '/products', { q: 'lamp', sort: 'relevance' });
  check('pagination', `relevance gives every product once over ${ranked.pages} pages`, new Set(ids(ranked.products)).size === ranked.products.length && ranked.products.length === ranked.total);
  const [typo, literal] = await Promise.all([search({ q: 'cermic bowl', sort: 'relevance' }), search({ q: 'cermic bowl' }, plain)]);
  check('typing errors', '"cermic bowl" finds ceramic bowls with Elasticsearch only', typo.matching === 'similar' && typo.products.length && typo.products.every(p => /ceramic bowl/i.test(p.name)) && !literal.products.length);

  // 2. Who may see and change what.
  const user = async (name, role = 'customer') => String((await db.query("INSERT INTO users (full_name, email, password_hash, platform_role, status) VALUES (?, ?, 'x', ?, 'active')", [name, `${randomUUID()}@example.test`, role]))[0].insertId);
  const tokenFor = id => jwt.sign({}, secret, { subject: id, expiresIn: '10m', algorithm: 'HS256', jwtid: randomUUID() });
  const [merchant, stranger, admin, shopper] = await Promise.all([user('Lab merchant'), user('Lab other merchant'), user('Lab admin', 'platform_admin'), user('Lab customer')]);
  const [stores] = await db.query("SELECT CAST(MIN(s.id) AS CHAR) AS id, CAST(s.tenant_id AS CHAR) AS tenant, MIN(s.slug) AS slug FROM stores s JOIN tenants t ON t.id = s.tenant_id WHERE s.status = 'active' AND t.status = 'active' GROUP BY s.tenant_id ORDER BY s.tenant_id LIMIT 2");
  const [mine, theirs] = stores;
  [[mine.slug]] = (await db.query({ sql: 'SELECT slug FROM stores WHERE id = ?', rowsAsArray: true }, [mine.id])); [[theirs.slug]] = (await db.query({ sql: 'SELECT slug FROM stores WHERE id = ?', rowsAsArray: true }, [theirs.id]));
  await db.query("INSERT INTO tenant_memberships (tenant_id, user_id, role) VALUES (?, ?, 'owner'), (?, ?, 'owner')", [mine.tenant, merchant, theirs.tenant, stranger]);
  const base = `/tenants/${mine.tenant}/stores/${mine.id}/products`, token = tokenFor(merchant);
  const word = 'Quillby' + randomUUID().replace(/[^a-f]/g, '').slice(0, 6), found = async (q = word, server = elastic) => ids((await search({ q }, server)).products);
  const create = async (name, extra = {}) => (await call(elastic, 'POST', base, { token, body: { name, sku: 'LAB-' + randomUUID().slice(0, 8), price: '12.50', active: true, initialQuantity: 3, ...extra } })).json.product.id;

  const id = await create(`${word} lantern`);
  check('synchronisation', 'a new product becomes searchable', await until('createdMs', async () => (await found()).includes(id)), timings);
  check('isolation', 'it appears in its own store only', (await get(elastic, `/stores/${mine.slug}/products?q=${word}`)).json.products.length === 1 && (await get(elastic, `/stores/${theirs.slug}/products?q=${word}`)).json.products.length === 0);
  check('isolation', 'another merchant cannot change it', (await call(elastic, 'PATCH', `${base}/${id}`, { token: tokenFor(stranger), body: { name: 'Taken' } })).status === 403);
  const cursor = (await get(elastic, `/stores/${place.slug}/products?q=lamp&limit=1`)).json.nextCursor;
  check('isolation', 'a page cursor of one store is refused by another', cursor && (await get(elastic, `/stores/${mine.slug}/products?q=lamp&limit=1&cursor=${encodeURIComponent(cursor)}`)).status === 400);
  check('isolation', 'search settings of the engine are for administrators only', (await call(elastic, 'GET', '/admin/monitoring/search', { token })).status === 403 && (await call(elastic, 'GET', '/admin/monitoring/search', { token: tokenFor(admin) })).json.active === 'elasticsearch');
  const hidden = await create(`${word} draft`, { active: false });
  await sleep(1500);
  check('visibility', 'a draft product does not appear', !(await found()).includes(hidden));

  // 3. A photo uploaded by the merchant, then a new name, price and state.
  const png = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#4a7c59' } }).png().toBuffer();
  const photo = await call(elastic, 'POST', `${base}/${id}/media`, { token, raw: png, type: 'image/png' });
  const [withPhoto] = (await search({ q: word })).products, image = await fetch(elastic.base + withPhoto.primaryImage?.url);
  check('photos', 'an uploaded photo is in the search result at once and opens', photo.status === 201 && image.status === 200 && image.headers.get('content-type') === 'image/webp');
  const [[existing]] = await db.query('SELECT CAST(p.id AS CHAR) AS id, p.name FROM product_media m JOIN products p ON p.id = m.product_id JOIN stores s ON s.id = p.store_id JOIN tenants t ON t.id = s.tenant_id WHERE p.active = 1 AND s.status = \'active\' AND t.status = \'active\' AND p.id <> ? LIMIT 1', [id]);
  if (existing) {
    const pick = async server => (await all(server, '/products', { q: existing.name })).products.find(p => p.id === existing.id)?.primaryImage;
    const [x, y] = await Promise.all([pick(elastic), pick(plain)]);
    check('photos', 'photos uploaded on the real site are the same with both engines', x && JSON.stringify(x) === JSON.stringify(y));
  }
  await call(elastic, 'PATCH', `${base}/${id}`, { token, body: { name: `${word} renamed`, price: '77.70' } });
  check('synchronisation', 'the old name disappears and the new one is found', await until('renamedMs', async () => { const r = await search({ q: `${word} renamed` }); return r.matching === 'ranked' && r.products[0]?.price === '77.70' && !(await found(`${word} lantern`)).length; }));
  await call(elastic, 'PATCH', `${base}/${id}`, { token, body: { active: false } });
  check('visibility', 'a deactivated product is gone in the very next search', !(await found()).includes(id));
  await call(elastic, 'PATCH', `${base}/${id}`, { token, body: { active: true } });
  check('synchronisation', 'it returns after activation', await until('activatedMs', async () => (await found()).includes(id)));
  const adminToken = tokenFor(admin), status = value => call(elastic, 'PATCH', `/admin/stores/${mine.id}/status`, { token: adminToken, body: { status: value } });
  await status('suspended');
  check('visibility', 'products of a suspended store are gone in the very next search', !(await found()).length && (await get(elastic, `/stores/${mine.slug}/products?q=${word}`)).status === 404);
  await status('active');
  check('visibility', 'and return when the store opens again', await until('reopenedMs', async () => (await found()).includes(id)));
  await db.query('UPDATE products SET name = ? WHERE id = ?', [`${word} handwritten`, id]);
  check('synchronisation', 'a change made directly in MySQL, without an outbox row, is repaired by the comparison', await until('directChangeMs', async () => (await found(`${word} handwritten`)).includes(id)));

  // 4. Buying what was found. MySQL decides price and stock.
  const customer = tokenFor(shopper);
  const address = (await call(elastic, 'POST', '/customer/addresses', { token: customer, body: { label: 'Home', recipientName: 'Lab', line1: '1 Test Street', city: 'Nablus', country: 'Palestine' } })).json.address.id;
  await call(elastic, 'POST', '/cart/items', { token: customer, body: { productId: id, quantity: 3 } });
  const order = await call(elastic, 'POST', '/checkout', { token: customer, body: { addressId: address, paymentMethod: 'cash_on_delivery' }, headers: { 'idempotency-key': randomUUID() } });
  const [[paid]] = await db.query('SELECT CAST(unit_price AS CHAR) AS price FROM order_items WHERE product_id = ?', [id]);
  const [after] = (await search({ q: `${word} handwritten` })).products;
  check('purchase', 'a product found by search is bought at the MySQL price, and its stock is right in the next search', order.status === 201 && paid?.price === '77.70' && after.availability === 'OUT_OF_STOCK', { status: order.status, paid, availability: after?.availability });
  const [[before]] = await db.query('SELECT CAST(MAX(id) AS CHAR) AS last FROM product_search_outbox');
  check('outbox', 'no outbox row was claimed, acknowledged or removed', Number((await db.query("SELECT COUNT(*) AS n FROM product_search_outbox WHERE state <> 'pending' OR attempt_count > 0 OR lease_token IS NOT NULL"))[0][0].n) === 0 && Number(before.last) > 0);

  // 5. Failure and recovery.
  const next = (await search({ q: 'lamp', limit: '5' })).nextCursor;
  await outage('silent');
  const slow = performance.now(), duringHang = await search({ q: 'desk lamp' }); timings.firstSearchOfHangMs = Math.round(performance.now() - slow);
  check('failure', 'a server that hangs delays one search by at most about two seconds', duringHang.matching === 'exact' && duringHang.products.length && timings.firstSearchOfHangMs < 2500, timings.firstSearchOfHangMs);
  const fast = performance.now(), duringHang2 = await search({ q: 'desk lamp' }); timings.nextSearchOfHangMs = Math.round(performance.now() - fast);
  check('failure', 'the searches after it do not wait', duringHang2.matching === 'exact' && timings.nextSearchOfHangMs < 1000, timings.nextSearchOfHangMs);
  await restore(); await until('hangRecoveredMs', () => productSearch.blocked() === null);
  await outage('down');
  const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => get(elastic, `/products?q=${['lamp', 'bowl', 'towel', 'zzqxv'][i % 4]}`)));
  check('failure', '20 searches at once during an outage all succeed with MySQL', answers.every(a => a.status === 200 && a.json.matching === 'exact'));
  check('failure', 'a later page asks the shopper to start again instead of mixing two orders', (await get(elastic, `/products?q=lamp&limit=5&cursor=${encodeURIComponent(next)}`)).status === 410);
  check('failure', 'health stays good, because MySQL still answers', (await get(elastic, '/health')).status === 200);
  const offline = await create(`${word} offline`);
  check('failure', 'a product created during the outage is found with MySQL at once', (await found(`${word} offline`)).includes(offline));
  await restore();
  check('recovery', 'Elasticsearch answers again and knows the product created during the outage', await until('recoveredMs', async () => { const r = await search({ q: `${word} offline` }); return r.matching === 'ranked' && ids(r.products).includes(offline); }));
  const doc = JSON.stringify((await direct.get({ index: names.read, id: `${mine.tenant}:${mine.id}:${offline}` }))._source).slice(0, 60);
  check('recovery', 'each product exists once in the index', (await direct.count({ index: names.read, query: { term: { deleted: false } } })).count === Number((await db.query('SELECT COUNT(*) AS n FROM products WHERE active = 1'))[0][0].n), doc);

  // 6. Rebuild while searches run.
  let failed = 0, running = true; const traffic = (async () => { while (running) { const r = await search({ q: 'desk lamp' }); if (!r?.products?.length || r.matching !== 'ranked') failed++; } })();
  const built = await readOnly(db, conn => rebuildFromMysql(conn, direct, names)); running = false; await traffic;
  check('rebuild', 'a rebuild moves to a new index without one failed search', built.previous !== built.index && failed === 0 && (await activeIndex(direct, names)) === built.index, { failed });
  await direct.indices.delete({ index: built.previous });
  const removable = await create(`${word} removable`, { initialQuantity: 0 });
  await until('x', async () => (await found(`${word} removable`)).includes(removable)); delete timings.x;
  const removed = await call(elastic, 'DELETE', `${base}/${removable}`, { token });
  check('synchronisation', 'a deleted product is gone at once and marked as deleted in the index', removed.status === 204 && !(await found(`${word} removable`)).length && await until('deletedMs', async () => (await direct.get({ index: names.read, id: `${mine.tenant}:${mine.id}:${removable}` }))._source.deleted === true));
} finally {
  await restore().catch(() => {});
  await productSearch.stop(); await Promise.all([elastic.close(), plain.close()]);
  // The lab is reused by the benchmark, so the test products are hidden again.
  await db.query("UPDATE products SET active = 0 WHERE name LIKE 'Quillby%'");
  const index = await activeIndex(direct, names).catch(() => null); if (index) await direct.indices.delete({ index });
  relay.close(); for (const socket of sockets) socket.destroy();
  await db.end(); await direct.close();
}
const failures = checks.filter(entry => !entry.ok).length;
console.log(`${checks.length - failures} of ${checks.length} checks passed`, JSON.stringify(timings));
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify({ started, finished: new Date().toISOString(), database: 'private lab, MySQL 8.0.46, copy of the catalogue', elasticsearch: '9.6.0', passed: checks.length - failures, failed: failures, timingsMs: timings, checks }, null, 2) + '\n');
process.exit(failures ? 1 : 0);
