import { Suspense } from 'react';
import { Outlet } from 'react-router-dom';
import { LayoutDashboard, Building2, Store, Package, Boxes, ShoppingBag, X, ChartNoAxesCombined } from 'lucide-react';
import SessionControls from '../auth/SessionControls';
import AccountMenu from '../auth/AccountMenu';
import { useAuth } from '../auth/context';
import ThemeToggle from '../theme/ThemeToggle';
import Workspace from '../ui/Workspace';
import { storeMonogram } from '../components/storeBrand';
import { useSeller } from './context';
export { PageHeading, Badge, Stats, Modal, Field, Empty, Pager } from '../ui/kit';

export function StoreSwitcher() {
  const { tenant, stores, storeId, selectStore, tenants, selectTenant, apiMode, loading } = useSeller();
  return <div className="seller-switch" role="group" aria-label="Workspace selection">
    <div className="seller-switch-field"><label htmlFor="seller-business"><Building2 size={16} aria-hidden="true" />Business</label>
      {apiMode && tenants.length > 1 ? <select id="seller-business" aria-label="Active business" value={tenant.id} onChange={e => selectTenant(e.target.value)}>{tenants.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        : <div id="seller-business" className="seller-business-name">{tenant.name}</div>}</div>
    <div className="seller-switch-field"><label htmlFor="seller-store"><Store size={16} aria-hidden="true" />Store</label>
      <select id="seller-store" aria-label="Active store" value={storeId} disabled={apiMode && !stores.length} onChange={e => selectStore(e.target.value)}>
        {!apiMode ? <option value="all">All stores</option> : !stores.length && <option value="">{loading ? 'Loading…' : 'No stores yet'}</option>}
        {stores.map(s => <option value={s.id} key={s.id}>{s.name}{s.status === 'active' ? '' : ' (suspended)'}</option>)}
      </select></div>
  </div>;
}

const pages = [['dashboard', 'Overview', LayoutDashboard], ['orders', 'Orders', ShoppingBag], ['products', 'Products', Package], ['inventory', 'Inventory', Boxes], ['sales', 'Sales', ChartNoAxesCombined], ['stores', 'Stores', Store]];

export default function SellerLayout() {
  const { tenant, notice, setNotice, storeId, apiMode } = useSeller(), { session } = useAuth();
  return <Workspace root="/seller" area="Merchant" navigation={apiMode ? pages : pages.filter(([path]) => path !== 'sales')}
    note={apiMode ? `You are ${tenant.role === 'owner' ? 'an owner' : 'a seller'} of ${tenant.name}.` : 'Sample business. Sign out to choose another account.'}
    tools={<><StoreSwitcher />{apiMode ? <><ThemeToggle /><AccountMenu initials={storeMonogram(session.user.fullName)}><SessionControls /></AccountMenu></> : <span className="avatar" title="Demo merchant">MZ</span>}</>}>
    {notice && <div role="status" className="seller-feedback">{notice}<button aria-label="Dismiss message" onClick={() => setNotice('')}><X size={16} /></button></div>}
    <Suspense fallback={<div className="seller-loading" role="status"><span className="sr-only">Loading page…</span>{[1, 2, 3].map(i => <div className="skeleton" key={i} />)}</div>}>
      {/* With an API each page resets itself per store, so an open form survives the store list reloading. */}
      <Outlet key={apiMode ? tenant.id : `${tenant.id}-${storeId}`} />
    </Suspense>
  </Workspace>;
}

export function StoreFilter({ value, onChange }) {
  const { stores, storeId } = useSeller();
  return <select aria-label="Filter by store" value={value} onChange={e => onChange(e.target.value)}><option value="">All stores</option>{stores.filter(s => storeId === 'all' || s.id === storeId).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>;
}
