import { createHash } from 'node:crypto';
import { imageKey, primaryImageColumn, productImage } from './product-image.js';
import { closestProducts } from './related.js';
import { searchCandidates } from './search-words.js';
import { readRelevanceCursor, relevancePage, SearchUnavailable } from './search/relevance.js';

const productSorts = new Map([
  ['newest', ['created_at', 'DESC', 'DATETIME(3)']],
  ['name-asc', ['name', 'ASC', null]],
  ['price-asc', ['price', 'ASC', 'DECIMAL(13,2)']],
  ['price-desc', ['price', 'DESC', 'DECIMAL(13,2)']],
]);
const countLimit = 1000, countTime = 300, searchTime = 100;
const productKeys = new Set(['q', 'categoryId', 'storeCategoryId', 'availability', 'currency', 'minPrice', 'maxPrice', 'sort']);
const availability = `CASE WHEN i.product_id IS NULL THEN 'UNKNOWN'
  WHEN i.quantity_on_hand - i.reserved_quantity > 0 THEN 'IN_STOCK' ELSE 'OUT_OF_STOCK' END`;
const storeJoin = "JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active'";
const productScope = 'p.tenant_id = s.tenant_id AND p.store_id = s.id';
const productFrom = `FROM products p JOIN stores s ON ${productScope} AND s.status = 'active' ${storeJoin}`;
const categoryJoin = `LEFT JOIN categories c ON c.tenant_id = p.tenant_id AND c.store_id = p.store_id AND c.id = p.category_id`;
const inventoryJoin = `LEFT JOIN inventory i ON i.tenant_id = p.tenant_id AND i.store_id = p.store_id AND i.product_id = p.id`;
const storeAnchor = `SELECT s.tenant_id, s.id, s.slug, s.name
  FROM stores s ${storeJoin} WHERE s.slug = ? AND s.status = 'active'`;
const productFields = `p.id, p.tenant_id, p.store_id, p.name, p.price, p.currency,
  s.slug AS storeSlug, s.name AS storeName,
  CAST(c.id AS CHAR) AS categoryId, c.slug AS categorySlug, c.name AS categoryName,
  ${availability} AS availability`;
const pageColumns = `CAST(page.id AS CHAR) AS id, page.name, CAST(page.price AS CHAR) AS price,
    page.currency, page.storeSlug, page.storeName, page.categoryId, page.categorySlug, page.categoryName,
    page.availability`;
const mediaScope = alias => `m.tenant_id = ${alias}.tenant_id AND m.store_id = ${alias}.store_id AND m.product_id = ${alias}.id`;
const unsigned = 'CAST(? AS UNSIGNED)';
const validId = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value)
  && BigInt(value) <= 18446744073709551615n;
const validText = (text, length) => [...text].length <= length && !/\p{Surrogate}/u.test(text);
const states = ['IN_STOCK', 'OUT_OF_STOCK', 'UNKNOWN'];

