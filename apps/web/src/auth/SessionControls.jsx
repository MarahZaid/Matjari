import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from './context';
import ThemeToggle from '../theme/ThemeToggle';
export default function SessionControls({ showTheme = true }) {
  const { session, signOut } = useAuth(), navigate = useNavigate();
  return <nav className="demo-controls" aria-label="Session"><strong className="demo-mode">Matjari</strong>{session ? <><span>{session.user.fullName}</span><Link to="/stores">Browse stores</Link>{session.user.platformRole === 'platform_admin' && <Link to="/admin/tenants">Administration</Link>}{session.memberships.some(m => m.status === 'active') && <Link to="/seller/stores">My stores</Link>}<button onClick={() => { signOut(); navigate('/login', { replace: true }); }}>Sign out</button></> : <><Link to="/stores">Browse stores</Link><Link to="/login">Sign in</Link></>}{showTheme && <ThemeToggle />}</nav>;
}
