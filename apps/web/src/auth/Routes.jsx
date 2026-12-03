import { Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { usePlatform } from '../platform/context';
import { useAuth } from './context';
import { access, homeFor, safeDestination, sessionFor } from './model';
export function AccessDenied() {
  const { data } = usePlatform();
  const auth = useAuth();
  return <main id="main" className="container page"><section className="empty-state"><span className="eyebrow">403 · ACCESS DENIED</span><h1>Access denied</h1><p>Your account does not have access to this area.</p><Link className="button" to={auth.apiMode ? '/' : homeFor(sessionFor(data)?.role)}>Go to home</Link></section></main>;
}
export function RequireRole({ role }) {
  const { data } = usePlatform(), auth = useAuth(), location = useLocation();
  if (auth.apiMode) {
    if (auth.loading) return <p role="status">Loading session…</p>;
    if (auth.error) return <p role="alert">Could not verify session: {auth.error}</p>;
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
    if (auth.loading) return <p role="status">Loading session…</p>;
    if (auth.error) return <p role="alert">Could not verify session: {auth.error}</p>;
    if (!auth.session) return <Outlet />;
    const role = auth.session.user.platformRole === 'platform_admin' ? 'admin' : auth.session.memberships.some(m => m.status === 'active') ? 'seller' : 'customer';
    return <Navigate replace to={safeDestination(new URLSearchParams(location.search).get('next'), role)} />;
  }
  const session = sessionFor(data);
  return session ? <Navigate replace to={safeDestination(new URLSearchParams(location.search).get('next'), session.role)} /> : <Outlet />;
}
