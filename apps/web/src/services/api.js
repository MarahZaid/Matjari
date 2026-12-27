import { withoutCover } from './coverFile.js';
export const apiMode = Boolean(import.meta.env?.VITE_API_URL);
export const base = (import.meta.env?.VITE_API_URL || '').replace(/\/$/, '');
export class ApiError extends Error {
  constructor(message, status, details) { super(message); this.status = status; this.details = details; }
}
export async function apiRequest(path, { token, body, file, binary = false, headers, ...options } = {}) {
  const requestHeaders = new Headers(headers);
  if (body !== undefined) requestHeaders.set('Content-Type', 'application/json');
  if (file) requestHeaders.set('Content-Type', file.type);
  if (token) requestHeaders.set('Authorization', `Bearer ${token}`);
  const response = await fetch(`${base}/api${path}`, {
    ...options, headers: Object.fromEntries([...requestHeaders].map(([name, value]) => [
      name === 'content-type' ? 'Content-Type' : name === 'authorization' ? 'Authorization' : name, value,
    ])),
    ...(file ? { body: file } : body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (response.status === 204) return;
  if (response.ok && binary) return response.blob();
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new ApiError(result.error || `Request failed (${response.status})`, response.status, result);
  }
  return response.json();
}
export const api = {
  register: credentials => apiRequest('/auth/register', { method: 'POST', body: credentials }),
  login: credentials => apiRequest('/auth/login', { method: 'POST', body: credentials }),
  me: token => apiRequest('/auth/me', { token }),
  storeCategories: () => apiRequest('/store-categories'),
  storeDirectory: filters => apiRequest(`/store-directory?${new URLSearchParams(Object.entries(filters).filter(([,v]) => v !== ''))}`),
  publicStores: () => apiRequest('/stores'),
  publicStore: slug => apiRequest(`/stores/${encodeURIComponent(slug)}`),
  adminList: (token, kind, filters = {}) => apiRequest(`/admin/${kind}?${new URLSearchParams(Object.entries(filters).filter(([, value]) => value))}`, { token }),
  changeStatus: (token, kind, id, status) => apiRequest(`/admin/${kind}/${encodeURIComponent(id)}/status`, { token, method: 'PATCH', body: { status } }),
  updateStore: (token, tenantId, storeId, store) => apiRequest(`/tenants/${encodeURIComponent(tenantId)}/stores/${encodeURIComponent(storeId)}`, { token, method: 'PATCH', body: store }),
  tenantStores: (token, tenantId) => apiRequest(`/tenants/${encodeURIComponent(tenantId)}/stores`, { token }),
  createStore: (token, tenantId, store) => apiRequest(`/tenants/${encodeURIComponent(tenantId)}/stores`, { token, method: 'POST', body: store }),
};

export async function changeCover(token, tenantId, storeId, file) {
  const response = await fetch(`${base}/api/tenants/${encodeURIComponent(tenantId)}/stores/${encodeURIComponent(storeId)}/cover`, { method:file ? 'PUT' : 'DELETE', headers:{ Authorization:`Bearer ${token}`, ...(file ? {'Content-Type':file.type} : {}) }, ...(file ? {body:file} : {}) });
  if (!response.ok) { const result = await response.json().catch(() => ({})); throw new ApiError(result.error || `Request failed (${response.status})`,response.status); }
  withoutCover.clear();
  return response.json();
}
