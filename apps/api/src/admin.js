import { withTransaction } from './transaction.js';
const validId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 18446744073709551615n;
const bad = (res, status, error) => res.status(status).json({ error });
const paging = q => {
  if ((q.page !== undefined && !/^[1-9]\d{0,5}$/.test(q.page)) || (q.pageSize !== undefined && !/^[1-9]\d{0,2}$/.test(q.pageSize))) return null;
  const page = Number(q.page || 1), pageSize = Number(q.pageSize || 20);
  return pageSize <= 100 ? { page, pageSize, offset: (page - 1) * pageSize } : null;
};
const escapeLike = s => s.replace(/[\\%_]/g, '\\$&');
const productFields = new Set(['name', 'sku', 'description', 'price', 'categoryId', 'active']);
// Legacy details may contain secrets. Expose only approved values and fields.
function safeDetails(value, entityType, action) {
  try {
    const data = typeof value === 'string' ? JSON.parse(value) : value;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
    if (entityType === 'product_category') {
      if (!['product_category_created', 'product_category_updated', 'product_category_deleted'].includes(action)) return {};
      const safe = {};
      if (validId(data.storeId)) safe.storeId = data.storeId;
      if (action === 'product_category_updated' && Array.isArray(data.changedFields)) {
        const changedFields = [...new Set(data.changedFields.filter(field => field === 'name' || field === 'slug'))];
        if (changedFields.length) safe.changedFields = changedFields;
      }
      return safe;
    }
    if (entityType === 'product') {
      const safe = {};
      if (validId(data.storeId)) safe.storeId = data.storeId;
      if (action === 'product_updated' && Array.isArray(data.changedFields)) {
        const changedFields = [...new Set(data.changedFields.filter(field => productFields.has(field)))];
        if (changedFields.length) safe.changedFields = changedFields;
      }
      const numbers = action === 'inventory_adjusted' ? ['quantityDelta', 'beforeOnHand', 'afterOnHand']
        : action === 'product_created' ? ['initialQuantity'] : [];
      for (const key of numbers) if (Number.isSafeInteger(data[key])) safe[key] = data[key];
      return safe;
    }
    if (entityType === 'order' && action === 'order_status_changed') {
      const allowed = ['pending','confirmed','processing','shipped','delivered','cancelled'];
      return Object.fromEntries(['from','to'].filter(key => allowed.includes(data[key])).map(key => [key,data[key]]));
    }
    const safe = Object.fromEntries(['from', 'to'].filter(k => typeof data[k] === 'string' && ['active','disabled','suspended','owner','seller'].includes(data[k])).map(k => [k, data[k]]));
    if (entityType === 'store' && action === 'store_updated' && Array.isArray(data.fields)) {
      const allowed = new Set(['name', 'slug', 'description', 'currency', 'storeCategoryId']);
      const fields = [...new Set(data.fields.filter(field => typeof field === 'string' && allowed.has(field)))];
      if (fields.length) safe.fields = fields;
    }
    return safe;
  } catch { return {}; }
}
export function registerAdmin(app, db, auth, admin) {
  app.get('/api/admin/overview', auth, admin, async (req, res) => {
    const [counts] = await db.execute(`SELECT (SELECT COUNT(*) FROM tenants) AS tenants, (SELECT COUNT(*) FROM tenants WHERE status='active') AS activeTenants, (SELECT COUNT(*) FROM tenants WHERE status='suspended') AS suspendedTenants, (SELECT COUNT(*) FROM stores) AS stores, (SELECT COUNT(*) FROM stores WHERE status='active') AS activeStores, (SELECT COUNT(*) FROM stores WHERE status='suspended') AS suspendedStores, (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM tenant_memberships) AS memberships, (SELECT COUNT(*) FROM tenant_memberships WHERE role='owner') AS owners, (SELECT COUNT(*) FROM tenant_memberships WHERE role='seller') AS sellers`);
    const [plans] = await db.execute('SELECT plan, COUNT(*) AS total FROM tenants GROUP BY plan');
    const [tenants] = await db.execute('SELECT id, name, plan, status, created_at AS createdAt FROM tenants ORDER BY created_at DESC, id DESC LIMIT 5');
    const [stores] = await db.execute('SELECT s.id, s.name, s.status, s.created_at AS createdAt, t.name AS tenantName FROM stores s JOIN tenants t ON t.id=s.tenant_id ORDER BY s.created_at DESC, s.id DESC LIMIT 5');
    res.json({ counts: counts[0], plans, tenants, stores });
  });
  app.get('/api/admin/users', auth, admin, async (req, res) => {
    const p = paging(req.query), { search = '', role = '', status = '' } = req.query;
    if (!p || typeof search !== 'string' || search.length > 180 || !['','customer','platform_admin'].includes(role) || !['','active','disabled'].includes(status)) return bad(res, 400, 'Invalid filters or pagination');
    const where = ['(u.full_name LIKE ? OR u.email LIKE ?)'], params = [`%${escapeLike(search)}%`, `%${escapeLike(search)}%`];
    if (role) { where.push('u.platform_role = ?'); params.push(role); } if (status) { where.push('u.status = ?'); params.push(status); }
    const clause = where.join(' AND ');
    const [total] = await db.execute(`SELECT COUNT(*) AS total FROM users u WHERE ${clause}`, params);
    const [users] = await db.execute(`SELECT u.id, u.full_name AS fullName, u.email, u.platform_role AS platformRole, u.status, u.created_at AS createdAt FROM users u WHERE ${clause} ORDER BY u.id DESC LIMIT ? OFFSET ?`, [...params, p.pageSize, p.offset]);
    let memberships = []; if (users.length) [memberships] = await db.execute(`SELECT m.user_id AS userId, m.tenant_id AS tenantId, t.name AS tenantName, m.role FROM tenant_memberships m JOIN tenants t ON t.id=m.tenant_id WHERE m.user_id IN (${users.map(() => '?').join(',')}) ORDER BY m.tenant_id`, users.map(u => String(u.id)));
    res.json({ users: users.map(u => ({ ...u, memberships: memberships.filter(m => String(m.userId) === String(u.id)) })), total: total[0].total, page: p.page, pageSize: p.pageSize });
  });
  app.get('/api/admin/audit-logs', auth, admin, async (req, res) => {
    const p = paging(req.query), { tenantId = '', actorId = '', action = '', from = '', to = '' } = req.query;
    const date = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0,10) === s;
    if (!p || (tenantId && !validId(tenantId)) || (actorId && !validId(actorId)) || typeof action !== 'string' || action.length > 70 || (from && !date(from)) || (to && !date(to)) || (from && to && from > to)) return bad(res, 400, 'Invalid filters or pagination');
    const where = ['1=1'], params = []; for (const [column, value] of [['a.tenant_id',tenantId],['a.actor_user_id',actorId],['a.action',action]]) if (value) { where.push(`${column} = ?`); params.push(value); }
    if (from) { where.push('a.created_at >= ?'); params.push(from); } if (to) { where.push('a.created_at < DATE_ADD(?, INTERVAL 1 DAY)'); params.push(to); }
    const clause = where.join(' AND '), [total] = await db.execute(`SELECT COUNT(*) AS total FROM audit_logs a WHERE ${clause}`, params);
    const [logs] = await db.execute(`SELECT a.id, a.actor_user_id AS actorId, u.full_name AS actorName, a.tenant_id AS tenantId, t.name AS tenantName, a.entity_type AS entityType, a.entity_id AS entityId, a.action, a.details, a.created_at AS createdAt FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id LEFT JOIN tenants t ON t.id=a.tenant_id WHERE ${clause} ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?`, [...params,p.pageSize,p.offset]);
    res.json({ logs: logs.map(row => ({ ...row, details: safeDetails(row.details, row.entityType, row.action) })), total: total[0].total, page: p.page, pageSize: p.pageSize });
  });
  async function transaction(req, res, operation) {
    const result = await withTransaction(db, async conn => {
      // Account and membership changes serialize on the same ordered admin set.
      const [admins] = await conn.execute("SELECT id, status FROM users WHERE platform_role='platform_admin' ORDER BY id FOR UPDATE");
      if (!admins.some(a => String(a.id) === String(req.user.id) && a.status === 'active')) return { rollback: true, status: 403, error: 'Active platform admin required' };
      const result = await operation(conn, admins);
      return result.error ? { ...result, rollback: true } : result;
    });
    if (result.error) return bad(res, result.status, result.error);
    res.json(result);
  }
  const error = (status, message) => ({ status, error: message });
  const audit = (c, actor, tenant, type, entity, action, details) => c.execute('INSERT INTO audit_logs (actor_user_id, tenant_id, entity_type, entity_id, action, details) VALUES (?, ?, ?, ?, ?, ?)', [actor, tenant, type, entity, action, JSON.stringify(details)]);
  app.patch('/api/admin/users/:userId/status', auth, admin, async (req, res) => {
    const { userId } = req.params, status = req.body?.status;
    if (!validId(userId) || !['active','disabled'].includes(status)) return bad(res, 400, 'Invalid ID or status');
    return transaction(req,res,async (c, admins) => {
      const [users] = await c.execute('SELECT id, status, platform_role AS platformRole FROM users WHERE id = ? FOR UPDATE',[userId]); const user = users[0];
      if (!user) return error(404,'User not found');
      if (status === 'disabled' && String(req.user.id) === userId) return error(409,'Cannot disable your own account');
      if (user.status === 'active' && status === 'disabled') {
        if (user.platformRole === 'platform_admin' && admins.filter(a => a.status === 'active').length <= 1) return error(409,'Cannot disable the last active platform admin');
        const [last] = await c.execute("SELECT m.tenant_id FROM tenant_memberships m WHERE m.user_id = ? AND m.role = 'owner' AND NOT EXISTS (SELECT 1 FROM tenant_memberships other JOIN users u ON u.id=other.user_id WHERE other.tenant_id=m.tenant_id AND other.role='owner' AND u.status='active' AND other.user_id<>m.user_id) LIMIT 1",[userId]);
        if (last.length) return error(409,'Cannot disable the last active owner of a tenant');
      }
      if (user.status !== status) { await c.execute('UPDATE users SET status = ? WHERE id = ?', [status,userId]); await audit(c,req.user.id,null,'user',userId,'status_changed',{from:user.status,to:status}); }
      return { id:user.id,status };
    });
  });
  app.put('/api/admin/users/:userId/memberships/:tenantId', auth, admin, membershipChange);
  app.delete('/api/admin/users/:userId/memberships/:tenantId', auth, admin, membershipChange);
  async function membershipChange(req,res) {
    const { userId,tenantId } = req.params, role = req.method === 'DELETE' ? null : req.body?.role;
    if (!validId(userId) || !validId(tenantId) || (req.method !== 'DELETE' && !['owner','seller'].includes(role))) return bad(res,400,'Invalid IDs or role');
    return transaction(req,res,async c => {
      const [users] = await c.execute('SELECT id, status FROM users WHERE id = ? FOR UPDATE',[userId]); const [tenants] = await c.execute('SELECT id FROM tenants WHERE id = ? FOR UPDATE',[tenantId]);
      if (!tenants.length || !users.length) return error(404,'User or tenant not found');
      const [members] = await c.execute('SELECT role FROM tenant_memberships WHERE tenant_id = ? AND user_id = ? FOR UPDATE',[tenantId,userId]); const previous = members[0]?.role || null;
      if (!previous && role === null) return error(404,'Membership not found');
      if (previous === 'owner' && role !== 'owner' && users[0].status === 'active') {
        const [owners] = await c.execute("SELECT COUNT(*) AS total FROM tenant_memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=? AND m.role='owner' AND u.status='active'",[tenantId]);
        if (Number(owners[0].total) <= 1) return error(409,'Cannot remove or demote the last active owner');
      }
      if (previous !== role) {
        if (role === null) await c.execute('DELETE FROM tenant_memberships WHERE tenant_id = ? AND user_id = ?',[tenantId,userId]);
        else if (previous) await c.execute('UPDATE tenant_memberships SET role = ? WHERE tenant_id = ? AND user_id = ?',[role,tenantId,userId]);
        else await c.execute('INSERT INTO tenant_memberships (tenant_id,user_id,role) VALUES (?,?,?)',[tenantId,userId,role]);
        await audit(c,req.user.id,tenantId,'membership',userId,'membership_changed',{from:previous,to:role});
      }
      return { userId,tenantId,role };
    });
  }
}
