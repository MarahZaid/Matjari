import { projectProduct } from './search/projection.js';
import { lockTenantMembership } from './tenant-lock.js';
import { withTransaction } from './transaction.js';
import { registerProductMedia } from './product-media.js';
import { merchantImage, primaryImageColumn } from './product-image.js';
import { inventoryBalance, inventoryFor, registerInventory } from './inventory.js';

const storePath = '/api/tenants/:tenantId/stores/:storeId';
const path = `${storePath}/products`;
const validId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)
  && BigInt(value) <= 18446744073709551615n;
const validCurrency = value => typeof value === 'string' && /^[A-Z]{3}$/.test(value);
const fail = (res, status, error) => res.status(status).json({ error });
const reject = (status, error) => ({ rollback: true, status, error });
const scopeWhere = 'tenant_id = ? AND store_id = ? AND id = ?';
const fields = `CAST(p.id AS CHAR) AS id, CAST(p.category_id AS CHAR) AS categoryId,
  p.sku, p.name, p.description, CAST(p.price AS CHAR) AS price, p.currency, p.active`;
const stockFields = 'i.quantity_on_hand AS quantityOnHand, i.reserved_quantity AS reservedQuantity';
const inventoryJoin = 'LEFT JOIN inventory i ON i.tenant_id = p.tenant_id AND i.store_id = p.store_id AND i.product_id = p.id';
const editable = ['name', 'sku', 'description', 'price', 'categoryId', 'active'];

function input(body, creating) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  const allowed = creating ? [...editable, 'initialQuantity', 'currency'] : [...editable, 'currency'];
  if (!keys.length || keys.some(key => !allowed.includes(key))) return null;
  if (creating && ['name', 'sku', 'price'].some(key => !Object.hasOwn(body, key))) return null;
  if (!creating && !keys.some(key => editable.includes(key))) return null;

  const values = {};
  for (const key of keys) {
    const value = body[key];
    switch (key) {
      case 'name': {
        const name = typeof value === 'string' ? value.trim() : '';
        if (!name || [...name].length > 220 || /\p{Surrogate}/u.test(name)) return null;
        values.name = name;
        break;
      }
      case 'sku':
        if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) return null;
        values.sku = value.toUpperCase();
        break;
      case 'description':
        if (value !== null && (typeof value !== 'string' || /\p{Surrogate}/u.test(value)
          || Buffer.byteLength(value, 'utf8') > 65535)) return null;
        values.description = value;
        break;
      case 'price': {
        if (typeof value !== 'string' || !/^\d{1,11}(?:\.\d{1,2})?$/.test(value)) return null;
        const [whole, fraction = ''] = value.split('.');
        values.price = `${whole.replace(/^0+(?=\d)/, '')}.${fraction.padEnd(2, '0')}`;
        break;
      }
      case 'categoryId':
        if (value !== null && !validId(value)) return null;
        values.categoryId = value;
        break;
      case 'active':
        if (typeof value !== 'boolean') return null;
        values.active = value;
        break;
      case 'currency':
        if (!validCurrency(value)) return null;
        values.currency = value;
        break;
      case 'initialQuantity':
        if (!Number.isInteger(value) || value < 0 || value > 4294967295) return null;
        values.initialQuantity = value;
        break;
    }
  }
  return values;
}

function response(row, tenantId, storeId) {
  const { id, categoryId, sku, name, description, price, currency, active } = row;
  return {
    id, tenantId, storeId, categoryId, sku, name, description, price, currency, active: Boolean(active),
    inventory: inventoryBalance(row),
  };
}

