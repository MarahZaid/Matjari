import { useEffect, useState } from 'react';
import { useAuth } from '../auth/context';
import { api } from '../services/api';
import { SellerContext } from './context';

const key = 'matjari-workspace';
const remembered = () => { try { return JSON.parse(sessionStorage.getItem(key)) || {}; } catch { return {}; } };
const remember = value => { try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* The choice then lasts only for this page. */ } };

export default function ApiSellerProvider({ children }) {
  const { session, token } = useAuth();
  const tenants = session.memberships.filter(m => m.status === 'active').map(m => ({ ...m, id: String(m.id) }));
  const [choice, setChoice] = useState(remembered);
  const [loaded, setLoaded] = useState({}), [notice, setNotice] = useState(''), [revision, setRevision] = useState(0);
  const tenant = tenants.find(t => t.id === choice.tenantId) || tenants[0], tenantId = tenant.id;
  useEffect(() => {
    let live = true;
    api.tenantStores(token, tenantId)
      .then(result => { if (live) setLoaded({ tenantId, error: '', stores: result.stores.map(s => ({ ...s, id: String(s.id), tenantId: String(s.tenantId), description: s.description || '' })) }); })
      .catch(e => { if (live) setLoaded({ tenantId, error: e.message, stores: [] }); });
    return () => { live = false; };
  }, [token, tenantId, revision]);
  const loading = loaded.tenantId !== tenantId, stores = loading ? [] : loaded.stores;
  // Every merchant page works on one store, so start on the first active one.
  const store = stores.find(s => s.id === choice.stores?.[tenantId]) || stores.find(s => s.status === 'active') || stores[0];
  function choose(next) { setChoice(next); remember(next); }
  const selectTenant = id => { if (tenants.some(t => t.id === id)) choose({ ...choice, tenantId: id }); };
  const selectStore = id => choose({ ...choice, tenantId, stores: { ...choice.stores, [tenantId]: id } });
  return <SellerContext.Provider value={{ tenant, tenants, tenantId, selectTenant, store, storeId: store?.id || '', selectStore, stores, revision, refreshStores: () => setRevision(n => n + 1), notice, setNotice, error: loading ? '' : loaded.error, loading, apiMode: true }}>{children}</SellerContext.Provider>;
}
