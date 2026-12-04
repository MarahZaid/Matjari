import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, ApiError } from '../src/services/api.js';
test('API services send bearer credentials and JSON through shared client', async () => {
  const original = globalThis.fetch; let request;
  globalThis.fetch = async (url, options) => { request = { url, options }; return { ok: true, json: async () => ({ store: { id: '1' } }) }; };
  try {
    await api.createStore('token-value', '42', { name: 'Store', slug: 'store' });
    assert.equal(request.url, '/api/tenants/42/stores');
    assert.equal(request.options.headers.Authorization, 'Bearer token-value');
    assert.deepEqual(JSON.parse(request.options.body), { name: 'Store', slug: 'store' });
    await api.adminList('token-value', 'stores', { search: 'a & b', status: 'active', tenantId: '' });
    assert.equal(request.url, '/api/admin/stores?search=a+%26+b&status=active');
  } finally { globalThis.fetch = original; }
});
test('API errors retain status and server message', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ error: 'Forbidden' }) });
  try { await assert.rejects(api.tenantStores('token', '3'), e => e instanceof ApiError && e.status === 403 && e.message === 'Forbidden'); } finally { globalThis.fetch = original; }
});
test('admin requests preserve pagination, filters and membership changes', async () => {
  const { apiRequest } = await import('../src/services/api.js');
  const original = globalThis.fetch; const requests = [];
  globalThis.fetch = async (url, options) => { requests.push({url,options}); return { ok: true, json: async () => ({users:[],total:0}) }; };
  try {
    const filters = new URLSearchParams({page:'2',pageSize:'20',search:'A & B',role:'customer',status:'active'});
    await apiRequest(`/admin/users?${filters}`, {token:'admin-token'});
    assert.equal(requests[0].url,'/api/admin/users?page=2&pageSize=20&search=A+%26+B&role=customer&status=active');
    assert.equal(requests[0].options.headers.Authorization,'Bearer admin-token');
    await apiRequest('/admin/users/2/memberships/5', {token:'admin-token',method:'PUT',body:{role:'owner'}});
    assert.equal(requests[1].options.method,'PUT'); assert.deepEqual(JSON.parse(requests[1].options.body),{role:'owner'});
    await apiRequest('/admin/audit-logs?tenantId=5&from=2026-01-01', {token:'admin-token'});
    assert.match(requests[2].url,/tenantId=5&from=2026-01-01/);
  } finally { globalThis.fetch = original; }
});
test('registration sends only supplied account fields as JSON', async () => {
  const original = globalThis.fetch; let request;
  globalThis.fetch = async (url, options) => { request = {url,options}; return {ok:true,json:async()=>({message:'Account created'})}; };
  try { const fields={fullName:'Jane Example',email:'jane@example.com',password:'a secure password',passwordConfirmation:'a secure password'}; await api.register(fields); assert.equal(request.url,'/api/auth/register'); assert.equal(request.options.method,'POST'); assert.deepEqual(JSON.parse(request.options.body),fields); } finally { globalThis.fetch = original; }
});
test('seller store changes keep tenant scope and upload cover as image bytes', async () => {
  const { changeCover } = await import('../src/services/api.js'); const original = globalThis.fetch; const requests=[];
  globalThis.fetch = async (url,options) => { requests.push({url,options}); return {ok:true,json:async()=>({success:true})}; };
  try { await api.updateStore('t','3','4',{name:'Shop',slug:'shop',description:'Test',currency:'USD'}); const image=new Blob(['data'],{type:'image/png'}); await changeCover('t','3','4',image); await changeCover('t','3','4',null); assert.equal(requests[0].url,'/api/tenants/3/stores/4'); assert.equal(requests[0].options.method,'PATCH'); assert.equal(requests[1].url,'/api/tenants/3/stores/4/cover'); assert.equal(requests[1].options.headers['Content-Type'],'image/png'); assert.equal(requests[1].options.body,image); assert.equal(requests[2].options.method,'DELETE'); } finally {globalThis.fetch=original;}
});
test('store directory sends server-side search, category, sort and pagination', async () => {
  const original=globalThis.fetch;let url;
  globalThis.fetch=async value=>{url=value;return {ok:true,json:async()=>({stores:[],total:0})};};
  try { await api.storeDirectory({search:'olive & co',category:'2',sort:'newest',page:3,pageSize:12}); assert.equal(url,'/api/store-directory?search=olive+%26+co&category=2&sort=newest&page=3&pageSize=12'); } finally {globalThis.fetch=original;}
});
