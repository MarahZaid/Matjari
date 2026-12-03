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
