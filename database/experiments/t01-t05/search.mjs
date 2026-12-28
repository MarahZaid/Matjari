// T02: the product word index (migration 019) never changes a search result.
// node search.mjs            small private server, random texts, no loaded dataset needed
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { applyFile, root, saveJson, schema, startApp } from './lab.mjs';
import { freshServer, reporter, seed } from './fixtures.mjs';
import { random } from './workload.mjs';

const { refreshSearchWords, rebuildSearchWords, verifySearchWords } = await import(join(root, 'apps/api/src/search-words.js'));
const { results, test } = reporter('T02 product word index'), server = await freshServer('search', 17), pool = server.pool(8), job = await server.connect(), db = await server.connect(); let app;
const r = random(19), pick = a => a[Math.floor(r() * a.length)];
const atoms = ['a', 'i', 'the', 'Lamp', 'LÁMP', 'lámp', 'قهوة', 'مصباح', 'مِصْبَاح', 'ى', 'ي', 'é', 'e\u0301', 'ß', 'ss', 'ñ', '12', '12.5', '3', '%', '_', '!', '\\', '"', "'", '-', '+', '(', ')', '@', '日本', '本', '😀', 'ﷺ', 'Ⓐ', 'ı', 'İ', 'Ⅳ', 'iv', '½', '\ufeff', '\u200f', '\u200b'], gaps = [' ', ' ', ' ', '  ', '\t', '\n', '\u00a0', '\u3000'];
const text = n => Array.from({ length: 1 + Math.floor(r() * n) }, () => pick(atoms) + (r() < .45 ? pick(gaps) : '')).join('');
// Acts as if index order was too slow, so that every search takes the second path. It counts which source was used.
const used = { index: 0, scan: 0 }, slow = p => ({ query: (...a) => p.query(...a), getConnection: () => p.getConnection(), execute: async (sql, params) => {
  if (sql.includes('MAX_EXECUTION_TIME(100)')) throw Object.assign(new Error('timeout'), { code: 'ER_QUERY_TIMEOUT' });
  if (/^WITH page/.test(sql.trim())) { if (sql.includes(') found JOIN products')) used.index++; else if (sql.includes('FORCE INDEX (PRIMARY)')) used.scan++; } return p.execute(sql, params); } });
