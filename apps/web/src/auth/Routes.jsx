import { Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { LockKeyhole } from 'lucide-react';
import { usePlatform } from '../platform/context';
import { useAuth } from './context';
import { access, homeFor, safeDestination, sessionFor } from './model';
export function AccessDenied() {
  const { data } = usePlatform();
  const auth = useAuth();
  return <main id="main" className="container page"><section className="empty-state"><span className="empty-icon"><LockKeyhole size={36} strokeWidth={1.5} /></span><h1>Access denied</h1><p>Your account does not have access to this area.</p><Link className="button" to={auth.apiMode ? '/' : homeFor(sessionFor(data)?.role)}>Go to home</Link></section></main>;
}
const Checking = () => <main id="main" className="container page"><p role="status">Loading session…</p></main>;
const Failed = ({ error }) => <main id="main" className="container page"><p role="alert" className="alert">Could not verify session: {error}</p><button onClick={() => window.location.reload()}>Try again</button></main>;
export function RequireRole({ role }) {
  const { data } = usePlatform(), auth = useAuth(), location = useLocation();
  if (auth.apiMode) {
    if (auth.loading) return <Checking />;
    if (auth.error) return <Failed error={auth.error} />;
    if (!auth.session) return <Navigate replace to={'/login?next=' + encodeURIComponent(location.pathname + location.search + location.hash)} />;
    const allowed = role === 'admin' ? auth.session.user.platformRole === 'platform_admin' : role === 'seller' ? auth.session.memberships.some(m => m.status === 'active') : auth.session.user.platformRole === 'customer';
    return allowed ? <Outlet /> : <AccessDenied />;
  }
  const decision = access(data, role);
  if (decision === 'login') return <Navigate replace to={'/login?next=' + encodeURIComponent(location.pathname + location.search + location.hash)} state={{ required: true }} />;
  return decision === 'denied' ? <AccessDenied /> : <Outlet />;
}
export function GuestOnly() {
  const { data } = usePlatform(), auth = useAuth(), location = useLocation();
  if (auth.apiMode) {
    if (auth.loading) return <Checking />;
    if (auth.error) return <Failed error={auth.error} />;
    if (!auth.session) return <Outlet />;
    const role = auth.session.user.platformRole === 'platform_admin' ? 'admin' : auth.session.memberships.some(m => m.status === 'active') ? 'seller' : 'customer';
    return <Navigate replace to={safeDestination(new URLSearchParams(location.search).get('next'), role)} />;
  }
  const session = sessionFor(data);
  return session ? <Navigate replace to={safeDestination(new URLSearchParams(location.search).get('next'), session.role)} /> : <Outlet />;
}
