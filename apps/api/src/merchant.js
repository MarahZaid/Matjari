import { randomUUID } from 'node:crypto';
import { orderTotals, orderTotalsReady, productSales } from './order-totals.js';
import { withTransaction } from './transaction.js';

const validId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 18446744073709551615n;
const date = value => typeof value === 'string' && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const day = 86400000;
const calendar = ms => new Date(ms).toISOString().slice(0, 10);
const fail = (res, status, error) => res.status(status).json({ error });
const reject = (status, error) => ({ rollback: true, status, error });
const name = value => typeof value === 'string' && value.trim().length > 0 && [...value.trim()].length <= 180 && !/\p{Surrogate}/u.test(value);
const slug = value => typeof value === 'string' && value.length <= 190 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const count = (rows, keys) => rows.map(row => ({ ...row, ...Object.fromEntries(keys.map(key => [key, Number(row[key])])) }));

export function salesRange(query, now = Date.now()) {
  if (Object.keys(query).some(key => !['from', 'to'].includes(key)) ||
      Object.values(query).some(value => !date(value))) return null;
  const to = query.to ?? calendar(now);
  const from = query.from ?? calendar(Date.parse(to) - 29 * day);
  const days = (Date.parse(to) - Date.parse(from)) / day + 1;
  return date(from) && days >= 1 && days <= 366 ? { from, to } : null;
}

// The three order figures of the sales report, counted from the orders themselves.
async function salesFromOrders(conn, where, params) {
  const [totals] = await conn.execute(`SELECT o.currency, COUNT(*) AS orders,
    SUM(o.status='cancelled') AS cancelledOrders,
    CAST(SUM(CASE WHEN o.status <> 'cancelled' THEN o.total_amount ELSE 0 END) AS CHAR) AS grossSales,
    CAST(SUM(CASE WHEN o.payment_status='paid' THEN o.total_amount ELSE 0 END) AS CHAR) AS paidSales,
    CAST(CAST(AVG(CASE WHEN o.status <> 'cancelled' THEN o.total_amount END) AS DECIMAL(25,2)) AS CHAR) AS averageOrder
    FROM orders o WHERE ${where} GROUP BY o.currency ORDER BY o.currency`, params);
  const [ordersByStatus] = await conn.execute(`SELECT o.status, COUNT(*) AS count FROM orders o
    WHERE ${where} GROUP BY o.status ORDER BY o.status`, params);
  const [daily] = await conn.execute(`SELECT DATE_FORMAT(o.placed_at,'%Y-%m-%d') AS date, o.currency,
    COUNT(*) AS orders, CAST(SUM(CASE WHEN o.status <> 'cancelled' THEN o.total_amount ELSE 0 END) AS CHAR) AS grossSales
    FROM orders o WHERE ${where} GROUP BY date,o.currency ORDER BY date,o.currency`, params);
  return { totals, ordersByStatus, daily };
}

// The same figures from the daily order totals: a few hundred rows instead of every order.
async function salesFromTotals(conn, source) {
  const sold = "SUM(CASE WHEN status <> 'cancelled' THEN amount ELSE 0 END)";
  const [totals] = await conn.execute(`SELECT currency, SUM(n) AS orders,
    SUM(CASE WHEN status='cancelled' THEN n ELSE 0 END) AS cancelledOrders, CAST(${sold} AS CHAR) AS grossSales,
    CAST(SUM(CASE WHEN payment_status='paid' THEN amount ELSE 0 END) AS CHAR) AS paidSales,
    CAST(CAST(SUM(CASE WHEN status <> 'cancelled' THEN amount END)/SUM(CASE WHEN status <> 'cancelled' THEN n END) AS DECIMAL(25,2)) AS CHAR) AS averageOrder
    FROM (${source.sql}) cells GROUP BY currency ORDER BY currency`, source.params);
  const [ordersByStatus] = await conn.execute(`SELECT status, SUM(n) AS count FROM (${source.sql}) cells GROUP BY position, status ORDER BY position`, source.params);
  const [daily] = await conn.execute(`SELECT DATE_FORMAT(order_date,'%Y-%m-%d') AS date, currency, SUM(n) AS orders, CAST(${sold} AS CHAR) AS grossSales
    FROM (${source.sql}) cells GROUP BY order_date, currency ORDER BY order_date, currency`, source.params);
  return { totals, ordersByStatus, daily };
}

