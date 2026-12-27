import { Link, useNavigate } from 'react-router-dom';
import { Building2, LogOut, MapPin, Package, ShieldCheck, Store, UserRound } from 'lucide-react';
import { useAuth } from './context';

export default function SessionControls() {
  const { session, signOut } = useAuth(), navigate = useNavigate();
  if (!session) return null;
  const admin = session.user.platformRole === 'platform_admin', merchant = session.memberships.some(m => m.status === 'active');
  const close = event => event.currentTarget.closest('details')?.removeAttribute('open');
  return <nav className="session-menu" aria-label="Session" onClick={close}>
    <div className="who"><strong>{session.user.fullName}</strong><small>{session.user.email}</small></div>
    {!admin && <><Link to="/account/orders"><Package size={17} />My orders</Link><Link to="/account"><MapPin size={17} />Profile and addresses</Link></>}
    {merchant && <Link to="/seller/dashboard"><Building2 size={17} />Merchant workspace</Link>}
    {admin && <Link to="/admin/dashboard"><ShieldCheck size={17} />Administration</Link>}
    <Link to="/stores"><Store size={17} />Browse stores</Link>
    {!admin && !merchant && <Link to="/sell"><UserRound size={17} />Sell on Matjari</Link>}
    <button onClick={() => { signOut(); navigate('/login', { replace: true }); }}><LogOut size={17} />Sign out</button>
  </nav>;
}