function productConflict(error, deleting = false) {
  const message = error.sqlMessage ?? error.message;
  if (error.code === 'ER_DUP_ENTRY' && /\buq_products_store_sku['`]/i.test(message)) {
    return reject(409, 'SKU already exists in this store');
  }
  if (error.code === 'ER_NO_REFERENCED_ROW_2' && /\bCONSTRAINT `fk_products_category` FOREIGN KEY\b/i.test(message)) {
    return reject(400, 'Invalid product category');
  }
  if (deleting && error.code === 'ER_ROW_IS_REFERENCED_2'
      && /\bCONSTRAINT `fk_(?:cart_items|order_items|movements|inventory)_product` FOREIGN KEY\b/i.test(message)) {
    return reject(409, 'Product has protected references or stock history');
  }
  throw error;
}

async function audit(conn, scope, productId, action, details = {}) {
  await conn.execute(
    'INSERT INTO audit_logs (actor_user_id, tenant_id, entity_type, entity_id, action, details) VALUES (?, ?, ?, ?, ?, ?)',
    [scope.actorId, scope.tenantId, 'product', productId, action, JSON.stringify({ storeId: scope.storeId, ...details })],
  );
}

async function validateCategory(conn, scope, categoryId) {
  if (categoryId == null) return true;
  const [rows] = await conn.execute(`SELECT id FROM categories WHERE ${scopeWhere} FOR SHARE`,
    [scope.tenantId, scope.storeId, categoryId]);
  return rows.length > 0;
}

async function deleteProduct(conn, scope, _store, product, searchOutbox) {
  const key = [scope.tenantId, scope.storeId, product.id];
  const stock = await inventoryFor(conn, key, true);
  if (!stock) return reject(409, 'Product inventory is missing');
  if (stock.quantityOnHand !== 0 || stock.reservedQuantity !== 0) {
    return reject(409, 'Product inventory must be empty and unreserved');
  }

  // Fixed table list. Current reads and the final restrictive FKs protect the
  // check from stale snapshots and concurrent business references.
  for (const table of ['inventory_movements', 'order_items', 'cart_items']) {
    const [refs] = await conn.execute(`SELECT id FROM ${table}
      WHERE tenant_id = ? AND store_id = ? AND product_id = ? LIMIT 1 FOR UPDATE`, key);
    if (refs.length) return reject(409, 'Product has protected references or stock history');
  }

  if (searchOutbox) await projectProduct(conn, scope, product.id, true);
  await conn.execute('DELETE FROM inventory WHERE tenant_id = ? AND store_id = ? AND product_id = ?', key);
  try {
    await conn.execute(`DELETE FROM products WHERE ${scopeWhere}`, key);
  } catch (error) {
    return productConflict(error, true);
  }
  await audit(conn, scope, product.id, 'product_deleted');
  return { status: 204 };
}

export function registerProducts(app, db, auth, membership, { searchOutbox = false } = {}) {
  function validateIds(req, res, next) {
    const { tenantId, storeId, productId } = req.params;
    if (!validId(tenantId) || !validId(storeId) || (productId !== undefined && !validId(productId))) {
      return fail(res, 400, 'Invalid tenant, store, or product ID');
    }
    next();
  }

  const authorize = [auth, validateIds, membership];

  async function read(req, res) {
    const { tenantId, storeId, productId } = req.params;
    const { cursor, limit = '20', active, categoryId } = req.query;
    if (productId === undefined && (
      Object.keys(req.query).some(key => !['cursor', 'limit', 'active', 'categoryId'].includes(key))
      || typeof limit !== 'string' || !/^(?:[1-9]\d?|100)$/.test(limit)
      || (cursor !== undefined && !validId(cursor))
      || (active !== undefined && !['true', 'false'].includes(active))
      || (categoryId !== undefined && categoryId !== 'none' && !validId(categoryId))
    )) return fail(res, 400, 'Invalid product filters or cursor');

    const conditions = [];
    const params = [storeId];
    if (productId !== undefined) {
      conditions.push('p.id = CAST(? AS UNSIGNED)');
      params.push(productId);
    } else {
      if (cursor !== undefined) {
        conditions.push('p.id > CAST(? AS UNSIGNED)');
        params.push(cursor);
      }
      if (active !== undefined) {
        conditions.push('p.active = ?');
        params.push(active === 'true' ? 1 : 0);
      }
      if (categoryId === 'none') {
        conditions.push('p.category_id IS NULL');
      } else if (categoryId !== undefined) {
        conditions.push('p.category_id = CAST(? AS UNSIGNED)');
        params.push(categoryId);
      }
    }
    params.push(tenantId, req.user.id, productId === undefined ? Number(limit) + 1 : 1);

    const [rows] = await db.execute(
      `SELECT s.id AS scopedStoreId, ${fields}, ${stockFields}${productId === undefined ? `, s.status AS storeStatus, ${primaryImageColumn('p')}` : ''}
       FROM tenant_memberships m
       JOIN tenants t ON t.id = m.tenant_id AND t.status = 'active'
       JOIN users u ON u.id = m.user_id AND u.status = 'active'
       LEFT JOIN stores s ON s.tenant_id = m.tenant_id AND s.id = ?
       LEFT JOIN products p ON p.tenant_id = s.tenant_id AND p.store_id = s.id
         ${conditions.length ? `AND ${conditions.join(' AND ')}` : ''}
       ${inventoryJoin}
       WHERE m.tenant_id = ? AND m.user_id = ?
       ORDER BY p.id LIMIT ?`, params,
    );
    if (!rows.length) return fail(res, 403, 'Active tenant membership required');
    if (rows[0].scopedStoreId === null) return fail(res, 404, 'Store not found');
    if (productId !== undefined) {
      if (rows[0].id === null) return fail(res, 404, 'Product not found');
      return res.json({ product: response(rows[0], tenantId, storeId) });
    }

    const page = rows.filter(row => row.id !== null);
    const hasMore = page.length > Number(limit);
    if (hasMore) page.pop();
    res.json({
      products: page.map(row => ({ ...response(row, tenantId, storeId), primaryImage: merchantImage(row, tenantId, storeId) })),
      nextCursor: hasMore ? page.at(-1).id : null,
    });
  }

  function transact(req, operation) {
    const { tenantId, storeId, productId } = req.params;
    const scope = { tenantId, storeId, actorId: req.user.id };
    return withTransaction(db, async conn => {
      if (!await lockTenantMembership(conn, tenantId, scope.actorId)) {
        return reject(403, 'Active tenant membership required');
      }
      const [[store]] = await conn.execute('SELECT currency FROM stores WHERE tenant_id = ? AND id = ? FOR UPDATE',
        [tenantId, storeId]);
      if (!store) return reject(404, 'Store not found');

      let product;
      if (productId !== undefined) {
        [[product]] = await conn.execute(`SELECT ${fields} FROM products p WHERE ${scopeWhere} FOR UPDATE`,
          [tenantId, storeId, productId]);
        if (!product) return reject(404, 'Product not found');
      }
      return operation(conn, scope, store, product);
    });
  }

  async function mutate(req, res, operation) {
    const outcome = await transact(req, operation);
    if (outcome.error) return fail(res, outcome.status, outcome.error);
    if (outcome.status === 204) return res.status(204).end();
    res.status(outcome.status).json(outcome.body ?? { product: outcome.product });
  }

  app.get(path, ...authorize, read);
  app.get(`${path}/:productId`, ...authorize, read);

  app.post(path, ...authorize, (req, res) => {
    const values = input(req.body, true);
    if (!values) return fail(res, 400, 'Invalid product fields');
    return mutate(req, res, async (conn, scope, store) => {
      const { name, sku, price, categoryId = null, description = null, active = false, initialQuantity = 0 } = values;
      const { tenantId, storeId } = scope;
      const { currency } = store;
      if (!validCurrency(currency)) return reject(409, 'Store currency is invalid');
      if (values.currency !== undefined && values.currency !== currency) {
        return reject(400, 'Currency must match the store currency');
      }
      if (!await validateCategory(conn, scope, categoryId)) return reject(400, 'Invalid product category');

      try {
        await conn.execute(`INSERT INTO products (tenant_id, store_id, category_id, sku, name, description, price, currency, active)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [tenantId, storeId, categoryId, sku, name, description, price, currency, active ? 1 : 0]);
      } catch (error) {
        return productConflict(error);
      }
      const [[{ id }]] = await conn.execute('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
      await conn.execute(`INSERT INTO inventory (tenant_id, store_id, product_id, quantity_on_hand, reserved_quantity)
        VALUES (?, ?, ?, ?, 0)`, [tenantId, storeId, id, initialQuantity]);
      if (initialQuantity > 0) {
        await conn.execute(`INSERT INTO inventory_movements
          (tenant_id, store_id, product_id, actor_user_id, movement_type, quantity_delta, note)
          VALUES (?, ?, ?, ?, 'restock', ?, 'Initial stock')`, [tenantId, storeId, id, scope.actorId, initialQuantity]);
      }
      await audit(conn, scope, id, 'product_created', { initialQuantity });
      if (searchOutbox && active) await projectProduct(conn, scope, id);
      const row = { id, categoryId, sku, name, description, price, currency, active,
        quantityOnHand: initialQuantity, reservedQuantity: 0 };
      return { status: 201, product: response(row, tenantId, storeId) };
    });
  });

  app.patch(`${path}/:productId`, ...authorize, (req, res) => {
    const values = input(req.body, false);
    if (!values) return fail(res, 400, 'Invalid product fields');
    return mutate(req, res, async (conn, scope, store, row) => {
      const { tenantId, storeId } = scope;
      const { currency, ...changes } = values;
      const current = { ...row, active: Boolean(row.active) };
      if (currency !== undefined && currency !== store.currency) return reject(400, 'Currency must match the store currency');
      if ((changes.price !== undefined || currency !== undefined)
          && (!validCurrency(store.currency) || current.currency !== store.currency)) {
        return reject(409, 'Stored product currency differs from the store currency');
      }
      const changedFields = Object.keys(changes).filter(key => changes[key] !== current[key]);
      const product = { ...current, ...changes };
      if (changedFields.includes('categoryId') && !await validateCategory(conn, scope, product.categoryId)) {
        return reject(400, 'Invalid product category');
      }
      if (changedFields.length) {
        try {
          await conn.execute(`UPDATE products SET category_id = ?, sku = ?, name = ?, description = ?, price = ?, active = ?
            WHERE ${scopeWhere}`, [product.categoryId, product.sku, product.name, product.description, product.price,
            product.active ? 1 : 0, tenantId, storeId, current.id]);
        } catch (error) {
          return productConflict(error);
        }
        await audit(conn, scope, current.id, 'product_updated', { changedFields });
        if (searchOutbox && (changedFields.includes('active') || (product.active
          && changedFields.some(field => ['categoryId', 'name', 'description', 'price'].includes(field))))) {
          await projectProduct(conn, scope, current.id, !product.active);
        }
      }
      const stock = await inventoryFor(conn, [tenantId, storeId, current.id]);
      return { status: 200, product: response({ ...product, ...stock }, tenantId, storeId) };
    });
  });

  app.delete(`${path}/:productId`, ...authorize, (req, res) => mutate(req, res, (conn, scope, store, product) => deleteProduct(conn, scope, store, product, searchOutbox)));
  registerProductMedia(app, db, { productPath: `${path}/:productId`, authorize, validId, mutate, audit });
  registerInventory(app, db, { storePath, productPath: `${path}/:productId`, authorize, validId, transact, audit });
}
