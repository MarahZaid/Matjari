import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

const id = '18446744073709551615';
const previous = '18446744073709551614';
const mediaId = '9007199254740993';
const list = '/api/products';
const scoped = '/api/stores/demo/products';
const categories = '/api/stores/demo/product-categories';
const detail = `${list}/${id}`;
const binary = `${detail}/media/${mediaId}`;
const lastPrice = '99999999999.99';
const date = '2026-12-10 11:09:08.007';
const row = {
  id, name: 'قهوة Café', price: lastPrice, currency: 'USD', storeSlug: 'demo', storeName: 'Demo',
  categoryId: previous, categorySlug: 'coffee', categoryName: 'Coffee', availability: 'IN_STOCK',
  primaryImageKey: mediaId, sortValue: date, sku: 'PRIVATE', tenantId: '1', reservedQuantity: 3,
  image_url: 'https://legacy.invalid', description: 'Details',
};
const expectedCard = {
  id, name: row.name, price: lastPrice, currency: 'USD', store: { slug: 'demo', name: 'Demo' },
  category: { id: previous, slug: 'coffee', name: 'Coffee' }, availability: 'IN_STOCK',
  primaryImage: { id: mediaId, url: binary },
};

async function withApi(work) {
  const calls = [];
  const counts = [];
  const events = [];
  let total = 0;
  let result = [];
  let acquired = 0;
  const db = {
    async execute(sql, params) {
      if (sql.startsWith('INSERT INTO events')) { events.push(params); return [{affectedRows:1}]; }
      if (/ COUNT\(\*\) AS total /.test(sql)) {
        counts.push([sql.replace(/\s+/g, ' '), params]);
        if (total instanceof Error) throw total;
        return [[{ total }]];
      }
      calls.push([sql.replace(/\s+/g, ' '), params]);
      const reply = typeof result === 'function' ? result(sql) : result;
      if (reply instanceof Error) throw reply;
      return [reply];
    },
    getConnection() { acquired++; throw new Error('Catalogue reads must never open an explicit transaction'); },
  };
  const server = createApp({ db, jwtSecret: 'mock-catalogue-tests'.repeat(2) }).listen(0, '127.0.0.1');
  try {
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    await work({
      calls, counts, events, count(value) { total = value; },
      async request(path, rows, status = 200) {
        result = rows;
        const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`);
        assert.equal(response.status, status, path);
        assert.equal(response.headers.get('cache-control'), status===200 && path.includes('/media/') ? 'public, max-age=300' : 'no-store');
        if (response.headers.get('content-type')?.startsWith('application/json')) return response.json();
        return { headers: response.headers, bytes: Buffer.from(await response.arrayBuffer()) };
      },
    });
    assert.equal(acquired, 0);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

function eligible(sql) {
  assert.match(sql, /t.id = s.tenant_id AND t.status = 'active'/);
  assert.match(sql, /s.status = 'active'/);
  assert.match(sql, /p.active = 1/);
}

function scopedJoins(sql) {
  assert.match(sql, /p.tenant_id = s.tenant_id AND p.store_id = s.id/);
  assert.match(sql, /c.tenant_id = p.tenant_id AND c.store_id = p.store_id AND c.id = p.category_id/);
  assert.match(sql, /i.tenant_id = p.tenant_id AND i.store_id = p.store_id AND i.product_id = p.id/);
  assert.match(sql, /i.quantity_on_hand - i.reserved_quantity > 0/);
  assert.match(sql, /i.product_id IS NULL THEN 'UNKNOWN'/);
}

test('public global list projects only cards and bounds SQL before resolving primary metadata', () => withApi(async ({ calls, request }) => {
  assert.deepEqual(await request(list, [row]), { products: [expectedCard], nextCursor: null, total: 1 });
  assert.equal(calls.length, 1);
  const [[sql, params]] = calls;
  eligible(sql);
  scopedJoins(sql);
  assert.match(sql, /LIMIT \? \).*m.tenant_id = page.tenant_id AND m.store_id = page.store_id AND m.product_id = page.id ORDER BY m.position LIMIT 1/);
  assert.match(sql, /CAST\(page.id AS CHAR\) AS id.*CAST\(page.price AS CHAR\)/);
  assert.doesNotMatch(sql, /image_data|image_url|OFFSET|FOR UPDATE|COUNT\(/i);
  assert.deepEqual(params, [21]);
}));

test('store list distinguishes eligible empty pages, cross-store filters, and generic hidden/missing stores', () => withApi(async ({ calls, request }) => {
  assert.deepEqual(await request(scoped, [row]), { products: [expectedCard], nextCursor: null, total: 1 });
  assert.deepEqual(await request(`${scoped}?categoryId=${previous}`, [{ id: null }]), { products: [], nextCursor: null, total: 0 });
  for (const slug of ['suspended-store', 'suspended-tenant', 'absent']) {
    assert.deepEqual(await request(`/api/stores/${slug}/products`, [], 404), { error: 'Store not found' });
  }
  const [sql, params] = calls[1];
  eligible(sql);
  scopedJoins(sql);
  assert.match(sql, /c.id = CAST\(\? AS UNSIGNED\)/);
  assert.match(sql, /eligible_store LEFT JOIN page ON TRUE/);
  assert.deepEqual(params, ['demo', previous, 21]);
  assert.equal(calls.length, 5);
}));

test('category discovery binds store scope, uses visible product EXISTS and paginates by name and numeric ID', () => withApi(async ({ calls, request }) => {
  const category = { id: previous, name: 'Coffee', slug: 'coffee', sortValue: 'Coffee', tenantId: 'private' };
  const page = await request(`${categories}?limit=1`, [category, { ...category, id }]);
  assert.deepEqual(page.categories, [{ id: previous, name: 'Coffee', slug: 'coffee' }]);
  assert.ok(page.nextCursor);
  assert.deepEqual(await request(`${categories}?cursor=${page.nextCursor}`, [{ ...category, id }]),
    { categories: [{ id, name: 'Coffee', slug: 'coffee' }], nextCursor: null });
  assert.deepEqual(await request(categories, [{ id: null }]), { categories: [], nextCursor: null });
  assert.deepEqual(await request(categories, [], 404), { error: 'Store not found' });
  const [sql, params] = calls[1];
  eligible(sql);
  assert.match(sql, /c.tenant_id = s.tenant_id AND c.store_id = s.id/);
  assert.match(sql, /EXISTS \(SELECT 1 FROM products p WHERE p.tenant_id = s.tenant_id AND p.store_id = s.id AND p.category_id = c.id AND p.active = 1\)/);
  assert.match(sql, /c.name > \? OR \(c.name = \? AND c.id > CAST\(\? AS UNSIGNED\)\)/);
  assert.match(sql, /ORDER BY c.name ASC, c.id ASC LIMIT \?/);
  assert.doesNotMatch(sql, /inventory|image_data|OFFSET/i);
  assert.deepEqual(params, ['demo', 'Coffee', 'Coffee', previous, 21]);
  assert.equal(calls.length, 4);
}));

test('detail gets one ordered metadata result, uses exact IDs, and maps empty galleries', () => withApi(async ({ calls, request }) => {
  const first = { ...row, publicId: id, mediaKey: mediaId, position: 2 };
  const second = { ...first, mediaKey: previous, position: 4 };
  assert.deepEqual(await request(detail, [first, second]), { product: {
    ...expectedCard, description: 'Details', images: [
      { id: mediaId, position: 2, url: binary }, { id: previous, position: 4, url: `${detail}/media/${previous}` },
    ],
  } });
  assert.deepEqual(await request(detail, [{ ...first, mediaKey: null, description: null, categoryId: null, availability: 'UNKNOWN' }]),
    { product: { ...expectedCard, category: null, availability: 'UNKNOWN', primaryImage: null, description: null, images: [] } });
  assert.deepEqual(await request(detail, [], 404), { error: 'Product not found' });
  const [[sql, params]] = calls;
  eligible(sql);
  scopedJoins(sql);
  assert.match(sql, /m.tenant_id = p.tenant_id AND m.store_id = p.store_id AND m.product_id = p.id/);
  assert.match(sql, /p.id = CAST\(\? AS UNSIGNED\) AND p.active = 1 ORDER BY m.position/);
  assert.doesNotMatch(sql, /image_data|image_url|FOR UPDATE/i);
  assert.deepEqual(params, [id]);
  assert.equal(calls.length, 3);
}));

test('binary image returns WebP headers and bytes with full relationship and visibility checks', () => withApi(async ({ calls, request }) => {
  const bytes = Buffer.from('mock image bytes');
  const response = await request(binary, [{ imageData: bytes }]);
  assert.equal(response.headers.get('content-type'), 'image/webp');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(response.bytes, bytes);
  for (const path of [binary, `${list}/1/media/${mediaId}`, `${detail}/media/5`]) {
    assert.deepEqual(await request(path, [], 404), { error: 'Image not found' });
  }
  const [[sql, params]] = calls;
  eligible(sql);
  assert.match(sql, /m.tenant_id = p.tenant_id AND m.store_id = p.store_id AND m.product_id = p.id/);
  assert.match(sql, /p.id = CAST\(\? AS UNSIGNED\) AND m.id = CAST\(\? AS UNSIGNED\)/);
  assert.match(sql, /^SELECT m.image_data AS imageData/);
  assert.deepEqual(params, [id, mediaId]);
  assert.equal(calls.length, 4);
}));

test('search escapes literal wildcards and binds mixed Unicode and SQL-looking inputs', () => withApi(async ({ calls, request }) => {
  const q = "  قهوة Café 50%_! ' OR 1=1 --  ";
  await request(`${list}?${new URLSearchParams({ q, categoryId: 'none', currency: 'USD',
    minPrice: '000.1', maxPrice: lastPrice, availability: 'OUT_OF_STOCK', limit: '100' })}`,
  [{ ...row, availability: 'OUT_OF_STOCK' }]);
  const [[sql, params]] = calls;
  assert.match(sql, /p.name LIKE \? ESCAPE '!' OR p.description LIKE \? ESCAPE '!'/);
  assert.match(sql, /p.category_id IS NULL.*p.currency = \?.*p.price >= CAST\(\? AS DECIMAL\(13,2\)\).*p.price <= CAST\(\? AS DECIMAL\(13,2\)\)/);
  assert.doesNotMatch(sql, /Café|OR 1=1|sku/i);
  const pattern = "%قهوة Café 50!%!_!! ' OR 1=1 --%";
  assert.deepEqual(params, [pattern, pattern, 'OUT_OF_STOCK', 'USD', '0.10', lastPrice, 101]);
  for (const availability of ['IN_STOCK', 'OUT_OF_STOCK', 'UNKNOWN']) {
    const { products } = await request(`${list}?availability=${availability}`, [{ ...row, availability }]);
    assert.equal(products[0].availability, availability);
    assert.deepEqual(calls.at(-1)[1], [availability, 21]);
  }
  assert.deepEqual(await request(`${list}?q=%20%20`, []), { products: [], nextCursor: null, total: 0 });
  assert.deepEqual(calls.at(-1)[1], [21]);
  await request(`${list}?q=${encodeURIComponent('🍵'.repeat(100))}`, []);
  assert.deepEqual(calls.at(-1)[1], [`%${'🍵'.repeat(100)}%`, `%${'🍵'.repeat(100)}%`, 21]);
}));

for (const [sort, column, dir, value, expression] of [
  ['newest', 'created_at', 'DESC', date, 'CAST(? AS DATETIME(3))'],
  ['name-asc', 'name', 'ASC', row.name, '?'],
  ['price-asc', 'price', 'ASC', lastPrice, 'CAST(? AS DECIMAL(13,2))'],
  ['price-desc', 'price', 'DESC', lastPrice, 'CAST(? AS DECIMAL(13,2))'],
]) {
  test(`${sort} round-trips exact keyset tuples and uses numeric ID tie-breakers`, () => withApi(async ({ calls, request }) => {
    const query = `sort=${sort}${column === 'price' ? '&currency=USD' : ''}`;
    const first = dir === 'ASC' ? previous : id;
    const second = dir === 'ASC' ? id : previous;
    const page = await request(`${list}?limit=1&${query}`, [{ ...row, id: first, sortValue: value }, { ...row, id: second }]);
    assert.equal(page.products.length, 1);
    assert.equal(page.products[0].id, first);
    const token = page.nextCursor;
    const [version, , cursorValue, cursorId] = JSON.parse(Buffer.from(token, 'base64url'));
    assert.deepEqual([version, cursorValue, cursorId], [1, value, first]);
    const final = await request(`${list}?${query}&cursor=${token}`, [{ ...row, id: second }]);
    assert.equal(final.products[0].id, second);
    assert.equal(final.nextCursor, null);
    const [sql, params] = calls[1];
    const op = dir === 'ASC' ? '>' : '<';
    assert.ok(sql.includes(`(p.${column} ${op} ${expression} OR (p.${column} = ${expression} AND p.id ${op} CAST(? AS UNSIGNED)))`));
    assert.ok(sql.includes(`ORDER BY p.${column} ${dir}, p.id ${dir} LIMIT ?`));
    assert.deepEqual(params, [...(column === 'price' ? ['USD'] : []), value, value, first, 21]);
  }));
}

test('invalid input and cursor scope mismatches stop before SQL', () => withApi(async ({ calls, request }) => {
  const { nextCursor: token } = await request(`${scoped}?limit=1&q=coffee&currency=USD&minPrice=1`, [row, row]);
  await request(`${scoped}?q=%20coffee&currency=USD&minPrice=01.00&cursor=${token}`, [{ id: null }]);
  const [, fingerprint] = JSON.parse(Buffer.from(token, 'base64url'));
  const altered = parts => Buffer.from(JSON.stringify(parts)).toString('base64url');
  for (const path of [
    ...['0', '-1', '1e3', '1%0A', '18446744073709551616'].flatMap(value => [
      `${list}/${value}`, `${detail}/media/${value}`, `${list}?categoryId=${value}`,
    ]),
    ...['q=x&q=y', 'q%5B%5D=x', 'foo=x', `q=${encodeURIComponent('🍵'.repeat(101))}`,
      'currency=usd', 'currency=USDD', 'currency=USD%0A', 'currency=USD&minPrice=1.000',
      'currency=USD&minPrice=100000000000', 'currency=USD&maxPrice=-1', 'currency=USD&minPrice=2&maxPrice=1.99',
      'minPrice=1', 'sort=price-desc', 'sort=toString', 'availability=available', 'limit=0',
      'limit=101', 'limit=2.5', 'limit=1%0A', 'cursor=!', 'cursor=', `cursor=${'x'.repeat(4097)}`]
      .map(query => `${list}?${query}`),
    `${categories}?q=coffee`, `${categories}?cursor=${token}`, `${list}?q=coffee&currency=USD&minPrice=1&cursor=${token}`,
    `${scoped}?q=tea&currency=USD&minPrice=1&cursor=${token}`,
    `${scoped}?q=coffee&currency=USD&minPrice=1&sort=name-asc&cursor=${token}`,
    ...[[2, fingerprint, date, id], [1, fingerprint, '2026-02-30 11:09:08.007', id],
      [1, fingerprint, date, '18446744073709551616'], [1, fingerprint, date, 1]]
      .map(parts => `${scoped}?q=coffee&currency=USD&minPrice=1&cursor=${altered(parts)}`),
  ]) await request(path, [], 400);
  assert.equal(calls.length, 2);
}));

test('unexpected database failures return a generic error', () => withApi(async ({ request }) => {
  assert.deepEqual(await request(list, new Error('internal fake query diagnostic'), 500), { error: 'Internal server error' });
}));

test('store category combines with catalogue filters and binds cursor scope; searches record no text', () => withApi(async ({calls,events,request}) => {
  const page=await request(list+'?storeCategoryId=3&q=private%20search&limit=1',[row,{...row,id:previous}]);
  assert.match(calls[0][0],/s.store_category_id = CAST\(\? AS UNSIGNED\)/);
  assert.deepEqual(calls[0][1].slice(-2),['3',2]);
  assert.deepEqual(events,[[null,null,'search',null]]);
  await request(list+'?storeCategoryId=4&q=private%20search&cursor='+page.nextCursor,[],400);
  await request(scoped+'?storeCategoryId=3',[],400);
  await request(list+'?storeCategoryId=18446744073709551616',[],400);
  await request(list+'?storeCategoryId=3&q=private%20search&cursor='+page.nextCursor,[]);
  assert.equal(events.length,1);
}));

test('C-14 total is exact, bounded, asked once, and left out when it is unknown', () => withApi(async ({ calls, counts, count, request }) => {
  const rows = [row, { ...row, id: previous }];
  count('37');
  const page = await request(`${scoped}?limit=1&q=50%25&categoryId=${previous}&availability=IN_STOCK`, rows);
  assert.equal(page.total, 37);
  const [[sql, params]] = counts;
  assert.match(sql, /^SELECT \/\*\+ MAX_EXECUTION_TIME\(300\) \*\/ COUNT\(\*\) AS total FROM \( SELECT 1 .* LIMIT 1001\) matches$/);
  eligible(sql);
  assert.match(sql, /c.tenant_id = p.tenant_id AND c.store_id = p.store_id AND c.id = p.category_id/);
  assert.match(sql, /i.tenant_id = p.tenant_id AND i.store_id = p.store_id AND i.product_id = p.id/);
  assert.deepEqual(params, ['demo', '%50!%%', '%50!%%', previous, 'IN_STOCK']);
  // The pages after the first keep the total they already have.
  const next = await request(`${scoped}?limit=1&q=50%25&categoryId=${previous}&availability=IN_STOCK&cursor=${page.nextCursor}`, rows);
  assert.equal('total' in next, false);
  assert.equal(counts.length, 1);
  assert.equal(calls.length, 2);
  count('1001');
  assert.equal('total' in await request(`${list}?limit=1`, rows), false);
  assert.doesNotMatch(counts[1][0], /JOIN (inventory|categories)/);
  count(Object.assign(new Error('late'), { code: 'ER_QUERY_TIMEOUT' }));
  assert.equal('total' in await request(`${list}?limit=1`, rows), false);
  count(new Error('other failure'));
  assert.deepEqual(await request(`${list}?limit=1`, rows, 500), { error: 'Internal server error' });
}));

test('C-12 image addresses change with the image, and the version is not needed to read it', () => withApi(async ({ calls, request }) => {
  const version = '20261227231500123';
  const { products } = await request(list, [{ ...row, primaryImageKey: `${mediaId}:${version}` }]);
  assert.deepEqual(products[0].primaryImage, { id: mediaId, url: `${binary}?v=${version}` });
  assert.match(calls[0][0], /m.updated_at.*AS primaryImageKey/);
  const { product } = await request(detail, [{ ...row, publicId: id, mediaKey: `${mediaId}:${version}`, position: 1 }]);
  assert.equal(product.primaryImage.url, `${binary}?v=${version}`);
  assert.equal(product.images[0].url, `${binary}?v=${version}`);
  for (const url of [binary, products[0].primaryImage.url]) {
    const response = await request(url, [{ imageData: Buffer.from('image') }]);
    assert.equal(response.headers.get('cache-control'), 'public, max-age=300');
  }
  assert.deepEqual(calls.at(-1)[1], [id, mediaId]);
}));

test('marketplace search tries index order briefly, then scans once with the same filters', () => withApi(async ({ calls, request }) => {
  const timeout = Object.assign(new Error('query interrupted'), { code: 'ER_QUERY_TIMEOUT', errno: 3024 });
  const missing = code => sql => /MAX_EXECUTION_TIME/.test(sql) ? timeout : /search_word_state/.test(sql) ? (code ? Object.assign(new Error(code), { code }) : []) : [row];
  // The word index is not deployed, not readable, or not filled yet.
  for (const code of ['ER_NO_SUCH_TABLE', 'ER_TABLEACCESS_DENIED_ERROR', null]) {
    calls.length = 0;
    const page = await request(`${list}?q=rare`, missing(code));
    assert.equal(page.products[0].id, id);
    assert.equal(calls.length, 3);
    assert.match(calls[0][0], /JOIN_PREFIX\(p\).*MAX_EXECUTION_TIME\(100\)/);
    assert.match(calls[2][0], /FROM products p FORCE INDEX \(PRIMARY\)/);
    assert.deepEqual(calls[2][1], [...calls[0][1].slice(0, -1), 1001]);
    eligible(calls[0][0]); eligible(calls[2][0]);
  }
  await request(`${list}?q=rare`, missing('ER_UNKNOWN'), 500);
  // Browsing and store pages are not time limited, and other errors are not repeated.
  calls.length = 0;
  await request(list, [row]); await request(`${scoped}?q=rare`, [row]);
  calls.forEach(([sql]) => assert.doesNotMatch(sql, /MAX_EXECUTION_TIME/));
  await request(`${list}?q=rare`, new Error('failure'), 500);
  assert.equal(calls.length, 3);
}));

test('a slow search checks only the products the word index proposes, with every original condition', () => withApi(async ({ calls, counts, count, request }) => {
  const timeout = Object.assign(new Error('query interrupted'), { code: 'ER_QUERY_TIMEOUT', errno: 3024 }), since = '2026-12-28 10:00:00.000000';
  const reply = counted => sql => /MAX_EXECUTION_TIME/.test(sql) ? timeout : /search_word_state/.test(sql) ? [{ since, products: 1000 }] : /AS n0/.test(sql) ? [counted] : [row, { ...row, id: previous }];
  count(new Error('the total comes with the page'));
  const page = await request(`${list}?q=blue%20100%25&currency=USD&limit=1`, reply({ n0: '300', w0: '4', ids0: '1,2,3,4', n1: '5', w1: '2', ids1: '8,9', recent: 3 }));
  assert.equal(page.products.length, 1); assert.equal(page.total, 2); assert.equal(counts.length, 0);
  const words = ['%blue%', '%100!%%'];
  assert.deepEqual(calls[2][1], [...words, ...words, ...words, since, ...words]);
  const [sql, params] = calls[3];
  assert.match(sql, /JOIN_PREFIX\(found, p\)/);
  assert.match(sql, /UNION SELECT id FROM products FORCE INDEX \(ix_products_updated\) WHERE updated_at >= \?\) found JOIN products p ON p.id = found.id JOIN stores s/);
  assert.match(sql, /p.name LIKE \? ESCAPE '!' OR p.description LIKE \?/);
  eligible(sql);
  // The rarest word proposes; the whole text still decides.
  assert.match(sql, /JSON_TABLE\(\?, '\$\[\*\]' COLUMNS \(id INT UNSIGNED PATH '\$'\)\) w JOIN search_word_products/);
  assert.deepEqual(params, ['[8,9]', since, '%blue 100!%%', '%blue 100!%%', 'USD', 1001]);
  // No stored word matches: only recently changed products are checked.
  calls.length = 0;
  await request(`${list}?q=blue`, reply({ n0: '0', w0: '0', ids0: null, recent: 3 }));
  assert.match(calls[3][0], /FROM \(SELECT id FROM products FORCE INDEX \(ix_products_updated\) WHERE updated_at >= \?\) found/);
  // Counts of 0 during a rebuild do not mean that the word is missing. Very many words are matched by their text.
  for (const [counted, source, param] of [[{ n0: '0', w0: '1', ids0: '7', recent: 0 }, /JSON_TABLE/, '[7]'], [{ n0: '9', w0: '2001', ids0: '1,2', recent: 0 }, /FROM search_words w JOIN/, '%blue%']]) {
    calls.length = 0; await request(`${list}?q=blue`, reply(counted));
    assert.match(calls[3][0], source); assert.equal(calls[3][1][0], param);
  }
  // More matches than are counted: no total.
  const many = sql => /search_word_state/.test(sql) ? [] : /MAX_EXECUTION_TIME/.test(sql) ? timeout : Array(1001).fill(row);
  assert.equal('total' in await request(`${list}?q=blue`, many), false);
  // Only common words, or a recent bulk load: reading the table once is cheaper.
  for (const counted of [{ n0: '301', recent: 0 }, { n0: '1', recent: 20001 }]) {
    calls.length = 0;
    await request(`${list}?q=blue`, reply(counted));
    assert.match(calls[3][0], /FORCE INDEX \(PRIMARY\)/);
  }
}));

test('lock timeouts and exhausted deadlock retries return a retryable 503 without database details', () => withApi(async ({ request }) => {
  for (const errno of [1205, 1213]) {
    assert.deepEqual(await request(list, Object.assign(new Error('internal lock detail'), { errno }), 503), { error: 'The service is busy. Please try again.' });
  }
}));

const byId = ids => `/api/product-previews?ids=${ids}`;
const categoryRow = { id: '7', tenantId: '3', name: 'Demo', slug: 'demo', description: 'Text', currency: 'USD', status: 'active', createdAt: date, categoryId: '4', category: 'Books', categorySlug: 'books' };

test('previews record no event, while visits to the same product and store still do', () => withApi(async ({ calls, events, request }) => {
  for (const [path, rows, body] of [
    [byId(id), [row], { products: [expectedCard] }],
    ['/api/product-previews?storeCategoryId=4', [row], { products: [expectedCard] }],
    ['/api/stores/demo/product-previews', [row], { products: [expectedCard] }],
    ['/api/stores/demo/preview', [categoryRow], { store: { id: '7', name: 'Demo', slug: 'demo', description: 'Text', categoryId: '4', category: 'Books' } }],
  ]) {
    calls.length = 0;
    assert.deepEqual(await request(path, rows), body, path);
    assert.equal(calls.length, 1, `${path} is one query`);
    assert.deepEqual(events, [], path);
  }
  await request(detail, [{ ...row, publicId: id, eventTenantId: '3', eventStoreId: '7', mediaKey: null }]);
  assert.deepEqual(events.splice(0), [['3', '7', 'product_view', JSON.stringify({ productId: id })]]);
  await request('/api/stores/demo', [categoryRow]);
  assert.deepEqual(events.splice(0), [['3', '7', 'page_view', null]]);
  await request(list, [row]); await request(scoped, [row]);
  assert.deepEqual(events.splice(0).map(event => event[2]), ['page_view', 'page_view']);
  // Nothing a client adds to the visited page's request keeps it out of the analytics.
  for (const extra of ['?preview=1', '?ids=1', '?analytics=false']) await request(detail + extra, [{ ...row, publicId: id, eventTenantId: '3', eventStoreId: '7', mediaKey: null }]);
  assert.equal(events.length, 3);
}));

test('a batch of previews is one bound query with every visibility and tenant condition, in the requested order', () => withApi(async ({ calls, request }) => {
  const other = { ...row, id: '5', primaryImageKey: null }, answer = await request(byId(`5,${previous},${id},5`), [row, other]);
  assert.deepEqual(answer.products.map(product => product.id), ['5', id], 'one hidden product is left out');
  assert.deepEqual(Object.keys(answer.products[0]), Object.keys(expectedCard));
  const [[sql, params]] = calls;
  assert.equal(calls.length, 1); eligible(sql); scopedJoins(sql);
  assert.match(sql, /p.id IN \(CAST\(\? AS UNSIGNED\), CAST\(\? AS UNSIGNED\), CAST\(\? AS UNSIGNED\)\)/);
  assert.match(sql, /m.tenant_id = page.tenant_id AND m.store_id = page.store_id AND m.product_id = page.id ORDER BY m.position LIMIT 1/);
  assert.deepEqual(params, ['5', previous, id]);
  assert.deepEqual(await request(byId('9'), []), { products: [] });
  await request('/api/product-previews?storeCategoryId=4', []); eligible(calls.at(-1)[0]); assert.deepEqual(calls.at(-1)[1], ['4', 'IN_STOCK', 101]);
  await request('/api/stores/demo/product-previews', [{ id: null }]); eligible(calls.at(-1)[0]); assert.deepEqual(calls.at(-1)[1], ['demo', 6]);
}));

test('previews refuse anything that would make them a catalogue without analytics', () => withApi(async ({ calls, request }) => {
  const nine = Array.from({ length: 9 }, (_, i) => i + 1).join();
  for (const query of ['', '?ids=', '?ids=0', '?ids=1,,2', '?ids=x', '?ids=18446744073709551616', `?ids=${nine}`, '?ids=1&ids=2', '?ids=1&storeCategoryId=4', '?storeCategoryId=0', '?storeCategoryId=4&cursor=x', '?storeCategoryId=4&q=lamp', '?q=lamp', '?storeCategoryId=4&limit=5']) assert.deepEqual(await request(`/api/product-previews${query}`, [], 400), { error: 'Invalid preview parameters' }, query);
  for (const query of ['?q=lamp', '?limit=100', '?cursor=x']) await request(`/api/stores/demo/product-previews${query}`, [], 400);
  assert.equal(calls.length, 0);
  for (const path of ['/api/stores/absent/product-previews', '/api/stores/absent/preview']) assert.deepEqual(await request(path, [], 404), { error: 'Store not found' });
}));

test('a page that shows no total does not make the server count, and it is still a recorded visit', () => withApi(async ({ counts, events, count, request }) => {
  count(2); const two = [row, { ...row, id: previous }];
  assert.equal((await request(`${list}?limit=1`, two)).total, 2); assert.equal(counts.length, 1);
  const without = await request(`${list}?limit=1&total=0`, two);
  assert.equal(counts.length, 1); assert.ok(!('total' in without)); assert.equal(without.products.length, 1); assert.ok(without.nextCursor);
  assert.deepEqual(events.map(event => event[2]), ['page_view', 'page_view']);
  for (const path of [`${list}?total=1`, `${list}?total=`, `${list}?total=0&total=0`, `${categories}?total=0`]) await request(path, [], 400);
}));

test('similar products are shortened to the ones most like the product that is viewed', () => withApi(async ({ calls, events, request }) => {
  const card = (number, name, price, storeSlug = 'other') => ({ ...row, id: String(number), name, price, storeSlug });
  const viewed = card(1, 'Desk lamp / Model 01', '50.00', 'demo'), many = Array.from({ length: 40 }, (_, i) => card(i + 100, 'Umbrella / Model 02', '50.00'));
  const near = card(2, 'Desk lamp / Model 09', '51.00'), far = card(3, 'Desk lamp / Model 08', '90.00'), own = card(4, 'Desk lamp / Model 07', '50.00', 'demo');
  const reply = sql => /p\.id IN/.test(sql) ? [viewed] : [...many, far, own, near, viewed];
  const { products } = await request('/api/product-previews?storeCategoryId=4&like=1', reply);
  assert.equal(products.length, 24); assert.deepEqual(products.slice(0, 3).map(product => product.id), ['2', '3', '100']); assert.ok(!products.some(product => ['1', '4'].includes(product.id)));
  assert.equal(calls.length, 2); assert.deepEqual(events, []); for (const [sql] of calls) eligible(sql);
  assert.equal((await request('/api/product-previews?storeCategoryId=4&like=1', sql => /p\.id IN/.test(sql) ? [] : many)).products.length, 24, 'the product was withdrawn meanwhile');
  calls.length = 0;
  for (const query of ['?like=1', '?ids=1&like=1', '?storeCategoryId=4&like=0', '?storeCategoryId=4&like=x', '?storeCategoryId=4&like=1&like=2', '?storeCategoryId=4&like=1&limit=5']) await request(`/api/product-previews${query}`, [], 400);
  assert.equal(calls.length, 0);
}));
