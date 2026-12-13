import { createHmac, timingSafeEqual } from 'node:crypto';
import { uint } from './projection.js';

const validSort = value => Array.isArray(value) && value.length === 3 && Number.isFinite(value[0])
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

function encode(secret, fingerprint, pit, after) {
  const body = Buffer.from(JSON.stringify([2, fingerprint, pit, after, Date.now() + 55000])).toString('base64url');
  return `${body}.${signature(body, secret).toString('base64url')}`;
}

export function readRelevanceCursor(cursor, secret, fingerprint) {
  if (!/^[A-Za-z0-9_-]{1,6144}\.[A-Za-z0-9_-]{43}$/.test(cursor)) return null;
  try {
    const [body, tag] = cursor.split('.');
    const mac = Buffer.from(tag, 'base64url');
    if (mac.length !== 32 || !timingSafeEqual(mac, signature(body, secret))) return null;
    const [version, scope, pit, after, expireAt] = JSON.parse(Buffer.from(body, 'base64url'));
    if (version !== 2 || scope !== fingerprint || typeof pit !== 'string' || !pit || pit.length > 4096
      || !validSort(after) || !Number.isSafeInteger(expireAt)) return null;
    if (expireAt <= Date.now()) throw new SearchUnavailable(true);
    return { pit, after };
  } catch (error) {
    if (error instanceof SearchUnavailable) throw error;
    return null;
  }
}

export async function relevancePage(engine, { q, limit, fingerprint, after }, store, hydrate) {
  let pit = after?.pit;
  const hits = [];
  let position = after?.after;
  let exhausted = false;
  let preservePit = false;
  try {
    try {
      pit ||= await engine.open();
      for (let batch = 0; batch < 4; batch++) {
        const result = await engine.batch({ pit, after: position, q, store, size: 50 });
        pit = result.pit;
        for (const hit of result.hits) {
          if (![hit.tenantId, hit.storeId, hit.productId].every(value => uint(value))
            || typeof hit.revision !== 'string' || !/^\d{20}$/.test(hit.revision)
            || !uint(BigInt(hit.revision).toString(), true) || !validSort(hit.sort)) {
            throw new Error('Invalid candidate identity or revision');
          }
          hits.push(hit);
        }
        if (result.hits.length < 50) {
          exhausted = true;
          break;
        }
        position = hits.at(-1).sort;
      }
    } catch (error) {
      throw new SearchUnavailable(Boolean(after && error.meta?.statusCode === 404));
    }
    const rows = await hydrate(hits);
    if (rows === null) return null;
    const byId = new Map(rows.map(row => [`${row.tenantId}:${row.storeId}:${row.id}:${row.searchRevision.padStart(20, '0')}`, row]));
    const products = [];
    let lastConsumed;
    let hasNext = !exhausted;
    for (const hit of hits) {
      const row = byId.get(`${hit.tenantId}:${hit.storeId}:${hit.productId}:${hit.revision}`);
      if (row && products.length === limit) {
        hasNext = true;
        break;
      }
      if (row) products.push(row);
      lastConsumed = hit.sort;
    }
    const nextCursor = hasNext && lastConsumed ? encode(engine.secret, fingerprint, pit, lastConsumed) : null;
    preservePit = Boolean(nextCursor);
    return { products, nextCursor };
  } finally {
    if (pit && !preservePit) await engine.close(pit).catch(() => {});
  }
}
