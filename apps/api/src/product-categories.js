import { randomUUID } from 'node:crypto';
import { lockTenantMembership } from './tenant-lock.js';
import { withTransaction } from './transaction.js';

const path = '/api/tenants/:tenantId/stores/:storeId/categories';
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const maxSlugLength = 140;
const fallbackAttempts = 3;

const validId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)
  && BigInt(value) <= 18446744073709551615n;
const fail = (res, status, error) => res.status(status).json({ error });
const reject = (status, error) => ({ rollback: true, status, error });

function validateIds(req, res, next) {
  const { tenantId, storeId, categoryId } = req.params;
  if (!validId(tenantId) || !validId(storeId) || (categoryId !== undefined && !validId(categoryId))) {
    return fail(res, 400, 'Invalid tenant, store, or category ID');
  }
  next();
}

function categoryInput(body, creating) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (!keys.length || keys.some(key => key !== 'name' && key !== 'slug')) return null;

  const values = {};
  if (creating || Object.hasOwn(body, 'name')) {
    if (typeof body.name !== 'string') return null;
    const name = body.name.trim();
    // Count Unicode code points like MySQL utf8mb4 CHAR_LENGTH and reject lone surrogates.
    if (!name || [...name].length > 120 || /\p{Surrogate}/u.test(name)) return null;
    values.name = name;
  }
  if (Object.hasOwn(body, 'slug')) {
    if (typeof body.slug !== 'string' || body.slug.length > maxSlugLength || !slugPattern.test(body.slug)) return null;
    values.slug = body.slug;
  }
  return values;
}

