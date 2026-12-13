import { randomBytes } from 'node:crypto';
import { withTransaction } from '../transaction.js';
import { bulkOperations } from './index.js';
import { document, uint, writeAlias } from './projection.js';

const maxAttempts = 12;
const maximumBatch = 25;
const leaseSeconds = 30;
const columns = `CAST(id AS CHAR) AS id, CAST(tenant_id AS CHAR) AS tenantId,
  CAST(store_id AS CHAR) AS storeId, CAST(product_id AS CHAR) AS productId,
  CAST(revision AS CHAR) AS revision, event_type AS eventType, payload_version AS payloadVersion,
  payload, attempt_count AS attemptCount`;

export async function claim(db, size = maximumBatch, tenantId = null) {
  if (!Number.isInteger(size) || size < 1 || size > maximumBatch) throw new Error('Invalid outbox batch size');
  if (tenantId !== null && !uint(tenantId)) throw new Error('Invalid fixture tenant ID');
  const scope = tenantId === null ? '' : ' AND tenant_id = CAST(? AS UNSIGNED)';
  const params = tenantId === null ? [] : [tenantId];
  return withTransaction(db, async conn => {
    const [expired] = await conn.execute(`SELECT ${columns} FROM product_search_outbox
      WHERE state = 'leased' AND lease_expires_at <= UTC_TIMESTAMP(3)${scope}
      ORDER BY lease_expires_at, id LIMIT ? FOR UPDATE SKIP LOCKED`, [...params, size]);
    const capacity = size - expired.length;
    const [pending] = capacity ? await conn.execute(`SELECT ${columns} FROM product_search_outbox
      WHERE state = 'pending' AND available_at <= UTC_TIMESTAMP(3)${scope}
      ORDER BY available_at, id LIMIT ? FOR UPDATE SKIP LOCKED`, [...params, capacity]) : [[]];
    const rows = [...expired, ...pending];
    if (!rows.length) return rows;
    const token = randomBytes(16);
    const placeholders = rows.map(() => 'CAST(? AS UNSIGNED)').join(', ');
    await conn.execute(`UPDATE product_search_outbox SET state = 'leased', lease_token = ?,
      lease_expires_at = UTC_TIMESTAMP(3) + INTERVAL ${leaseSeconds} SECOND
      WHERE id IN (${placeholders})`, [token, ...rows.map(row => row.id)]);
    return rows.map(row => ({ ...row, leaseToken: token }));
  });
}

function retryDelay(attempt) {
  return Math.min(300, 2 ** Math.min(attempt, 8) + Math.floor(Math.random() * 5));
}

const owned = "id = CAST(? AS UNSIGNED) AND state = 'leased' AND lease_token = ? AND lease_expires_at > UTC_TIMESTAMP(3)";

export async function settle(db, row, result) {
  const key = [row.id, row.leaseToken];
  if (result.success) {
    const [update] = await db.execute(`UPDATE product_search_outbox SET state = 'delivered',
      delivered_at = UTC_TIMESTAMP(3), last_error_code = NULL, lease_token = NULL, lease_expires_at = NULL
      WHERE ${owned}`, key);
    return update.affectedRows ? 'delivered' : 'lease_lost';
  }
  const count = Number(row.attemptCount) + (result.outage ? 0 : 1);
  const state = result.permanent || count >= maxAttempts ? 'dead' : 'pending';
  const delay = result.outage ? 30 : retryDelay(count);
  const [update] = await db.execute(`UPDATE product_search_outbox SET state = ?, attempt_count = ?, last_error_code = ?,
    available_at = TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(3)), lease_token = NULL, lease_expires_at = NULL
    WHERE ${owned}`, [state, count, result.code, delay, ...key]);
  return update.affectedRows ? state : 'lease_lost';
}

function eventDocument(row) {
  const data = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
  if (row.payloadVersion !== 1 || !['tombstone', 'upsert'].includes(row.eventType) || !uint(row.revision)) {
    throw new Error('Unsupported event');
  }
  const doc = document({ ...data, tenantId: row.tenantId, storeId: row.storeId,
    productId: row.productId, revision: row.revision }, row.eventType === 'tombstone');
  if (Object.keys(data).length !== Object.keys(doc).length || Object.entries(doc).some(([key, value]) => data[key] !== value)
    || Buffer.byteLength(JSON.stringify(doc)) > 256 * 1024) throw new Error('Invalid event payload');
  return doc;
}

function itemResult(item) {
  const status = item?.update?.status;
  if (status >= 200 && status < 300) return { success: true };
  if ([401, 403, 404].includes(status)) return { outage: true, code: `bulk_${status}` };
  return { permanent: status === 400 || status === 413, code: status ? `bulk_${status}` : 'bulk_missing_item' };
}

export async function deliver(db, client, rows) {
  const valid = [];
  const results = [];
  for (const row of rows) {
    try {
      valid.push({ row, doc: eventDocument(row) });
    } catch {
      results.push([row, { permanent: true, code: 'invalid_payload' }]);
    }
  }
  let outage = false;
  if (valid.length) {
    let items;
    try {
      ({ items } = await client.bulk({ operations: bulkOperations(writeAlias, valid.map(entry => entry.doc)), require_alias: true }));
      if (!Array.isArray(items) || items.length !== valid.length) throw new Error('Incomplete bulk response');
    } catch {
      outage = true;
    }
    for (const [index, { row }] of valid.entries()) results.push([
      row, outage ? { outage: true, code: 'bulk_unavailable' } : itemResult(items[index]),
    ]);
  }
  const states = {};
  for (const [row, result] of results) {
    const state = await settle(db, row, result);
    states[state] = (states[state] || 0) + 1;
    outage ||= Boolean(result.outage);
  }
  return { states, outage };
}

export async function replayDead(db, id) {
  if (!uint(id)) throw new Error('Expected one exact outbox row ID');
  const [result] = await db.execute(`UPDATE product_search_outbox SET state = 'pending',
    available_at = UTC_TIMESTAMP(3), attempt_count = 0, last_error_code = NULL
    WHERE id = CAST(? AS UNSIGNED) AND state = 'dead'`, [id]);
  return result.affectedRows;
}

export async function removeDelivered(db) {
  const [result] = await db.execute(`DELETE FROM product_search_outbox
    WHERE state = 'delivered' AND delivered_at < UTC_TIMESTAMP(3) - INTERVAL 30 DAY
    ORDER BY delivered_at, id LIMIT 500`);
  return result.affectedRows;
}