try {
  const world = await seed(pool, { tenants: 3 }), stores = world.stores, texts = [];
  const add = async n => { const rows = Array.from({ length: n }, () => { const s = pick(stores), name = [...text(5)].slice(0, 200).join('') || 'x', description = r() < .2 ? null : r() < .03 ? '長'.repeat(150) + pick(atoms) + '字'.repeat(200) : text(14); texts.push(name, ...(description ? [description] : [])); return [s.tenantId, s.id, `R${texts.length}-${Math.floor(r() * 1e9)}`, name, description, 5 + Math.floor(r() * 90), r() < .9]; });
    await db.query('INSERT INTO products (tenant_id,store_id,sku,name,description,price,active) VALUES ?', [rows]); };
  await add(3000); app = await startApp(slow(pool), { publicEvents: false });
  const question = () => { if (r() < .15) return text(3).trim(); const t = [...pick(texts)], at = Math.floor(r() * t.length); let q = t.slice(at, at + 1 + Math.floor(r() * (r() < .1 ? 99 : 9))).join('').trim(); if (r() < .2) q = r() < .5 ? q.toUpperCase() : q.toLowerCase(); return [...q].slice(0, 100).join(''); };
  // The expected answer reads products directly: active products of active stores and tenants, newest first.
  const expected = async q => (await db.execute(`SELECT CAST(p.id AS CHAR) AS id FROM products p JOIN stores s ON s.id=p.store_id AND s.tenant_id=p.tenant_id AND s.status='active' JOIN tenants t ON t.id=s.tenant_id AND t.status='active'
    WHERE p.active=1 AND (p.name LIKE ? ESCAPE '!' OR p.description LIKE ? ESCAPE '!') ORDER BY p.created_at DESC,p.id DESC`, Array(2).fill(`%${q.replace(/[!%_]/g, '!$&')}%`)))[0].map(x => x.id);
  async function same(q) {
    const want = await expected(q), got = []; let cursor = null, total;
    do { const res = await app.request(`/api/products?limit=100&q=${encodeURIComponent(q)}${cursor ? `&cursor=${cursor}` : ''}`); assert.equal(res.status, 200, JSON.stringify([q, res.body])); if (!cursor) total = res.body.total; got.push(...res.body.products.map(p => p.id)); cursor = res.body.nextCursor; } while (cursor && got.length < 300);
    assert.deepEqual(got, want.slice(0, got.length), `search ${JSON.stringify(q)}`); if (!cursor) assert.equal(got.length, want.length); if (total !== undefined) assert.equal(total, want.length, `total of ${JSON.stringify(q)}`); return want.length > 0;
  }
  async function many(n) { Object.assign(used, { index: 0, scan: 0 }); let asked = 0, withMatches = 0; while (asked < n) { const q = question(); if (!q.trim() || /\p{Surrogate}/u.test(q)) continue; asked++; if (await same(q)) withMatches++; } return { searches: asked, withMatches, pagesFromWordIndex: used.index, pagesFromScan: used.scan }; }

  await test('Migration 019 missing: every search still works, by scanning', async () => { const e = await many(60); assert.equal(e.pagesFromWordIndex, 0); return e; });
  await applyFile(server, 'database/migrations/019_proposed_product_search_words.sql');
  await test('Tables created but not filled: still by scanning', async () => { const e = await many(60); assert.equal(e.pagesFromWordIndex, 0); return e; });
  await test('All products changed in the last two hours: the live check alone gives the right results', async () => { const run = await refreshSearchWords(job); const e = await many(150); assert(e.pagesFromWordIndex > 50); return { ...run, ...e }; });
  // From here on the products are old, so that only the index can propose them.
  const age = where => db.query(`UPDATE products SET updated_at='2026-01-01' ${where ?? ''}`);
  await test('Settled products: 1,200 random searches in several scripts give identical pages and totals', async () => { await age(); const run = await rebuildSearchWords(job), check = await verifySearchWords(job); assert.deepEqual(check.differences, []); assert(check.checkedProducts > 3000); const e = await many(1200); assert(e.pagesFromWordIndex > 700); assert(e.withMatches > 900); return { ...run, checkedProducts: check.checkedProducts, ...e }; });
  await test('New, renamed, hidden and deleted products are right at once, before any refresh', async () => {
    const [[p]] = await db.query("SELECT id,name FROM products WHERE active=1 ORDER BY id LIMIT 1 OFFSET 40"); const search = async q => (await app.request(`/api/products?limit=100&q=${encodeURIComponent(q)}`)).body.products.map(x => x.id);
    await db.execute('UPDATE products SET name=? WHERE id=?', ['Zirconium teapot', p.id]); assert.deepEqual(await search('conium tea'), [String(p.id)]);
    await db.execute('UPDATE products SET active=0 WHERE id=?', [p.id]); assert.deepEqual(await search('conium tea'), []); await db.execute('UPDATE products SET active=1 WHERE id=?', [p.id]);
    await refreshSearchWords(job); await age(`WHERE id=${p.id}`); assert.deepEqual(await search('conium tea'), [String(p.id)]); // now found through the index
    await db.execute('UPDATE products SET name=? WHERE id=?', ['Plain cup', p.id]); assert.deepEqual(await search('conium tea'), []);
    await add(200); await db.query('DELETE FROM products WHERE sku LIKE "R%" AND id%17=0'); return many(200);
  });
  await test('A suspended store or tenant disappears from results, although the index still proposes its products', async () => { const s = stores[0], t = world.tenants[2]; await db.execute("UPDATE stores SET status='suspended' WHERE id=?", [s.id]); await db.execute("UPDATE tenants SET status='suspended' WHERE id=?", [t.id]); try { const e = await many(200); const page = await app.request(`/api/products?limit=100&q=${encodeURIComponent('Product')}`); const own = new Set(page.body.products.map(p => p.store.slug)); assert(!own.has('store-1-1') && ![...own].some(x => x.startsWith('store-3'))); return { ...e, storesSeen: [...own] }; } finally { await db.query("UPDATE stores SET status='active'"); await db.query("UPDATE tenants SET status='active'"); } });
  await test('One store\'s search returns only that store\'s products', async () => { let n = 0; for (const s of stores) { const [[x]] = await db.execute('SELECT slug FROM stores WHERE id=?', [s.id]); for (let i = 0; i < 10; i++) { const q = question(); if (!q || /\p{Surrogate}/u.test(q)) continue; const res = await app.request(`/api/stores/${x.slug}/products?limit=100&q=${encodeURIComponent(q)}`); assert.equal(res.status, 200); assert(res.body.products.every(p => p.store.slug === x.slug)); n += res.body.products.length; } } assert(n > 50); return { products: n }; });
  await test('Build interrupted halfway: searches scan, and the next run continues', async () => {
    await age(); let calls = 0; const cut = new Proxy(job, { get: (c, k) => k === 'query' ? async (s, p) => { if (/INSERT IGNORE INTO search_word_products/.test(s) && ++calls === 4) throw new Error('stopped'); return c.query(s, p); } : typeof c[k] === 'function' ? c[k].bind(c) : c[k] });
    await assert.rejects(rebuildSearchWords(cut), /stopped/); const half = await many(60); assert.equal(half.pagesFromWordIndex, 0); const [[st]] = await db.query('SELECT running_after_id AS a FROM search_word_state'); assert(Number(st.a) > 0); const run = await refreshSearchWords(job); assert.deepEqual((await verifySearchWords(job)).differences, []); return { continuedAfterProduct: Number(st.a), ...run, ...await many(150) };
  });
  await test('Text written with an old timestamp (a bulk load) is noticed by verify and repaired by rebuild', async () => { await db.query("INSERT INTO products (tenant_id,store_id,sku,name,price,updated_at) VALUES (?,?,'OLD','Quixotic kettle',5,'2026-01-02')", [stores[1].tenantId, stores[1].id]); const check = await verifySearchWords(job); assert.equal(check.differences.length, 1); await rebuildSearchWords(job); assert.deepEqual((await verifySearchWords(job)).differences, []); assert.equal((await app.request('/api/products?q=xotic%20ket')).body.products.length, 1); return { noticed: check.differences.length }; });
  await test('Searches during two rebuilds and product edits stay correct', async () => {
    let stop = false, n = 0; const want = await expected('Lamp'), readers = Array.from({ length: 5 }, async () => { while (!stop) { const got = (await app.request('/api/products?limit=100&q=Lamp')).body.products.map(p => p.id); assert.deepEqual(got, want.slice(0, 100)); n++; } });
    try { for (let i = 0; i < 2; i++) { await rebuildSearchWords(job); await db.query("UPDATE products SET price=price+1 WHERE id%50=0"); } } finally { stop = true; } await Promise.all(readers); assert(n > 20); return { searches: n };
  });
  await test('Without the right to read the word index the API scans', async () => { await db.query('CREATE USER lab_app@localhost'); for (const t of ['users', 'products', 'stores', 'tenants', 'categories', 'inventory', 'product_media']) await db.query(`GRANT SELECT ON ${schema}.${t} TO lab_app@localhost`); const limited = server.pool(2, { user: 'lab_app' }), other = await startApp(slow(limited), { publicEvents: false }); try { const a = await other.request('/api/products?q=Lamp&limit=50'); assert.equal(a.status, 200); assert.deepEqual(a.body, (await app.request('/api/products?q=Lamp&limit=50')).body); } finally { await other.close(); await limited.end(); } });
  saveJson('t02-search.json', { mysql: server.version, passed: results.filter(x => x.passed).length, failed: results.filter(x => !x.passed).length, results });
} finally { await app?.close(); await job.end(); await db.end(); await pool.end(); await server.stop(); rmSync(server.base, { recursive: true, force: true }); }
process.exitCode = results.every(x => x.passed) ? 0 : 1;