function slugFromName(name) {
  return name.normalize('NFKD').replace(/\p{Mark}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    .slice(0, maxSlugLength).replace(/-$/, '');
}

function categoryResponse(id, tenantId, storeId, name, slug) {
  return { id: String(id), tenantId, storeId, name, slug };
}

function audit(conn, { actorId, tenantId, storeId }, categoryId, action, details = {}) {
  return conn.execute(
    'INSERT INTO audit_logs (actor_user_id, tenant_id, entity_type, entity_id, action, details) VALUES (?, ?, ?, ?, ?, ?)',
    [actorId, tenantId, 'product_category', categoryId, action, JSON.stringify({ storeId, ...details })],
  );
}

async function insertCategory(conn, scope, { name, slug }) {
  const { tenantId, storeId } = scope;
  const requestedSlug = slug ?? slugFromName(name);
  const attempts = requestedSlug ? 1 : fallbackAttempts;

  for (let attempt = 0; attempt < attempts; attempt++) {
    const candidate = requestedSlug || `category-${randomUUID().replaceAll('-', '')}`;
    try {
      await conn.execute(
        'INSERT INTO categories (tenant_id, store_id, name, slug) VALUES (?, ?, ?, ?)',
        [tenantId, storeId, name, candidate],
      );
    } catch (error) {
      if (error.code !== 'ER_DUP_ENTRY') throw error;
      continue;
    }

    // Fetch as text on this connection to preserve the full unsigned ID range.
    const [[{ id }]] = await conn.execute('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
    const category = categoryResponse(id, tenantId, storeId, name, candidate);
    await audit(conn, scope, category.id, 'product_category_created');
    return { status: 201, category };
  }

  return reject(409, 'Category slug already exists in this store');
}

export function registerProductCategories(app, db, auth, membership) {
  const authorize = [auth, validateIds, membership];

  async function mutate(req, res, operation) {
    const { tenantId, storeId, categoryId } = req.params;
    const scope = { tenantId, storeId, actorId: req.user.id };
    const outcome = await withTransaction(db, async conn => {
      if (!await lockTenantMembership(conn, tenantId, scope.actorId)) {
        return reject(403, 'Active tenant membership required');
      }

      const [stores] = await conn.execute(
        'SELECT id FROM stores WHERE tenant_id = ? AND id = ? FOR UPDATE',
        [tenantId, storeId],
      );
      if (!stores.length) return reject(404, 'Store not found');

      let current;
      if (categoryId !== undefined) {
        const [categories] = await conn.execute(
          'SELECT name, slug FROM categories WHERE tenant_id = ? AND store_id = ? AND id = ? FOR UPDATE',
          [tenantId, storeId, categoryId],
        );
        current = categories[0];
        if (!current) return reject(404, 'Category not found');
      }

      return operation(conn, scope, current);
    });

    if (outcome.error) return fail(res, outcome.status, outcome.error);
    if (outcome.status === 204) return res.status(204).end();
    res.status(outcome.status).json({ category: outcome.category });
  }

  app.get(path, ...authorize, async (req, res) => {
    const { tenantId, storeId } = req.params;
    // The membership-led query distinguishes revoked access, a missing store,
    // and an empty category list from the same database snapshot.
    const [rows] = await db.execute(
      `SELECT s.id AS scopedStoreId, CAST(c.id AS CHAR) AS id, c.name, c.slug
       FROM tenant_memberships m
       JOIN tenants t ON t.id = m.tenant_id AND t.status = 'active'
       JOIN users u ON u.id = m.user_id AND u.status = 'active'
       LEFT JOIN stores s ON s.tenant_id = m.tenant_id AND s.id = ?
       LEFT JOIN categories c ON c.tenant_id = s.tenant_id AND c.store_id = s.id
       WHERE m.tenant_id = ? AND m.user_id = ?
       ORDER BY c.name, c.id`,
      [storeId, tenantId, req.user.id],
    );
    if (!rows.length) return fail(res, 403, 'Active tenant membership required');
    if (rows[0].scopedStoreId === null) return fail(res, 404, 'Store not found');
    res.json({
      categories: rows.filter(row => row.id !== null)
        .map(row => categoryResponse(row.id, tenantId, storeId, row.name, row.slug)),
    });
  });

  app.post(path, ...authorize, async (req, res) => {
    const values = categoryInput(req.body, true);
    if (!values) return fail(res, 400, 'Invalid category fields');
    return mutate(req, res, (conn, scope) => insertCategory(conn, scope, values));
  });

  app.patch(`${path}/:categoryId`, ...authorize, async (req, res) => {
    const values = categoryInput(req.body, false);
    if (!values) return fail(res, 400, 'Invalid category fields');
    const { tenantId, storeId, categoryId } = req.params;

    return mutate(req, res, async (conn, scope, current) => {
      const { name, slug } = { ...current, ...values };
      const changedFields = Object.keys(values).filter(field => values[field] !== current[field]);
      if (changedFields.length) {
        try {
          await conn.execute(
            'UPDATE categories SET name = ?, slug = ? WHERE tenant_id = ? AND store_id = ? AND id = ?',
            [name, slug, tenantId, storeId, categoryId],
          );
        } catch (error) {
          if (error.code === 'ER_DUP_ENTRY') return reject(409, 'Category slug already exists in this store');
          throw error;
        }
        await audit(conn, scope, categoryId, 'product_category_updated', { changedFields });
      }

      return { status: 200, category: categoryResponse(categoryId, tenantId, storeId, name, slug) };
    });
  });

  app.delete(`${path}/:categoryId`, ...authorize, (req, res) => {
    const { tenantId, storeId, categoryId } = req.params;
    return mutate(req, res, async (conn, scope) => {
      try {
        await conn.execute(
          'DELETE FROM categories WHERE tenant_id = ? AND store_id = ? AND id = ?',
          [tenantId, storeId, categoryId],
        );
      } catch (error) {
        if (error.code === 'ER_ROW_IS_REFERENCED_2'
          && /\bCONSTRAINT `fk_products_category` FOREIGN KEY\b/i.test(error.sqlMessage ?? error.message)) {
          return reject(409, 'Category is referenced by a product. Inactive products also prevent deletion.');
        }
        // Legacy InnoDB FK errors can omit the blocking constraint name.
        if (error.code === 'ER_ROW_IS_REFERENCED') {
          const [references] = await conn.execute(
            'SELECT id FROM products WHERE tenant_id = ? AND store_id = ? AND category_id = ? LIMIT 1 FOR SHARE',
            [tenantId, storeId, categoryId],
          );
          if (references.length) {
            return reject(409, 'Category is referenced by a product. Inactive products also prevent deletion.');
          }
        }
        throw error;
      }
      await audit(conn, scope, categoryId, 'product_category_deleted');
      return { status: 204 };
    });
  });
}
