import { Component, Suspense } from 'react';
import { Outlet } from 'react-router-dom';
import { LayoutDashboard, Building2, Store, ChartNoAxesCombined, Activity, ScrollText, UsersRound } from 'lucide-react';
import { apiMode } from '../services/api';
import { useAuth } from '../auth/context';
import AccountMenu from '../auth/AccountMenu';
import SessionControls from '../auth/SessionControls';
import ThemeToggle from '../theme/ThemeToggle';
import Workspace from '../ui/Workspace';
import { storeMonogram } from '../components/storeBrand';
const navigation = [['dashboard', 'Overview', LayoutDashboard], ['tenants', 'Tenants', Building2], ['stores', 'Stores', Store], ...(apiMode ? [['users', 'Users & memberships', UsersRound], ['audit-logs', 'Audit logs', ScrollText]] : []), ['analytics', 'Analytics', ChartNoAxesCombined], ['monitoring', 'Monitoring', Activity]];
class AdminError extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <section className="seller-card admin-error" role="alert"><h2>This page could not be opened</h2><p>Reload to try again.</p><button onClick={() => window.location.reload()}>Reload page</button></section> : this.props.children; }
}
export default function AdminLayout() {
  const { session } = useAuth();
  return <Workspace root="/admin" area="Administration" navigation={navigation} note={apiMode ? '' : 'Sample data. These controls are a demonstration, not real security.'}
    tools={apiMode ? <><ThemeToggle /><AccountMenu initials={storeMonogram(session.user.fullName)}><SessionControls /></AccountMenu></> : <span className="avatar" title="Demo administrator">PA</span>}>
    <AdminError><Suspense fallback={<div role="status" className="seller-loading"><span className="sr-only">Loading page…</span>{[1, 2, 3].map(i => <div className="skeleton" key={i} />)}</div>}><Outlet /></Suspense></AdminError>
  </Workspace>;
}
