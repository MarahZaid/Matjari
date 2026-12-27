import { createHash } from 'node:crypto';
import { merchantImage, primaryImageColumn } from './product-image.js';

const balanceFields = 'i.quantity_on_hand AS quantityOnHand, i.reserved_quantity AS reservedQuantity';
const movementFields = `CAST(im.id AS CHAR) AS id, CAST(im.actor_user_id AS CHAR) AS actorUserId,
  im.movement_type AS movementType, CAST(im.quantity_delta AS CHAR) AS quantityDelta,
  im.note, im.created_at AS createdAt`;
const maxQuantity = 4294967295;
const available = '(i.quantity_on_hand - i.reserved_quantity)';
const stockFilters = new Map([
  ['OUT', `${available} = 0`],
  ['LOW', `${available} BETWEEN 1 AND 10`],
  ['IN', `${available} > 10`],
  ['UNKNOWN', 'i.product_id IS NULL'],
]);
const authorizedStore = `
  FROM tenant_memberships m
  JOIN tenants t ON t.id = m.tenant_id AND t.status = 'active'
  JOIN users u ON u.id = m.user_id AND u.status = 'active'
  LEFT JOIN stores s ON s.tenant_id = m.tenant_id AND s.id = ?`;
const fail = (res, status, error) => res.status(status).json({ error });

export function inventoryBalance({ quantityOnHand, reservedQuantity }) {
  if (quantityOnHand == null) return null;
  return { quantityOnHand, reservedQuantity, availableQuantity: quantityOnHand - reservedQuantity };
}

export async function inventoryFor(conn, [tenantId, storeId, id], lock = false) {
  const [rows] = await conn.execute(`SELECT quantity_on_hand AS quantityOnHand, reserved_quantity AS reservedQuantity
    FROM inventory WHERE tenant_id = ? AND store_id = ? AND product_id = ?${lock ? ' FOR UPDATE' : ''}`,
  [tenantId, storeId, id]);
  return rows[0];
}

function inventoryItem(row, tenantId, storeId) {
  const inventory = inventoryBalance(row);
  let stockStatus = 'UNKNOWN';
  if (inventory) {
    const { availableQuantity } = inventory;
    stockStatus = availableQuantity === 0 ? 'OUT' : availableQuantity <= 10 ? 'LOW' : 'IN';
  }
  return {
    product: { id: row.id, tenantId, storeId, sku: row.sku, name: row.name, active: Boolean(row.active) },
    inventory,
    stockStatus,
  };
}

function pagination(query, validId) {
  const { limit = '20', cursor } = query;
  if (typeof limit !== 'string' || !/^(?:[1-9]\d?|100)$/.test(limit)
    || (cursor !== undefined && !validId(cursor))) return null;
  return { limit: Number(limit), cursor };
}

function checkScope(rows, res) {
  if (!rows.length) {
    fail(res, 403, 'Active tenant membership required');
    return false;
  }
  if (rows[0].scopedStoreId === null) {
    fail(res, 404, 'Store not found');
    return false;
  }
  return true;
}

function page(rows, limit) {
  const entries = rows.filter(row => row.id !== null);
  const hasMore = entries.length > limit;
  if (hasMore) entries.pop();
  return { entries, nextCursor: hasMore ? entries.at(-1).id : null };
}

function movementResponse({ id, actorUserId, movementType, quantityDelta, note, createdAt }, productId) {
  const delta = Number(quantityDelta);
  if (!Number.isSafeInteger(delta) || delta === 0) throw new Error('Invalid stored inventory movement delta');
  return { id, productId, actorUserId, movementType, quantityDelta: delta, note, createdAt };
}

function idempotencyKey(req) {
  const values = [];
  for (let index = 0; index < req.rawHeaders.length; index += 2) {
    if (req.rawHeaders[index].toLowerCase() === 'idempotency-key') values.push(req.rawHeaders[index + 1]);
  }
  const [key] = values;
  return values.length === 1 && /^[A-Za-z0-9._~-]{1,128}$/.test(key) ? Buffer.from(key, 'ascii') : null;
}

function adjustmentInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(field => field !== 'quantityDelta' && field !== 'note')) return null;
  const { quantityDelta } = body;
  if (!Number.isInteger(quantityDelta) || quantityDelta === 0 || Math.abs(quantityDelta) > maxQuantity) return null;
  if (Object.hasOwn(body, 'note') && typeof body.note !== 'string') return null;
  const note = body.note?.trim() || null;
  if ((quantityDelta < 0 && !note) || (note && ([...note].length > 500 || /\p{Surrogate}/u.test(note)))) return null;
  return { quantityDelta, note };
}

