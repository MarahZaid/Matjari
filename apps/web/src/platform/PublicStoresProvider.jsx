import { useEffect, useState } from 'react';
import { api, apiMode } from '../services/api';
import { useLocation, matchPath } from 'react-router-dom';
import { PublicStoresContext } from './publicStoresContext';
export default function PublicStoresProvider({ children }) {
  const { pathname } = useLocation();
  const [state, setState] = useState({ stores: [], loading: apiMode, error: '', pathname: null });
  useEffect(() => {
    if (!apiMode || pathname === '/stores') return;
    let live = true; const detail = matchPath('/stores/:slug', pathname);
    const request = detail ? api.publicStore(detail.params.slug).then(r => [r.store]) : api.publicStores().then(r => r.stores);
    request.then(stores => { if (live) setState({ stores: stores.map(s => ({...s,id:String(s.id),tenantId:String(s.tenantId),description:s.description || '',initials:s.name.slice(0,2)})),loading:false,error:'',pathname }); }).catch(e => { if (live) setState({stores:[],loading:false,error:e.status === 404 ? '' : e.message,pathname}); });
    return () => { live = false; };
  }, [pathname]);
  return <PublicStoresContext.Provider value={apiMode && pathname === '/stores' ? { stores: [], loading: false, error: '' } : apiMode && state.pathname !== pathname ? { stores: [], loading: true, error: '' } : state}>{children}</PublicStoresContext.Provider>;
}
