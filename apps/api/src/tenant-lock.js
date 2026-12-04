// Lock and recheck the identity before tenant membership. Account and
// membership administration lock the target user before the tenant as well.
export async function lockTenantMembership(conn, tenantId, userId) {
  const [users] = await conn.execute('SELECT status FROM users WHERE id = ? FOR UPDATE', [userId]);
  if (!users[0] || users[0].status !== 'active') return false;
  const [tenants] = await conn.execute('SELECT status FROM tenants WHERE id = ? FOR UPDATE', [tenantId]);
  if (!tenants[0] || tenants[0].status !== 'active') return false;
  const [members] = await conn.execute('SELECT role FROM tenant_memberships WHERE tenant_id = ? AND user_id = ? FOR UPDATE', [tenantId, userId]);
  return Boolean(members[0]);
}
