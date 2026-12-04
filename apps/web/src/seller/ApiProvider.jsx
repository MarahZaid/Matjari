import { useEffect, useState } from 'react';
import { useAuth } from '../auth/context';
import { api } from '../services/api';
import { SellerContext } from './context';
export default function ApiSellerProvider({ children }) {
  const { session, token } = useAuth();
  const tenants = session.memberships.filter(m => m.status === 'active').map(m => ({ ...m, id: String(m.id) }));
  const [tenantId, setTenantId] = useState(() => tenants[0]?.id || ''), [selection, setSelection] = useState('all'), [stores, setStores] = useState([]), [notice, setNotice] = useState(''), [error, setError] = useState(''), [loading, setLoading] = useState(true), [revision, setRevision] = useState(0);
  useEffect(() => { let live = true; api.tenantStores(token, tenantId).then(result => { if (live) { setStores(result.stores.map(s => ({ ...s, id: String(s.id), tenantId: String(s.tenantId), description: s.description || '' }))); setError(''); setLoading(false); } }).catch(e => { if (live) { setStores([]); setError(e.message); setLoading(false); } }); return () => { live = false; }; }, [token, tenantId, revision]);
  async function addStore(values) { try { await api.createStore(token, tenantId, { name: values.name, slug: values.slug, description: values.description, currency: values.currency }); setRevision(n => n + 1); setNotice('Store created successfully.'); return ''; } catch (e) { return e.message; } }
  function selectTenant(id) { if (tenants.some(t => t.id === id)) { setTenantId(id); setSelection('all'); setStores([]); setLoading(true); } }
  const tenant = tenants.find(t => t.id === tenantId);
  return <SellerContext.Provider value={{ tenant, tenants, tenantId, selectTenant, storeId: selection, selectStore: setSelection, stores, revision, refreshStores: () => setRevision(n => n + 1), allProducts: [], products: [], orders: [], addStore, notice, setNotice, error, loading, apiMode: true }}>{children}</SellerContext.Provider>;
}