function price(value) {
  if (typeof value !== 'string' || !/^\d{1,11}(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return `${BigInt(whole)}.${fraction.padEnd(2, '0')}`;
}

function timestamp(value) {
  if (!/^[1-9]\d{3}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/.test(value)) return false;
  const iso = value.replace(' ', 'T') + 'Z';
  const date = new Date(iso);
  return Number.isFinite(date.valueOf()) && date.toISOString() === iso;
}

function cursorValue(sort, value, categories) {
  if (typeof value !== 'string') return false;
  if (sort === 'newest') return timestamp(value);
  if (sort === 'name-asc') return validText(value, categories ? 120 : 220);
  return price(value) === value;
}

function encodeCursor(fingerprint, value, id) {
  return Buffer.from(JSON.stringify([1, fingerprint, value, id])).toString('base64url');
}

function decodeCursor(cursor, fingerprint, sort, categories) {
  if (!/^[A-Za-z0-9_-]{1,4096}$/.test(cursor)) return null;
  try {
    const parts = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Array.isArray(parts) || parts.length !== 4) return null;
    const [version, scope, value, id] = parts;
    if (version !== 1 || scope !== fingerprint || !validId(id) || !cursorValue(sort, value, categories)
      || encodeCursor(scope, value, id) !== cursor) return null;
    return { value, id };
  } catch {
    return null;
  }
}

function pageOptions(query, slug, categories, engine) {
  for (const [key, value] of Object.entries(query)) {
    if (typeof value !== 'string' || (key !== 'limit' && key !== 'cursor'
      && (key !== 'total' || categories || value !== '0') && (categories || !productKeys.has(key)))) return null;
  }
  const sort = categories ? 'name-asc' : query.sort ?? 'newest';
  const q = query.q?.trim() || null;
  const { categoryId = null, storeCategoryId = null, availability: stock = null, currency = null } = query;
  const minPrice = price(query.minPrice);
  const maxPrice = price(query.maxPrice);
  const limit = query.limit ?? '20';
  const relevance = sort === 'relevance' && !categories;
  const order = productSorts.get(sort);
  if ((!order && !relevance) || (relevance && !q) || !/^(?:[1-9]\d?|100)$/.test(limit)
    || (q && !validText(q, 100))
    || (categoryId !== null && categoryId !== 'none' && !validId(categoryId))
    || (storeCategoryId !== null && (slug !== null || !validId(storeCategoryId)))
    || (stock !== null && !states.includes(stock))
    || (currency !== null && !/^[A-Z]{3}$/.test(currency))
    || (query.minPrice !== undefined && minPrice === null)
    || (query.maxPrice !== undefined && maxPrice === null)
    || ((minPrice || maxPrice || sort.startsWith('price-')) && currency === null)
    || (minPrice && maxPrice && BigInt(minPrice.replace('.', '')) > BigInt(maxPrice.replace('.', '')))) return null;
  const fingerprint = createHash('sha256').update(JSON.stringify([
    categories ? 'categories' : 'products', slug, sort, q, categoryId, stock, currency, minPrice, maxPrice, ...(storeCategoryId === null ? [] : [storeCategoryId]),
  ])).digest('base64url');
  // A signed cursor (with a dot) continues a page from Elasticsearch, any other one a page from MySQL.
  const ranked = Boolean(q && query.cursor?.includes('.'));
  if (ranked && !engine) throw new SearchUnavailable(true);
  const after = query.cursor === undefined ? null : ranked ? readRelevanceCursor(query.cursor, engine.secret, fingerprint)
    : decodeCursor(query.cursor, fingerprint, relevance ? 'newest' : sort, categories);
  if (query.cursor !== undefined && !after) return null;
  return { q, categoryId, storeCategoryId, stock, currency, minPrice, maxPrice, limit: Number(limit), sort, total: query.total !== '0',
    order: order ?? productSorts.get('newest'), after, fingerprint, ranked };
}

function keyset(alias, { order: [column, direction, type], after }, filters, params) {
  if (!after) return;
  const op = direction === 'ASC' ? '>' : '<';
  const value = type ? `CAST(? AS ${type})` : '?';
  const field = `${alias}.${column}`;
  filters.push(`(${field} ${op} ${value} OR (${field} = ${value} AND ${alias}.id ${op} ${unsigned}))`);
  params.push(after.value, after.value, after.id);
}

function orderBy(alias, [column, direction]) {
  return `${alias}.${column} ${direction}, ${alias}.id ${direction}`;
}

function productFilters({ categoryId, storeCategoryId, stock, currency, minPrice, maxPrice }, filters, params) {
  if (storeCategoryId !== null) {
    filters.push(`s.store_category_id = ${unsigned}`);
    params.push(storeCategoryId);
  }
  if (categoryId === 'none') filters.push('p.category_id IS NULL');
  else if (categoryId !== null) {
    filters.push(`c.id = ${unsigned}`);
    params.push(categoryId);
  }
  if (stock !== null) {
    filters.push(`(${availability}) = ?`);
    params.push(stock);
  }
  if (currency !== null) {
    filters.push('p.currency = ?');
    params.push(currency);
  }
  if (minPrice !== null) {
    filters.push('p.price >= CAST(? AS DECIMAL(13,2))');
    params.push(minPrice);
  }
  if (maxPrice !== null) {
    filters.push('p.price <= CAST(? AS DECIMAL(13,2))');
    params.push(maxPrice);
  }
}

async function resolveStore(db, slug) {
  const [[store]] = await db.execute(`SELECT CAST(s.tenant_id AS CHAR) AS tenantId, CAST(s.id AS CHAR) AS storeId
    FROM stores s ${storeJoin} WHERE s.slug = ? AND s.status = 'active'`, [slug]);
  return store;
}

// Stores whose products may be proposed. MySQL checks every product again, so a short memory cannot show a closed store.
function eligibleStores(db, ttl = 10000) {
  const known = new Map();
  return async category => {
    const key = category ?? '';
    const entry = known.get(key);
    if (entry && entry.until > Date.now()) return entry.ids;
    const [rows] = await db.execute(`SELECT CAST(s.id AS CHAR) AS id FROM stores s ${storeJoin}
      WHERE s.status = 'active'${category === null ? '' : ` AND s.store_category_id = ${unsigned}`}`, category === null ? [] : [category]);
    const ids = rows.map(row => row.id);
    if (known.size >= 100) known.clear();
    known.set(key, { ids, until: Date.now() + ttl });
    return ids;
  };
}

async function hydrateSearch(db, slug, store, options, hits) {
  const params = store ? [slug, store.tenantId, store.storeId] : [];
  params.push(JSON.stringify(hits));
  const filters = ['p.active = 1'];
  productFilters(options, filters, params);
  const source = store ? `FROM eligible_store s JOIN products p ON ${productScope}` : productFrom;
  const [rows] = await db.execute(`WITH ${store ? `eligible_store AS (
      ${storeAnchor} AND s.tenant_id = ${unsigned} AND s.id = ${unsigned}),` : ''} page AS (
    SELECT ${productFields}, CAST(p.search_revision AS CHAR) AS searchRevision
    ${source} ${categoryJoin} ${inventoryJoin}
    JOIN JSON_TABLE(CAST(? AS JSON), '$[*]' COLUMNS (
      productId VARCHAR(20) PATH '$.productId',
      tenantId VARCHAR(20) PATH '$.tenantId',
      storeId VARCHAR(20) PATH '$.storeId',
      revision VARCHAR(20) PATH '$.revision'
    )) candidate ON p.id = CAST(candidate.productId AS UNSIGNED)
      AND p.tenant_id = CAST(candidate.tenantId AS UNSIGNED)
      AND p.store_id = CAST(candidate.storeId AS UNSIGNED)
      AND p.search_revision = CAST(candidate.revision AS UNSIGNED)
    WHERE ${filters.join(' AND ')}
  )
  SELECT CAST(page.id AS CHAR) AS id, CAST(page.tenant_id AS CHAR) AS tenantId,
    CAST(page.store_id AS CHAR) AS storeId, page.searchRevision, page.name, CAST(page.price AS CHAR) AS price, page.currency,
    page.storeSlug, page.storeName, page.categoryId, page.categorySlug, page.categoryName, page.availability,
    ${primaryImageColumn('page')}
  FROM ${store ? 'eligible_store LEFT JOIN page ON TRUE' : 'page'}`, params);
  if (store && !rows.length) return null;
  return rows.filter(row => row.id !== null);
}

function textFilter(q, filters, params) {
  if (!q) return;
  const pattern = `%${q.replace(/[!%_]/g, '!$&')}%`;
  filters.push("(p.name LIKE ? ESCAPE '!' OR p.description LIKE ? ESCAPE '!')");
  params.push(pattern, pattern);
}

// An exact total, or none. The row and time limits keep the cost small on large catalogues.
async function countProducts(db, slug, options) {
  const filters = ['p.active = 1'];
  const params = [];
  if (slug !== null) {
    filters.push('s.slug = ?');
    params.push(slug);
  }
  textFilter(options.q, filters, params);
  productFilters(options, filters, params);
  try {
    const [[{ total }]] = await db.execute(`SELECT /*+ MAX_EXECUTION_TIME(${countTime}) */ COUNT(*) AS total FROM (
      SELECT 1 ${productFrom} ${options.categoryId === null ? '' : categoryJoin} ${options.stock === null ? '' : inventoryJoin}
      WHERE ${filters.join(' AND ')} LIMIT ${countLimit + 1}) matches`, params);
    return Number(total) <= countLimit ? Number(total) : undefined;
  } catch (error) {
    if (error.code === 'ER_QUERY_TIMEOUT') return undefined;
    throw error;
  }
}

// The second attempt of a search reads the products proposed by the word index, or all of them once in storage order.
const retryFrom = found => productFrom.replace('FROM products p', () => found ? `FROM ${found.sql} JOIN products p ON p.id = found.id` : 'FROM products p FORCE INDEX (PRIMARY)');

// A second attempt visits every match anyway, so its first page also reads enough rows to know the total.
function productsPage(slug, options, { retry = false, found = null } = {}) {
  const { q, order, limit } = options;
  const scoped = slug !== null;
  const filters = ['p.active = 1'];
  const params = scoped ? [slug] : found ? [...found.params] : [];
  textFilter(q, filters, params);
  productFilters(options, filters, params);
  keyset('p', options, filters, params);
  params.push(retry && !options.after ? countLimit + 1 : limit + 1);

  const source = scoped ? `FROM eligible_store s JOIN products p ON ${productScope}`
    : retry ? retryFrom(found) : productFrom;
  const sortValue = order[0] === 'created_at'
    ? "LEFT(DATE_FORMAT(page.created_at, '%Y-%m-%d %H:%i:%s.%f'), 23)"
    : order[0] === 'price' ? 'CAST(page.price AS CHAR)' : 'page.name';
  // Across all stores, read products in index order and join the few rows that are kept. Without the
  // hint MySQL joins every active product to its store, category and stock before sorting them.
  return [`WITH ${scoped ? `eligible_store AS (${storeAnchor}), ` : ''}page AS (
    SELECT ${scoped ? '' : `/*+ JOIN_PREFIX(${found ? 'found, ' : ''}p) */ `}${productFields}, p.created_at
    ${source} ${categoryJoin} ${inventoryJoin}
    WHERE ${filters.join(' AND ')} ORDER BY ${orderBy('p', order)} LIMIT ?
  )
  SELECT ${q && !scoped && !retry ? `/*+ MAX_EXECUTION_TIME(${searchTime}) */ ` : ''}${pageColumns}, ${sortValue} AS sortValue,
    ${primaryImageColumn('page')}
  FROM ${scoped ? 'eligible_store LEFT JOIN page ON TRUE' : 'page'} ORDER BY ${orderBy('page', order)}`, params];
}

// A word found in many products fills the page from the newest few. A rare word would make index order visit
// every product, so after a short limit the word index proposes the products to check, or the table is read once.
async function readProducts(db, slug, options) {
  try {
    return { rows: (await db.execute(...productsPage(slug, options)))[0] };
  } catch (error) {
    if (error.code !== 'ER_QUERY_TIMEOUT' || !options.q || slug !== null) throw error;
    const found = await searchCandidates(db, options.q);
    const [rows] = await db.execute(...productsPage(slug, options, { retry: true, found }));
    return { rows, counted: true };
  }
}

function categoriesPage(slug, options) {
  const filters = [`EXISTS (SELECT 1 FROM products p WHERE ${productScope}
    AND p.category_id = c.id AND p.active = 1)`];
  const params = [slug];
  keyset('c', options, filters, params);
  params.push(options.limit + 1);
  return [`WITH eligible_store AS (${storeAnchor}), page AS (
    SELECT c.id, c.name, c.slug FROM eligible_store s JOIN categories c
      ON c.tenant_id = s.tenant_id AND c.store_id = s.id
    WHERE ${filters.join(' AND ')} ORDER BY ${orderBy('c', options.order)} LIMIT ?
  )
  SELECT CAST(page.id AS CHAR) AS id, page.name, page.slug, page.name AS sortValue
  FROM eligible_store LEFT JOIN page ON TRUE ORDER BY ${orderBy('page', options.order)}`, params];
}

function card(row, imageKey = row.primaryImageKey) {
  return {
    id: row.id, name: row.name, price: row.price, currency: row.currency,
    store: { slug: row.storeSlug, name: row.storeName },
    category: row.categoryId === null ? null : { id: row.categoryId, slug: row.categorySlug, name: row.categoryName },
    availability: row.availability,
    primaryImage: productImage(row.id, imageKey),
  };
}

// Only what the search charts need. A typed text can be private, so it is kept only on the first page of a search that
// found products by their exact words, and never if it is long or looks like an address or a number.
export function searchRecord(options, slug, { engine, reason, outcome, status, durationMs, products = null, fuzzy = false }) {
  const { q, categoryId, storeCategoryId, stock, currency, minPrice, maxPrice, after, sort } = options;
  const results = products?.length ?? null, first = !after;
  const term = q.toLowerCase().replace(/\s+/g, ' ');
  return { engine, reason, outcome, status, durationMs: Math.round(durationMs * 100) / 100, sort, scope: slug === null ? 'marketplace' : 'store',
    filters: Object.entries({ category: categoryId ?? storeCategoryId, availability: stock, currency, price: minPrice ?? maxPrice })
      .filter(([, value]) => value !== null).map(([name]) => name),
    firstPage: first, results, zeroResults: first && results !== null ? results === 0 : null, similarSpelling: fuzzy,
    ...(first && results > 0 && !fuzzy && [...term].length <= 40 && !/@|\d{4}/.test(term) && { term }) };
}

function pageResponse(db, categories = false, engine = null, event = null, onSearch = null) {
  const stores = eligibleStores(db);

  async function fromElasticsearch(slug, options) {
    const store = slug === null ? null : await resolveStore(db, slug);
    if (slug !== null && !store) return null;
    const { categoryId, currency, minPrice, maxPrice } = options;
    const storeIds = store ? null : await stores(options.storeCategoryId);
    return relevancePage(engine, { ...options, countable: options.total && options.stock === null && !options.after,
      filters: { categoryId, currency, minPrice, maxPrice, storeIds } }, store, hits => hydrateSearch(db, slug, store, options, hits));
  }

  async function fromMysql(slug, options) {
    const { rows, counted } = categories ? { rows: (await db.execute(...categoriesPage(slug, options)))[0] } : await readProducts(db, slug, options);
    if (slug !== null && !rows.length) return null;
    const page = rows[0]?.id === null ? [] : rows.slice(0, options.limit);
    const last = page.at(-1);
    const nextCursor = last && rows.length > options.limit
      ? encodeCursor(options.fingerprint, last.sortValue, last.id) : null;
    if (categories) return { page, nextCursor };
    // Later pages keep the total of the first one. A page that shows none, such as the home page, asks with total=0.
    const total = options.after || !options.total ? undefined : !nextCursor ? page.length
      : !counted ? await countProducts(db, slug, options) : rows.length <= countLimit ? rows.length : undefined;
    return { products: page, nextCursor, ...(total !== undefined && { total }) };
  }

  // A text of one or two characters matches almost everything, and the three-character index cannot find it.
  function route({ q, after, ranked }) {
    if (ranked) return null;
    if (after) return 'continued';
    if (!engine) return 'disabled';
    return [...q].length < 3 ? 'short_text' : engine.blocked?.() ?? null;
  }

  async function search(slug, options, seen) {
    seen.reason = route(options);
    if (seen.reason === null) {
      seen.engine = 'elasticsearch';
      try { return await fromElasticsearch(slug, options); }
      catch (error) {
        if (!(error instanceof SearchUnavailable)) throw error;
        if (error.status === 503) engine.failed?.();
        // A later page cannot change its order halfway, so the shopper starts the search again.
        if (options.after) throw new SearchUnavailable(true);
        seen.reason = 'unavailable';
      }
    }
    seen.engine = 'mysql';
    return fromMysql(slug, options);
  }

  return async (req, res) => {
    const slug = req.params.slug ?? null;
    let options;
    try {
      options = pageOptions(req.query, slug, categories, engine);
    } catch (error) {
      if (error instanceof SearchUnavailable) return res.status(error.status).json({ error: error.message });
      throw error;
    }
    if (!options || (slug !== null && (!slug || !validText(slug, 190)))) {
      return res.status(400).json({ error: 'Invalid catalogue parameters' });
    }
    const start = performance.now(), seen = { engine: 'mysql', reason: null };
    const note = (outcome, status, result) => {
      if (!options.q || categories || req.method !== 'GET') return;
      const record = searchRecord(options, slug, { ...seen, reason: seen.reason ?? 'ready', outcome, status, durationMs: performance.now() - start, ...result });
      engine?.record?.(record); onSearch?.(record);
    };
    let result;
    try {
      result = options.q && !categories ? await search(slug, options, seen) : await fromMysql(slug, options);
    } catch (error) {
      const expired = error instanceof SearchUnavailable;
      note(expired ? 'expired' : 'error', expired ? error.status : 500);
      if (expired) return res.status(error.status).json({ error: error.message });
      throw error;
    }
    if (!result) return res.status(404).json({ error: 'Store not found' });
    if (categories) return res.json({ categories: result.page.map(({ id, name, slug }) => ({ id, name, slug })), nextCursor: result.nextCursor });
    note('ok', 200, result);
    if (req.method === 'GET' && !req.query.cursor) await event?.(options.q ? 'search' : 'page_view');
    const { products, nextCursor, total, fuzzy } = result;
    // How the text was compared, in the shopper's terms: by meaning, by similar spelling, or literally.
    const matching = options.q && { matching: seen.engine === 'mysql' ? 'exact' : fuzzy ? 'similar' : 'ranked' };
    res.json({ products: products.map(row => card(row)), nextCursor, ...(total !== undefined && { total }), ...matching });
  };
}

// Cards that one page shows inside another: what a shopper saw before, or more to look at beside a product. Showing a
// card is no visit, so these routes are never given the event recorder. They take no search text, sorting or paging and
// return neither descriptions nor galleries; pages that are visited keep using the routes that record it.
const previewLimit = { ids: 8, store: 5, category: 100, similar: 24 };

function previewIds(value) {
  const ids = typeof value === 'string' ? value.split(',') : [];
  return ids.length && ids.length <= previewLimit.ids && ids.every(validId) ? [...new Set(ids)] : null;
}

async function previewById(db, ids) {
  const [rows] = await db.execute(`WITH page AS (
    SELECT ${productFields} ${productFrom} ${categoryJoin} ${inventoryJoin}
    WHERE p.active = 1 AND p.id IN (${ids.map(() => unsigned).join(', ')})
  )
  SELECT ${pageColumns}, ${primaryImageColumn('page')} FROM page`, ids);
  const found = new Map(rows.map(row => [row.id, row]));
  return ids.filter(id => found.has(id)).map(id => card(found.get(id)));
}

async function previewNewest(db, slug, query) {
  const options = pageOptions(query, slug, false, null);
  const [rows] = await db.execute(...productsPage(slug, options));
  if (slug !== null && !rows.length) return null;
  return rows.filter(row => row.id !== null).slice(0, options.limit).map(row => card(row));
}

function registerPreviews(app, db, noStore) {
  const invalid = res => res.status(400).json({ error: 'Invalid preview parameters' });
  app.get('/api/product-previews', noStore, async (req, res) => {
    const { ids, storeCategoryId, like } = req.query;
    if (Object.keys(req.query).length !== (like === undefined ? 1 : 2)) return invalid(res);
    if (ids !== undefined) {
      const wanted = previewIds(ids);
      return wanted && like === undefined ? res.json({ products: await previewById(db, wanted) }) : invalid(res);
    }
    if (!validId(storeCategoryId) || (like !== undefined && !validId(like))) return invalid(res);
    const newest = previewNewest(db, null, { storeCategoryId, availability: 'IN_STOCK', limit: String(previewLimit.category) });
    if (like === undefined) return res.json({ products: await newest });
    // The products beside one that is being viewed: only those most like it. If it is gone, there is nothing to compare with.
    const [products, [product]] = await Promise.all([newest, previewById(db, [like])]);
    res.json({ products: product ? closestProducts(product, products, previewLimit.similar) : products.slice(0, previewLimit.similar) });
  });
  app.get('/api/stores/:slug/product-previews', noStore, async (req, res) => {
    if (Object.keys(req.query).length || !validText(req.params.slug, 190)) return invalid(res);
    const products = await previewNewest(db, req.params.slug, { limit: String(previewLimit.store) });
    if (!products) return res.status(404).json({ error: 'Store not found' });
    res.json({ products });
  });
}

export function registerPublicCatalogue(app, db, engine, event = null, onSearch = null) {
  const noStore = (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  };
  app.get('/api/products', noStore, pageResponse(db, false, engine, event, onSearch));
  app.get('/api/stores/:slug/products', noStore, pageResponse(db, false, engine, event, onSearch));
  app.get('/api/stores/:slug/product-categories', noStore, pageResponse(db, true));
  registerPreviews(app, db, noStore);
  app.get('/api/products/:productId', noStore, async (req, res) => {
    const { productId } = req.params;
    if (!validId(productId)) return res.status(400).json({ error: 'Invalid product ID' });
    const [rows] = await db.execute(`SELECT CAST(p.id AS CHAR) AS publicId, CAST(p.tenant_id AS CHAR) AS eventTenantId, CAST(p.store_id AS CHAR) AS eventStoreId, p.name, CAST(p.price AS CHAR) AS price,
      p.currency, s.slug AS storeSlug, s.name AS storeName, CAST(c.id AS CHAR) AS categoryId,
      c.slug AS categorySlug, c.name AS categoryName, ${availability} AS availability, p.description,
      ${imageKey('m')} AS mediaKey, m.position
      ${productFrom} ${categoryJoin} ${inventoryJoin}
      LEFT JOIN product_media m ON ${mediaScope('p')}
      WHERE p.id = ${unsigned} AND p.active = 1 ORDER BY m.position`, [productId]);
    if (!rows.length) return res.status(404).json({ error: 'Product not found' });
    const row = rows[0];
    if (req.method === 'GET') await event?.('product_view', {tenantId:row.eventTenantId, storeId:row.eventStoreId, metadata:{productId}});
    res.json({ product: {
      ...card({ ...row, id: row.publicId }, row.mediaKey),
      description: row.description,
      images: rows.filter(media => media.mediaKey !== null).map(media => ({
        ...productImage(row.publicId, media.mediaKey), position: media.position,
      })),
    } });
  });
  app.get('/api/products/:productId/media/:mediaId', noStore, async (req, res) => {
    const { productId, mediaId } = req.params;
    if (!validId(productId) || !validId(mediaId)) return res.status(400).json({ error: 'Invalid product or media ID' });
    const [[row]] = await db.execute(`SELECT m.image_data AS imageData
      ${productFrom} JOIN product_media m ON ${mediaScope('p')}
      WHERE p.id = ${unsigned} AND m.id = ${unsigned} AND p.active = 1`, [productId, mediaId]);
    if (!row) return res.status(404).json({ error: 'Image not found' });
    res.set('Cache-Control', 'public, max-age=300').set('Content-Type', 'image/webp').set('X-Content-Type-Options', 'nosniff').end(row.imageData);
  });
}