const reject = (status, error) => ({ rollback: true, status, error });

export function registerInventory(app, db, { storePath, productPath, authorize, validId, transact, audit }) {
  async function readInventory(req, res) {
    const { tenantId, storeId, productId } = req.params;
    const isList = productId === undefined;
    const allowed = isList ? ['limit', 'cursor', 'stockStatus'] : [];
    const paging = isList ? pagination(req.query, validId) : { limit: 1 };
    const { stockStatus } = req.query;
    if (!paging || Object.keys(req.query).some(key => !allowed.includes(key))
      || (stockStatus !== undefined && !stockFilters.has(stockStatus))) {
      return fail(res, 400, 'Invalid inventory filters or cursor');
    }

    const { limit, cursor } = paging;
    const filters = [];
    const params = [storeId];
    if (!isList) {
      filters.push('p.id = CAST(? AS UNSIGNED)');
      params.push(productId);
    } else if (cursor !== undefined) {
      filters.push('p.id > CAST(? AS UNSIGNED)');
      params.push(cursor);
    }
    if (stockStatus !== undefined) filters.push(stockFilters.get(stockStatus));
    params.push(tenantId, req.user.id, isList ? limit + 1 : 1);

    // Keep filters inside the product join so an empty page retains its store
    // sentinel, even when the store contains products excluded by the filters.
    const [rows] = await db.execute(
      `SELECT s.id AS scopedStoreId, CAST(p.id AS CHAR) AS id, p.sku, p.name, p.active, ${balanceFields}${isList ? `, s.status AS storeStatus, ${primaryImageColumn('p')}` : ''}
       ${authorizedStore}
       LEFT JOIN (products p LEFT JOIN inventory i
         ON i.tenant_id = p.tenant_id AND i.store_id = p.store_id AND i.product_id = p.id)
         ON p.tenant_id = s.tenant_id AND p.store_id = s.id
         ${filters.length ? `AND ${filters.join(' AND ')}` : ''}
       WHERE m.tenant_id = ? AND m.user_id = ?
       ORDER BY p.id ASC LIMIT ?`, params,
    );

    if (!checkScope(rows, res)) return;
    if (!isList) {
      if (rows[0].id === null) return fail(res, 404, 'Product not found');
      return res.json(inventoryItem(rows[0], tenantId, storeId));
    }
    const { entries, nextCursor } = page(rows, limit);
    res.json({ items: entries.map(row => {
      const item = inventoryItem(row, tenantId, storeId);
      return { ...item, product: { ...item.product, primaryImage: merchantImage(row, tenantId, storeId) } };
    }), nextCursor });
  }

  app.get(`${storePath}/inventory`, ...authorize, readInventory);
  app.get(`${productPath}/inventory`, ...authorize, readInventory);
  app.get(`${productPath}/inventory/movements`, ...authorize, async (req, res) => {
    const paging = pagination(req.query, validId);
    if (!paging || Object.keys(req.query).some(key => key !== 'cursor' && key !== 'limit')) {
      return fail(res, 400, 'Invalid movement pagination');
    }
    const { tenantId, storeId, productId } = req.params;
    const { cursor, limit } = paging;
    const [rows] = await db.execute(
      `SELECT s.id AS scopedStoreId, p.id AS scopedProductId, ${movementFields}
       ${authorizedStore}
       LEFT JOIN products p ON p.tenant_id = s.tenant_id AND p.store_id = s.id
         AND p.id = CAST(? AS UNSIGNED)
       LEFT JOIN inventory_movements im ON im.tenant_id = p.tenant_id AND im.store_id = p.store_id
         AND im.product_id = p.id ${cursor === undefined ? '' : 'AND im.id < CAST(? AS UNSIGNED)'}
       WHERE m.tenant_id = ? AND m.user_id = ?
       ORDER BY im.id DESC LIMIT ?`,
      [storeId, productId, ...(cursor === undefined ? [] : [cursor]), tenantId, req.user.id, limit + 1],
    );
    if (!checkScope(rows, res)) return;
    if (rows[0].scopedProductId === null) return fail(res, 404, 'Product not found');
    const { entries, nextCursor } = page(rows, limit);
    const movements = entries.map(row => movementResponse(row, productId));
    res.json({ movements, nextCursor });
  });

  app.post(`${productPath}/inventory/adjustments`, ...authorize, async (req, res) => {
    const key = idempotencyKey(req);
    if (!key) return fail(res, 400, 'A single valid Idempotency-Key is required');
    const adjustment = adjustmentInput(req.body);
    if (!adjustment) return fail(res, 400, 'Invalid stock delta or adjustment note');
    const { quantityDelta, note } = adjustment;
    const { productId } = req.params;
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(['inventory-adjustment-v1', productId, quantityDelta, note]), 'utf8').digest();

    async function adjust(conn, scope, replayOnly = false) {
      const { tenantId, storeId, actorId } = scope;
      const productKey = [tenantId, storeId, productId];
      const requestKey = [tenantId, storeId, actorId, key];
      const stock = await inventoryFor(conn, productKey, true);
      const [[receipt]] = await conn.execute(
        `SELECT request_fingerprint AS requestFingerprint, response_body AS responseBody
         FROM inventory_adjustment_requests
         WHERE tenant_id = ? AND store_id = ? AND actor_user_id = ? AND idempotency_key = ? FOR UPDATE`,
        requestKey,
      );
      if (receipt) {
        if (!fingerprint.equals(receipt.requestFingerprint)) return reject(409, 'Idempotency key was used for another adjustment');
        const body = typeof receipt.responseBody === 'string' ? JSON.parse(receipt.responseBody) : receipt.responseBody;
        return { status: 201, body };
      }
      if (replayOnly) throw new Error('Winning inventory adjustment receipt is missing');
      if (!stock) return reject(409, 'Product inventory is missing');

      const nextOnHand = stock.quantityOnHand + quantityDelta;
      if (stock.reservedQuantity < 0 || nextOnHand < stock.reservedQuantity || nextOnHand > maxQuantity) {
        return reject(409, 'Adjustment exceeds stock bounds or reserved quantity');
      }
      const [updated] = await conn.execute(
        `UPDATE inventory SET quantity_on_hand = ?
         WHERE tenant_id = ? AND store_id = ? AND product_id = ?
           AND quantity_on_hand = ? AND reserved_quantity <= ?`,
        [nextOnHand, ...productKey, stock.quantityOnHand, nextOnHand],
      );
      if (updated.affectedRows !== 1) return reject(409, 'Inventory changed before adjustment');
      const movementType = quantityDelta > 0 ? 'restock' : 'adjustment';
      await conn.execute(
        `INSERT INTO inventory_movements
          (tenant_id, store_id, product_id, actor_user_id, movement_type, quantity_delta, note)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [...productKey, actorId, movementType, quantityDelta, note],
      );
      const [[movementRow]] = await conn.execute(
        `SELECT ${movementFields} FROM inventory_movements im
         WHERE im.tenant_id = ? AND im.store_id = ? AND im.product_id = ? AND im.id = LAST_INSERT_ID()`,
        productKey,
      );
      const movement = movementResponse(movementRow, productId);
      await audit(conn, scope, productId, 'inventory_adjusted', {
        movementId: movement.id, quantityDelta, beforeOnHand: stock.quantityOnHand, afterOnHand: nextOnHand,
      });
      const body = { inventory: inventoryBalance({ ...stock, quantityOnHand: nextOnHand }), movement };
      try {
        await conn.execute(
          `INSERT INTO inventory_adjustment_requests
            (tenant_id, store_id, actor_user_id, idempotency_key, product_id, request_fingerprint, response_body)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [...requestKey, productId, fingerprint, JSON.stringify(body)],
        );
      } catch (error) {
        const message = error.sqlMessage ?? error.message;
        if (error.code === 'ER_DUP_ENTRY'
          && /\bfor key ['`](?:\w+\.)?inventory_adjustment_requests\.PRIMARY['`]$/i.test(message)) {
          return { rollback: true, keyConflict: true };
        }
        throw error;
      }
      return { status: 201, body };
    }

    let outcome = await transact(req, (conn, scope) => adjust(conn, scope));
    if (outcome.keyConflict) {
      // Recovery only runs after the losing attempt's rollback succeeded.
      outcome = await transact(req, (conn, scope) => adjust(conn, scope, true));
    }
    if (outcome.error) return fail(res, outcome.status, outcome.error);
    res.status(outcome.status).json(outcome.body);
  });
}
