import test from 'node:test';
import assert from 'node:assert/strict';
import { lockTenantMembership } from '../src/tenant-lock.js';

test('store authorization locks active user before tenant and membership', async () => {
  const calls=[];
  const conn={execute:async (sql,params) => { calls.push([sql,params]); return [[sql.includes('tenant_memberships') ? {role:'seller'} : {status:'active'}]]; }};
  assert.equal(await lockTenantMembership(conn,'8','2'),true);
  assert.deepEqual(calls.map(([sql])=>sql),[
    'SELECT status FROM users WHERE id = ? FOR UPDATE',
    'SELECT status FROM tenants WHERE id = ? FOR UPDATE',
    'SELECT role FROM tenant_memberships WHERE tenant_id = ? AND user_id = ? FOR UPDATE'
  ]);
  assert.deepEqual(calls.map(([,params])=>params),[['2'],['8'],['8','2']]);
});
test('disabled user is rejected before taking a tenant lock', async () => {
  const calls=[];
  const conn={execute:async sql => { calls.push(sql); return [[{status:'disabled'}]]; }};
  assert.equal(await lockTenantMembership(conn,'8','2'),false);
  assert.deepEqual(calls,['SELECT status FROM users WHERE id = ? FOR UPDATE']);
});
