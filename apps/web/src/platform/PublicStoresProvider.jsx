import { useEffect, useState } from 'react';
import { api, apiMode } from '../services/api';
import { useLocation } from 'react-router-dom';
import { PublicStoresContext } from './publicStoresContext';
export default function PublicStoresProvider({ children }) {
  const { pathname } = useLocation();
  const [state, setState] = useState({ stores: [], loading: apiMode, error: '', pathname: null });
  useEffect(() => { if (!apiMode) return; let live = true; api.publicStores().then(({ stores }) => { if (live) setState({ stores: stores.map(s => ({ ...s, id: String(s.id), tenantId: String(s.tenantId), description: s.description || '', category: 'Store', image: 'photo-1441986300917-64674bd600d8', color: '#eaf2ff', initials: s.name.slice(0, 2) })), loading: false, error: '', pathname }); }).catch(e => { if (live) setState({ stores: [], loading: false, error: e.message, pathname }); }); return () => { live = false; }; }, [pathname]);
  return <PublicStoresContext.Provider value={apiMode && state.pathname !== pathname ? { stores: [], loading: true, error: '' } : state}>{children}</PublicStoresContext.Provider>;
}
