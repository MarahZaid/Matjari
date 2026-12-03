export const apiMode = Boolean(import.meta.env?.VITE_API_URL);
const base = (import.meta.env?.VITE_API_URL || '').replace(/\/$/, '');
export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
export async function apiRequest(path, { token, body, ...options } = {}) {
  const response = await fetch(`${base}/api${path}`, { ...options, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(result.error || `Request failed (${response.status})`, response.status);
  return result;
}
export const api = {
  login: credentials => apiRequest('/auth/login', { method: 'POST', body: credentials }),
  me: token => apiRequest('/auth/me', { token }),
  publicStores: () => apiRequest('/stores'),
  publicStore: slug => apiRequest(`/stores/${encodeURIComponent(slug)}`),
  adminList: (token, kind, filters = {}) => apiRequest(`/admin/${kind}?${new URLSearchParams(Object.entries(filters).filter(([, value]) => value))}`, { token }),
  changeStatus: (token, kind, id, status) => apiRequest(`/admin/${kind}/${encodeURIComponent(id)}/status`, { token, method: 'PATCH', body: { status } }),
  tenantStores: (token, tenantId) => apiRequest(`/tenants/${encodeURIComponent(tenantId)}/stores`, { token }),
  createStore: (token, tenantId, store) => apiRequest(`/tenants/${encodeURIComponent(tenantId)}/stores`, { token, method: 'POST', body: store }),
};
