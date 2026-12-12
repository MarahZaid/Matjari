export const apiMode = Boolean(import.meta.env?.VITE_API_URL);
export const base = (import.meta.env?.VITE_API_URL || '').replace(/\/$/, '');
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
  register: credentials => apiRequest('/auth/register', { method: 'POST', body: credentials }),
  login: credentials => apiRequest('/auth/login', { method: 'POST', body: credentials }),
  me: token => apiRequest('/auth/me', { token }),
  customerProfile: token => apiRequest('/customers/me', { token }),
  updateCustomerAddress: (token, addressId, changes) =>
    apiRequest(`/customers/me/addresses/${encodeURIComponent(addressId)}`, {
      token,
      method: 'PATCH',
      body: changes
    }),
  deleteCustomerAddress: (token, addressId) =>
    apiRequest(`/customers/me/addresses/${encodeURIComponent(addressId)}`, {
      token,
      method: 'DELETE'
    }),

customerAddresses: token =>
  apiRequest('/customers/me/addresses', { token }),
createCustomerAddress: (token, address) =>
  apiRequest('/customers/me/addresses', {
    token,
    method: 'POST',
    body: address
  }),

updateCustomerPhone: (token, phone) =>
  apiRequest('/customers/me', {
    token,
    method: 'PATCH',
    body: { phone }
  }),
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
  return response.json();
}