export function registerMerchant(app, db, auth) {
  app.get('/api/tenants/:tenantId/stores/:storeId/analytics/sales', auth, async (req, res) => {
    const { tenantId, storeId } = req.params;
    const range = salesRange(req.query);
    if (!validId(tenantId) || !validId(storeId) || !range) return fail(res, 400, 'Invalid IDs or date range');
    const { from, to } = range;
    // A single read transaction makes membership and all report aggregates share a snapshot
    // under the project's default REPEATABLE READ isolation.
    const result = await withTransaction(db, async conn => {
      const [[member]] = await conn.execute(`SELECT m.role FROM tenant_memberships m
        JOIN tenants t ON t.id=m.tenant_id AND t.status='active'
        JOIN users u ON u.id=m.user_id AND u.status='active'
        WHERE m.tenant_id=CAST(? AS UNSIGNED) AND m.user_id=CAST(? AS UNSIGNED)
          AND m.role IN ('owner','seller')`, [tenantId, req.user.id]);
      if (!member) return reject(403, 'Active tenant membership required');
      const [[store]] = await conn.execute('SELECT id FROM stores WHERE tenant_id=CAST(? AS UNSIGNED) AND id=CAST(? AS UNSIGNED)', [tenantId, storeId]);
      if (!store) return reject(404, 'Store not found');
      const where = `o.tenant_id=CAST(? AS UNSIGNED) AND o.store_id=CAST(? AS UNSIGNED)
        AND o.placed_at >= ?${to === '9999-12-31' ? '' : ' AND o.placed_at < DATE_ADD(?, INTERVAL 1 DAY)'}`;
      const params = [tenantId, storeId, from, ...(to === '9999-12-31' ? [] : [to])];
      const scope = { tenant: tenantId, store: storeId, from, to }, ready = await orderTotalsReady(conn);
      const { totals, ordersByStatus, daily } = ready ? await salesFromTotals(conn, orderTotals(scope)) : await salesFromOrders(conn, where, params);
      const sold = ready ? productSales(scope) : { sql: `SELECT i.product_id, i.currency, SUM(i.quantity) AS n, SUM(i.line_total) AS amount
          FROM orders o JOIN order_items i ON i.tenant_id=o.tenant_id AND i.store_id=o.store_id AND i.order_id=o.id
          WHERE ${where} AND o.status <> 'cancelled'
          GROUP BY i.product_id,i.currency`, params };
      // Rank by units (not by money across unrelated currencies). Current product name avoids
      // splitting one product into several groups when its name changes.
      // Names are joined after the ten rows are chosen; joining first made MySQL start from every
      // product and read the store's whole order history.
      const [topProducts] = await conn.execute(`SELECT CAST(top.product_id AS CHAR) AS productId, p.name, top.currency,
        top.n AS units, CAST(top.amount AS CHAR) AS grossSales
        FROM (${sold.sql} ORDER BY n DESC,product_id,currency LIMIT 10) top
        JOIN products p ON p.tenant_id=CAST(? AS UNSIGNED) AND p.store_id=CAST(? AS UNSIGNED) AND p.id=top.product_id
        ORDER BY top.n DESC,top.product_id,top.currency`, [...sold.params, tenantId, storeId]);
      return { from, to, totals: count(totals, ['orders','cancelledOrders']), ordersByStatus: count(ordersByStatus, ['count']),
        daily: count(daily, ['orders']), topProducts: count(topProducts, ['units']) };
    });
    if (result.error) return fail(res, result.status, result.error);
    res.json(result);
  });

  app.post('/api/merchant/onboarding', auth, async (req, res) => {
    if (req.user.platformRole !== 'customer') return fail(res, 403, 'Customer access required');
    const body = req.body;
    const { businessName, storeName, storeSlug, currency, storeCategoryId = null } = body || {};
    if (!body || Array.isArray(body) || typeof body !== 'object' ||
        Object.keys(body).some(key => !['businessName','storeName','storeSlug','currency','storeCategoryId'].includes(key)) ||
        !name(businessName) || !name(storeName) || !slug(storeSlug) ||
        typeof currency !== 'string' || currency.length !== 3 || !/^[A-Z]{3}$/.test(currency) ||
        (storeCategoryId !== null && !validId(storeCategoryId))) return fail(res, 400, 'Invalid merchant fields');
    // Tenant slugs need not equal store slugs. UUID suffix prevents collisions with existing tenants.
    const tenantSlug = `business-${randomUUID()}`;
    try {
      const result = await withTransaction(db, async conn => {
        const [[user]] = await conn.execute('SELECT status, platform_role FROM users WHERE id=CAST(? AS UNSIGNED) FOR UPDATE', [req.user.id]);
        if (user?.status !== 'active' || user.platform_role !== 'customer') return reject(403, 'Customer access required');
        // Admin membership changes acquire the same user lock. Concurrent onboarding serializes.
        const [[owned]] = await conn.execute("SELECT tenant_id FROM tenant_memberships WHERE user_id=CAST(? AS UNSIGNED) AND role='owner' LIMIT 1 FOR UPDATE", [req.user.id]);
        if (owned) return reject(409, 'You already own a business');
        if (storeCategoryId !== null) {
          const [[category]] = await conn.execute('SELECT id FROM store_categories WHERE id=CAST(? AS UNSIGNED)', [storeCategoryId]);
          if (!category) return reject(400, 'Invalid store category');
        }
        await conn.execute('INSERT INTO tenants (name,slug) VALUES (?,?)', [businessName.trim(),tenantSlug]);
        const [[tenant]] = await conn.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
        await conn.execute("INSERT INTO tenant_memberships (tenant_id,user_id,role) VALUES (?,?,'owner')", [tenant.id,req.user.id]);
        await conn.execute('INSERT INTO stores (tenant_id,name,slug,currency' + (storeCategoryId === null ? ') VALUES (?,?,?,?)' : ',store_category_id) VALUES (?,?,?,?,?)'),
          [tenant.id,storeName.trim(),storeSlug,currency,...(storeCategoryId === null ? [] : [storeCategoryId])]);
        const [[store]] = await conn.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
        for (const [type, entityId, action, details] of [
          ['tenant',tenant.id,'tenant_created',{}],
          ['membership',req.user.id,'membership_changed',{from:null,to:'owner'}],
          ['store',store.id,'store_created',{}]
        ]) await conn.execute('INSERT INTO audit_logs (actor_user_id,tenant_id,entity_type,entity_id,action,details) VALUES (?,?,?,?,?,?)',
          [req.user.id,tenant.id,type,entityId,action,JSON.stringify(details)]);
        return { tenant: { id:tenant.id,name:businessName.trim(),slug:tenantSlug,status:'active',role:'owner' },
          store: { id:store.id,tenantId:tenant.id,name:storeName.trim(),slug:storeSlug,currency,status:'active' } };
      }, { isolation: 'READ COMMITTED' });
      if (result.error) return fail(res,result.status,result.error);
      res.status(201).json(result);
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY' && /uq_stores_slug/i.test(error.sqlMessage ?? error.message)) return fail(res,409,'Store slug already exists');
      if (error.code === 'ER_NO_REFERENCED_ROW_2') return fail(res,400,'Invalid store category');
      if (storeCategoryId !== null && ['ER_NO_SUCH_TABLE','ER_BAD_FIELD_ERROR'].includes(error.code)) return fail(res,503,'Store categories are not available until the migration is applied');
      throw error;
    }
  });
}
