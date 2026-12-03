import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const id = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const fail = (res, status, message) => res.status(status).json({ error: message });
const fields = 's.id, s.tenant_id AS tenantId, s.name, s.slug, s.description, s.currency, s.status, s.created_at AS createdAt';

export function createApp({ db, jwtSecret, corsOrigin = false }) {
  if (!jwtSecret || jwtSecret.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters');
  const app = express();
  app.use(cors({ origin: corsOrigin }));
  app.use(express.json({ limit: '16kb' }));
  app.get('/api/health', (req, res) => res.json({ success: true, message: 'Matjari API is running!' }));
  app.post('/api/auth/login', async (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || email.length > 254 || typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 72) return fail(res, 400, 'Email and password are required');
    const [rows] = await db.execute('SELECT id, full_name AS fullName, email, password_hash AS passwordHash, platform_role AS platformRole, status FROM users WHERE email = ?', [email.trim()]);
    const user = rows[0];
    if (!user || user.status !== 'active' || !/^\$2[aby]\$/.test(user.passwordHash) || !await bcrypt.compare(password, user.passwordHash)) return fail(res, 401, 'Invalid credentials');
    const token = jwt.sign({}, jwtSecret, { subject: String(user.id), expiresIn: '8h', algorithm: 'HS256' });
    res.json({ token });
  });
  async function auth(req, res, next) {
    try {
      const match = /^Bearer (\S+)$/.exec(req.get('authorization') || '');
      if (!match) return fail(res, 401, 'Authentication required');
      const payload = jwt.verify(match[1], jwtSecret, { algorithms: ['HS256'] });
      if (!id(payload.sub)) return fail(res, 401, 'Invalid token');
      const [rows] = await db.execute('SELECT id, full_name AS fullName, email, platform_role AS platformRole, status FROM users WHERE id = ?', [payload.sub]);
      if (!rows[0] || rows[0].status !== 'active') return fail(res, 401, 'Invalid token');
      req.user = rows[0]; next();
    } catch (e) { if (e.name === 'JsonWebTokenError' || e.name === 'TokenExpiredError' || e.name === 'NotBeforeError') return fail(res, 401, 'Invalid token'); next(e); }
  }
  const admin = (req, res, next) => req.user.platformRole === 'platform_admin' ? next() : fail(res, 403, 'Forbidden');
  async function membership(req, res, next) {
    if (!id(req.params.tenantId)) return fail(res, 400, 'Invalid tenant ID');
    const [rows] = await db.execute('SELECT m.role, t.status FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.tenant_id = ? AND m.user_id = ?', [req.params.tenantId, req.user.id]);
    if (!rows[0] || rows[0].status !== 'active') return fail(res, 403, 'Active tenant membership required');
    req.membership = rows[0]; next();
  }
  app.get('/api/auth/me', auth, async (req, res) => {
    const [memberships] = await db.execute('SELECT t.id, t.name, t.slug, t.status, m.role FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ? ORDER BY t.name, t.id', [req.user.id]);
    res.json({ user: req.user, memberships });
  });
  app.get('/api/stores', async (req, res) => {
    const [rows] = await db.execute(`SELECT ${fields} FROM stores s JOIN tenants t ON t.id = s.tenant_id WHERE s.status = 'active' AND t.status = 'active' ORDER BY s.name, s.id`);
    res.json({ stores: rows });
  });
  app.get('/api/stores/:slug', async (req, res) => {
    const [rows] = await db.execute(`SELECT ${fields} FROM stores s JOIN tenants t ON t.id = s.tenant_id WHERE s.slug = ? AND s.status = 'active' AND t.status = 'active'`, [req.params.slug]);
    if (!rows[0]) return fail(res, 404, 'Store not found');
    res.json({ store: rows[0] });
  });
  app.get('/api/tenants/:tenantId/stores', auth, membership, async (req, res) => {
    const [rows] = await db.execute(`SELECT ${fields} FROM stores s WHERE s.tenant_id = ? ORDER BY s.name, s.id`, [req.params.tenantId]);
    res.json({ stores: rows });
  });
  app.post('/api/tenants/:tenantId/stores', auth, membership, async (req, res) => {
    const { name, slug, description = '', currency = 'USD' } = req.body || {};
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 180 || typeof slug !== 'string' || slug.length > 190 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || typeof description !== 'string' || description.length > 65535 || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return fail(res, 400, 'Invalid store fields');
    // Lock the tenant and membership again in the transaction so suspension or membership removal cannot race creation.
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const [members] = await conn.execute('SELECT t.status FROM tenants t JOIN tenant_memberships m ON m.tenant_id = t.id WHERE t.id = ? AND m.user_id = ? FOR UPDATE', [req.params.tenantId, req.user.id]);
      if (!members[0] || members[0].status !== 'active') { await conn.rollback(); return fail(res, 403, 'Active tenant membership required'); }
      const [result] = await conn.execute('INSERT INTO stores (tenant_id, name, slug, description, currency) VALUES (?, ?, ?, ?, ?)', [req.params.tenantId, name.trim(), slug, description, currency]);
      const [rows] = await conn.execute(`SELECT ${fields} FROM stores s WHERE s.id = ?`, [String(result.insertId)]);
      await conn.commit(); res.status(201).json({ store: rows[0] });
    } catch (e) { await conn.rollback(); if (e.code === 'ER_DUP_ENTRY') return fail(res, 409, 'Store slug already exists'); throw e; } finally { conn.release(); }
  });
  for (const kind of ['tenants', 'stores']) {
    app.get(`/api/admin/${kind}`, auth, admin, async (req, res) => {
      const { search = '', status, plan, tenantId } = req.query;
      if (typeof search !== 'string' || search.length > 180 || (status && !['active','suspended'].includes(status)) || (plan && (kind !== 'tenants' || !['starter','business','enterprise'].includes(plan))) || (tenantId && (kind !== 'stores' || !id(tenantId)))) return fail(res, 400, 'Invalid filters');
      const where = ['name LIKE ?']; const params = [`%${search.replace(/[\\%_]/g, '\\$&')}%`];
      if (status) { where.push('status = ?'); params.push(status); }
      if (plan) { where.push('plan = ?'); params.push(plan); }
      if (tenantId) { where.push('tenant_id = ?'); params.push(tenantId); }
      const columns = kind === 'tenants' ? 'id, name, slug, plan, status, created_at AS createdAt' : 'id, tenant_id AS tenantId, name, slug, description, currency, status, created_at AS createdAt';
      const [rows] = await db.execute(`SELECT ${columns} FROM ${kind} WHERE ${where.join(' AND ')} ORDER BY name, id`, params);
      res.json({ [kind]: rows });
    });
    app.patch(`/api/admin/${kind}/:id/status`, auth, admin, async (req, res) => {
      const status = req.body?.status;
      if (!id(req.params.id) || !['active','suspended'].includes(status)) return fail(res, 400, 'Invalid ID or status');
      const conn = await db.getConnection();
      try {
        await conn.beginTransaction();
        const [rows] = await conn.execute(`SELECT id, status${kind === 'stores' ? ', tenant_id AS tenantId' : ''} FROM ${kind} WHERE id = ? FOR UPDATE`, [req.params.id]);
        if (!rows[0]) { await conn.rollback(); return fail(res, 404, 'Record not found'); }
        const record = rows[0];
        if (record.status !== status) {
          await conn.execute(`UPDATE ${kind} SET status = ? WHERE id = ?`, [status, req.params.id]);
          await conn.execute('INSERT INTO audit_logs (actor_user_id, tenant_id, entity_type, entity_id, action, details) VALUES (?, ?, ?, ?, ?, ?)', [req.user.id, kind === 'tenants' ? record.id : record.tenantId, kind.slice(0, -1), record.id, 'status_changed', JSON.stringify({ from: record.status, to: status })]);
        }
        await conn.commit(); res.json({ id: record.id, status });
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    });
  }
  app.use((err, req, res, next) => { console.error(err); if (res.headersSent) return next(err); fail(res, err.type === 'entity.parse.failed' ? 400 : 500, err.type === 'entity.parse.failed' ? 'Invalid JSON' : 'Internal server error'); });
  return app;
}
