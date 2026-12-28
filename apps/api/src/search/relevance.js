import { createHmac, timingSafeEqual } from 'node:crypto';
import { uint } from './projection.js';

const validSort = value => Array.isArray(value) && value.length === 3 && (Number.isFinite(value[0]) || (typeof value[0] === 'string' && value[0].length <= 660))
  && typeof value[1] === 'string' && /^\d{20}$/.test(value[1]) && Number.isSafeInteger(value[2]);

export class SearchUnavailable extends Error {
  constructor(expired = false) {
    super(expired ? 'Search page expired. Restart your search.' : 'Relevance search is temporarily unavailable.');
    this.status = expired ? 410 : 503;
  }
}

function signature(body, secret) {
  return createHmac('sha256', secret).update(body).digest();
}

function encode(secret, fingerprint, pit, after, fuzzy) {
  const body = Buffer.from(JSON.stringify([3, fingerprint, pit, after, Date.now() + 55000, fuzzy])).toString('base64url');
  return `${body}.${signature(body, secret).toString('base64url')}`;
}

export function readRelevanceCursor(cursor, secret, fingerprint) {
  if (!/^[A-Za-z0-9_-]{1,6144}\.[A-Za-z0-9_-]{43}$/.test(cursor)) return null;
  try {
    const [body, tag] = cursor.split('.');
    const mac = Buffer.from(tag, 'base64url');
    if (mac.length !== 32 || !timingSafeEqual(mac, signature(body, secret))) return null;
    const [version, scope, pit, after, expireAt, fuzzy] = JSON.parse(Buffer.from(body, 'base64url'));
    if (version !== 3 || scope !== fingerprint || typeof pit !== 'string' || !pit || pit.length > 4096
      || !validSort(after) || !Number.isSafeInteger(expireAt) || typeof fuzzy !== 'boolean') return null;
    if (expireAt <= Date.now()) throw new SearchUnavailable(true);
    return { pit, after, fuzzy };
  } catch (error) {
    if (error instanceof SearchUnavailable) throw error;
    return null;
  }
}

const maxBatches = 4, countLimit = 1000;

function checkHit(hit) {
  if (![hit.tenantId, hit.storeId, hit.productId].every(value => uint(value))
    || typeof hit.revision !== 'string' || !/^\d{20}$/.test(hit.revision)
    || !uint(BigInt(hit.revision).toString(), true) || !validSort(hit.sort)) throw new Error('Invalid candidate identity or revision');
  return hit;
}

// Elasticsearch proposes products in order, and MySQL decides which of them may be shown and what they cost.
// It reads on until the page is full, for at most four batches, so that a rare filter cannot make one request long.
export async function relevancePage(engine, { q, limit, fingerprint, after, sort = 'relevance', filters = {}, countable = false }, store, hydrate) {
  const size = Math.max(50, limit + 1);
  let pit = after?.pit, position = after?.after, fuzzy = after?.fuzzy ?? false;
  let total, dropped = false, preservePit = false, hasNext = true, lastConsumed;
  const products = [];
  const ask = async operation => {
    try { return await operation(); }
    catch (error) { throw new SearchUnavailable(Boolean(after && error.meta?.statusCode === 404)); }
  };
  try {
    pages: for (let batch = 0; batch < maxBatches; batch++) {
      const { hits } = await ask(async () => {
        pit ||= await engine.open();
        const request = () => engine.batch({ pit, after: position, q, store, size, sort, filters, fuzzy, countTo: countable && !position ? countLimit : 0 });
        let result = await request();
        if (!result.hits.length && !position && !fuzzy && engine.exists && !await engine.exists({ q, store })) {
          fuzzy = true;
          result = await request();
          fuzzy = result.hits.length > 0;
        }
        pit = result.pit;
        if (!position) total = result.total;
        return { hits: result.hits.map(checkHit) };
      });
      const rows = hits.length || !batch ? await hydrate(hits) : [];
      if (rows === null) return null;
      const byId = new Map(rows.map(row => [`${row.tenantId}:${row.storeId}:${row.id}:${row.searchRevision.padStart(20, '0')}`, row]));
      for (const hit of hits) {
        const row = byId.get(`${hit.tenantId}:${hit.storeId}:${hit.productId}:${hit.revision}`);
        if (row && products.length === limit) break pages;
        if (row) products.push(row);
        else dropped = true;
        lastConsumed = hit.sort;
      }
      if (hits.length < size) { hasNext = false; break; }
      position = lastConsumed;
    }
    const nextCursor = hasNext && lastConsumed ? encode(engine.secret, fingerprint, pit, lastConsumed, fuzzy) : null;
    preservePit = Boolean(nextCursor);
    // A total is exact or absent, as in MySQL.
    if (dropped || !countable || after) total = undefined;
    else if (!nextCursor) total = products.length;
    return { products, nextCursor, fuzzy, ...(total !== undefined && { total }) };
  } finally {
    if (pit && !preservePit) await engine.close(pit).catch(() => {});
  }
}
