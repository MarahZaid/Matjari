import express from 'express';
import { registerMerchant } from './merchant.js';
import { createMonitoring, instrumentDatabase, registerMonitoring } from './monitoring.js';
import { publicEventRecorder } from './events.js';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { registerAnalytics } from './analytics.js';
import { registerAdmin } from './admin.js';
import { withTransaction } from './transaction.js';
import { lockTenantMembership } from './tenant-lock.js';
import { registerStoreManagement } from './store-management.js';
import { registerProductCategories } from './product-categories.js';
import { registerProducts } from './products.js';
import { registerPublicCatalogue } from './public-catalogue.js';
import { registerStoreDirectory, storesWithCategories, categorySchemaAbsent, validCategoryId } from './store-directory.js';
import { registerCustomers } from './customers.js';
import { registerCustomerAddresses } from './customer-addresses.js';
import { registerCart } from './cart.js';
import { randomUUID } from 'node:crypto';
import { registerCheckout } from './checkout.js';
import { registerOrders } from './orders.js';
const id = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const fail = (res, status, message) => res.status(status).json({ error: message });
const fields = 's.id, s.tenant_id AS tenantId, s.name, s.slug, s.description, s.currency, s.status, s.created_at AS createdAt';

export function createApp({ db, jwtSecret, corsOrigin = false, productSearch = null, searchOutbox = Boolean(productSearch), logError = console.error, redis = null, monitoring = createMonitoring({redis}), publicEventsEnabled = true, onSearch = null }) {
  if (!jwtSecret || jwtSecret.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters');
  const app = express();
  db = instrumentDatabase(db, monitoring);
  const recordPublicEvent = publicEventsEnabled ? publicEventRecorder(db,logError) : null;
  app.use(monitoring.middleware);
  app.use((req,res,next)=>{ res.set('Cache-Control','no-store'); next(); });
  app.use(cors({ origin: corsOrigin }));
  app.use(express.json({ limit: '16kb' }));
  // Separate bounded per-IP windows; multiple instances need a shared edge limit.
  function attemptLimiter(action) {
    const attempts = new Map(), windowMs = 15 * 60 * 1000;
    return (req, res, next) => {
      const now = Date.now(), key = req.ip || req.socket.remoteAddress || 'unknown';
      for (const [address, entry] of attempts) if (entry.reset <= now) attempts.delete(address);
      let entry = attempts.get(key);
      if (!entry) {
        if (attempts.size >= 10000) { res.set('Retry-After', String(windowMs / 1000)); return fail(res, 429, `Too many ${action} attempts. Please try again later.`); }
        entry = { count: 0, reset: now + windowMs }; attempts.set(key, entry);
      }
      if (++entry.count > 5) { res.set('Retry-After', String(Math.ceil((entry.reset - now) / 1000))); return fail(res, 429, `Too many ${action} attempts. Please try again later.`); }
      next();
    };
  }
  app.post('/api/auth/register', attemptLimiter('registration'), async (req, res) => {
    const { fullName, email, password, passwordConfirmation } = req.body || {};
    if (typeof fullName !== 'string' || !fullName.trim() || [...fullName.trim()].length > 160 || typeof email !== 'string' || email.trim().length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || typeof password !== 'string' || Buffer.byteLength(password, 'utf8') < 12 || Buffer.byteLength(password, 'utf8') > 72 || password !== passwordConfirmation) return fail(res, 400, 'Enter a name, valid email, and matching password of 12–72 UTF-8 bytes.');
    const hash = await bcrypt.hash(password, 12);
    try {
      await db.execute("INSERT INTO users (full_name, email, password_hash, platform_role, status) VALUES (?, ?, ?, 'customer', 'active')", [fullName.trim(), email.trim().toLowerCase(), hash]);
      res.status(201).json({ message: 'Account created. You can now sign in.' });
    } catch (e) { if (e.code === 'ER_DUP_ENTRY') return fail(res, 409, 'An account with this email already exists.'); throw e; }
  });
  app.post('/api/auth/login', attemptLimiter('login'), async (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || email.length > 254 || typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 72) return fail(res, 400, 'Email and password are required');
    const [rows] = await db.execute('SELECT id, full_name AS fullName, email, password_hash AS passwordHash, platform_role AS platformRole, status FROM users WHERE email = ?', [email.trim()]);
    const user = rows[0];
    if (!user || user.status !== 'active' || !/^\$2[aby]\$/.test(user.passwordHash) || !await bcrypt.compare(password, user.passwordHash)) return fail(res, 401, 'Invalid credentials');
    const sessionId = randomUUID();

    const token = jwt.sign({}, jwtSecret, {
      subject: String(user.id),
      expiresIn: '8h',
      algorithm: 'HS256',
      jwtid: sessionId
    });

    if (redis) {
      try {
        await redis.createSession(sessionId, user.id);
      } catch {
        return fail(res, 503, 'Session service unavailable');
      }
    }

    res.json({ token });
  });
  async function auth(req, res, next) {
    try {
      const match = /^Bearer (\S+)$/.exec(
        req.get('authorization') || ''
      );

      if (!match) {
        return fail(res, 401, 'Authentication required');
      }

      const payload = jwt.verify(match[1], jwtSecret, {
        algorithms: ['HS256']
      });

      if (!id(payload.sub)) {
        return fail(res, 401, 'Invalid token');
      }

      if (redis) {
        if (typeof payload.jti !== 'string') {
          return fail(res, 401, 'Invalid session');
        }

        try {
          const valid = await redis.validateSession(
            payload.jti,
            payload.sub
          );

          if (!valid) {
            return fail(res, 401, 'Invalid session');
          }

          req.sessionId = payload.jti;

        } catch {
          return fail(res, 503, 'Session service unavailable');
        }
      }

      const [rows] = await db.execute(
        `SELECT id, full_name AS fullName, email,
              platform_role AS platformRole, status
       FROM users WHERE id = ?`,
        [payload.sub]
      );

      if (!rows[0] || rows[0].status !== 'active') {
        return fail(res, 401, 'Invalid token');
      }

      req.user = rows[0];

      next();

    } catch (e) {
      if (
        e.name === 'JsonWebTokenError' ||
        e.name === 'TokenExpiredError' ||
        e.name === 'NotBeforeError'
      ) {
        return fail(res, 401, 'Invalid token');
      }

      next(e);
    }
  }
  const admin = (req, res, next) => req.user.platformRole === 'platform_admin' ? next() : fail(res, 403, 'Forbidden');
  async function membership(req, res, next) {
    if (!id(req.params.tenantId)) return fail(res, 400, 'Invalid tenant ID');
    const [rows] = await db.execute('SELECT m.role, t.status FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.tenant_id = ? AND m.user_id = ?', [req.params.tenantId, req.user.id]);
    if (!rows[0] || rows[0].status !== 'active') return fail(res, 403, 'Active tenant membership required');
    req.membership = rows[0]; next();
  }
  app.post('/api/auth/logout', auth, async (req, res) => {
    if (!redis) {
      return fail(res, 503, 'Session service unavailable');
    }

    try {
      await redis.destroySession(req.sessionId);

      res.status(204).end();

    } catch {
      return fail(res, 503, 'Session service unavailable');
    }
  });
  app.get('/api/auth/me', auth, async (req, res) => {
    const [memberships] = await db.execute('SELECT t.id, t.name, t.slug, t.status, m.role FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ? ORDER BY t.name, t.id', [req.user.id]);
    res.json({ user: req.user, memberships });
  });
  registerStoreDirectory(app, db, recordPublicEvent);
  registerPublicCatalogue(app, db, productSearch, recordPublicEvent, onSearch);
  app.get('/api/stores', async (req, res) => {
    const [rows] = await storesWithCategories(db, `SELECT ${fields} /* category columns */ FROM stores s JOIN tenants t ON t.id = s.tenant_id /* category join */ WHERE s.status = 'active' AND t.status = 'active' ORDER BY s.name, s.id`);
    res.json({ stores: rows });
  });
  const visibleStore = async slug => (await storesWithCategories(db, `SELECT ${fields} /* category columns */ FROM stores s JOIN tenants t ON t.id = s.tenant_id /* category join */ WHERE s.slug = ? AND s.status = 'active' AND t.status = 'active'`, [slug]))[0][0];
  app.get('/api/stores/:slug', async (req, res) => {
    const store = await visibleStore(req.params.slug);
    if (!store) return fail(res, 404, 'Store not found');
    if (req.method === 'GET') await recordPublicEvent?.('page_view', {tenantId:store.tenantId,storeId:store.id});
    res.json({ store });
  });
  // The seller's details inside a product page. The shopper has not visited the store, so no event is recorded.
  app.get('/api/stores/:slug/preview', async (req, res) => {
    const store = await visibleStore(req.params.slug);
    if (!store) return fail(res, 404, 'Store not found');
    const { id, name, slug, description, categoryId, category } = store;
    res.json({ store: { id, name, slug, description, categoryId, category } });
  });
  app.get('/api/tenants/:tenantId/stores', auth, membership, async (req, res) => {
    const [rows] = await storesWithCategories(db, `SELECT ${fields} /* category columns */ FROM stores s /* category join */ WHERE s.tenant_id = ? ORDER BY s.name, s.id`, [req.params.tenantId]);
    res.json({ stores: rows });
  });
  app.post('/api/tenants/:tenantId/stores', auth, membership, async (req, res) => {
    const { name, slug, description = '', currency = 'USD', storeCategoryId = null } = req.body || {};
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 180 || typeof slug !== 'string' || slug.length > 190 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || typeof description !== 'string' || description.length > 65535 || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency) || (storeCategoryId !== null && !validCategoryId(storeCategoryId))) return fail(res, 400, 'Invalid store fields');
    // Recheck the locked user, tenant and membership inside the transaction.
    try {
      const outcome = await withTransaction(db, async conn => {
        const allowed = await lockTenantMembership(conn, req.params.tenantId, req.user.id);
        if (!allowed) return { rollback: true, forbidden: true };
        const [result] = storeCategoryId === null ? await conn.execute('INSERT INTO stores (tenant_id, name, slug, description, currency) VALUES (?, ?, ?, ?, ?)', [req.params.tenantId, name.trim(), slug, description, currency]) : await conn.execute('INSERT INTO stores (tenant_id, name, slug, description, currency, store_category_id) VALUES (?, ?, ?, ?, ?, ?)', [req.params.tenantId, name.trim(), slug, description, currency, storeCategoryId]);
        const storeId = String(result.insertId);
        const [rows] = await conn.execute(`SELECT ${fields} FROM stores s WHERE s.id = ?`, [storeId]);
        await conn.execute('INSERT INTO audit_logs (actor_user_id, tenant_id, entity_type, entity_id, action, details) VALUES (?, ?, ?, ?, ?, ?)', [req.user.id, req.params.tenantId, 'store', storeId, 'store_created', JSON.stringify({})]);
        return { store: rows[0] };
      });
      if (outcome.forbidden) return fail(res, 403, 'Active tenant membership required');
      res.status(201).json(outcome);
    } catch (e) { if (e.code === 'ER_DUP_ENTRY') return fail(res, 409, 'Store slug already exists'); if (e.code === 'ER_NO_REFERENCED_ROW_2') return fail(res, 400, 'Invalid store category'); if (storeCategoryId !== null && categorySchemaAbsent(e)) return fail(res, 503, 'Store categories are not available until the migration is applied'); throw e; }
  });
  const adminSorts = { name: 'name', id: 'id', created: 'created_at', status: 'status' };
  for (const kind of ['tenants', 'stores']) {
    app.get(`/api/admin/${kind}`, auth, admin, async (req, res) => {
      const { search = '', status, plan, tenantId, page, pageSize = '20', sort = 'name', direction = 'asc' } = req.query;
      if (!Object.hasOwn(adminSorts, sort) || !['asc', 'desc'].includes(direction)) return fail(res, 400, 'Invalid sort');
      const order = `ORDER BY ${adminSorts[sort]}${direction === 'desc' ? ' DESC' : ''}${sort === 'id' ? '' : ', id'}`;
      if ((page !== undefined && (typeof page !== 'string' || !/^[1-9]\d{0,5}$/.test(page))) ||
          (req.query.pageSize !== undefined && (typeof pageSize !== 'string' || !/^[1-9]\d{0,2}$/.test(pageSize) || Number(pageSize)>100)))
        return fail(res, 400, 'Invalid pagination');
      if (typeof search !== 'string' || search.length > 180 || (status && !['active', 'suspended'].includes(status)) || (plan && (kind !== 'tenants' || !['starter', 'business', 'enterprise'].includes(plan))) || (tenantId && (kind !== 'stores' || !id(tenantId)))) return fail(res, 400, 'Invalid filters');
      const where = ['name LIKE ?']; const params = [`%${search.replace(/[\\%_]/g, '\\$&')}%`];
      if (status) { where.push('status = ?'); params.push(status); }
      if (plan) { where.push('plan = ?'); params.push(plan); }
      if (tenantId) { where.push('tenant_id = ?'); params.push(tenantId); }
      const columns = kind === 'tenants' ? 'id, name, slug, plan, status, created_at AS createdAt' : 'id, tenant_id AS tenantId, name, slug, description, currency, status, created_at AS createdAt';
      const clause=where.join(' AND ');
      if (page === undefined) {
        const [rows] = await db.execute(`SELECT ${columns} FROM ${kind} WHERE ${clause} ${order}`, params);
        return res.json({ [kind]: rows });
      }
      const [[total]] = await db.execute(`SELECT COUNT(*) AS total FROM ${kind} WHERE ${clause}`,params);
      const [rows] = await db.execute(`SELECT ${columns}${kind === 'stores' ? ', (SELECT t.name FROM tenants t WHERE t.id = stores.tenant_id) AS tenantName' : ''} FROM ${kind} WHERE ${clause} ${order} LIMIT ? OFFSET ?`,
        [...params, Number(pageSize), (Number(page)-1)*Number(pageSize)]);
      res.json({ [kind]: rows,total:Number(total.total),page:Number(page),pageSize:Number(pageSize) });
    });
    app.patch(`/api/admin/${kind}/:id/status`, auth, admin, async (req, res) => {
      const status = req.body?.status;
      if (!id(req.params.id) || !['active', 'suspended'].includes(status)) return fail(res, 400, 'Invalid ID or status');
      const result = await withTransaction(db, async conn => {
        // Match account administration: revocation cannot race this write.
        const [admins] = await conn.execute("SELECT id, status FROM users WHERE platform_role='platform_admin' ORDER BY id FOR UPDATE");
        if (!admins.some(a => String(a.id) === String(req.user.id) && a.status === 'active')) return { rollback: true, forbidden: true };
        // Store writes acquire tenant before store; status changes follow suit.
        let storeTenantId;
        if (kind === 'stores') {
          const [stores] = await conn.execute('SELECT tenant_id AS tenantId FROM stores WHERE id = ?', [req.params.id]);
          if (!stores[0]) return { rollback: true, notFound: true };
          storeTenantId = stores[0].tenantId;
          const [tenants] = await conn.execute('SELECT id FROM tenants WHERE id = ? FOR UPDATE', [storeTenantId]);
          if (!tenants[0]) return { rollback: true, notFound: true };
        }
        const [rows] = await conn.execute(`SELECT id, status${kind === 'stores' ? ', tenant_id AS tenantId' : ''} FROM ${kind} WHERE id = ? FOR UPDATE`, [req.params.id]);
        if (!rows[0]) return { rollback: true, notFound: true };
        const record = rows[0];
        // A concurrent out-of-protocol tenant reassignment must not bypass the lock.
        if (kind === 'stores' && String(record.tenantId) !== String(storeTenantId)) return { rollback: true, conflict: true };
        if (record.status !== status) {
          await conn.execute(`UPDATE ${kind} SET status = ? WHERE id = ?`, [status, req.params.id]);
          await conn.execute('INSERT INTO audit_logs (actor_user_id, tenant_id, entity_type, entity_id, action, details) VALUES (?, ?, ?, ?, ?, ?)', [req.user.id, kind === 'tenants' ? record.id : record.tenantId, kind.slice(0, -1), record.id, 'status_changed', JSON.stringify({ from: record.status, to: status })]);
        }
        return { id: record.id, status };
      });
      if (result.forbidden) return fail(res, 403, 'Active platform admin required');
      if (result.notFound) return fail(res, 404, 'Record not found');
      if (result.conflict) return fail(res, 409, 'Store tenant changed; retry the request');
      res.json(result);
    });
  }
  registerStoreManagement(app, db, auth, membership);
  registerProductCategories(app, db, auth, membership);
  registerProducts(app, db, auth, membership, { searchOutbox });
  registerAdmin(app, db, auth, admin);
  registerAnalytics(app, db, auth, admin);
  registerMerchant(app, db, auth);
  registerMonitoring(app,db,redis,productSearch,auth,admin,monitoring);
  registerCustomers(app, db, auth);
  registerCustomerAddresses(app, db, auth);
  registerCart(app, db, auth, redis);
  registerCheckout(app, db, auth, redis);
  registerOrders(app, db, auth);
  app.use((err, req, res, next) => {
    logError(err); if (res.headersSent) return next(err);
    // Lock wait timeout, or a deadlock that outlasted the retries. The transaction was rolled back, so the client may retry.
    if (err.errno === 1205 || err.errno === 1213) { res.set('Retry-After', '1'); return fail(res, 503, 'The service is busy. Please try again.'); }
    fail(res, err.type === 'entity.parse.failed' ? 400 : err.type === 'entity.too.large' ? 413 : 500, err.type === 'entity.parse.failed' ? 'Invalid JSON' : err.type === 'entity.too.large' ? 'Request too large' : 'Internal server error');
  });
  return app;
}
