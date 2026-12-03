import { useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from './context';
import { safeDestination } from './model';
export default function ApiLogin() {
  const { signIn } = useAuth(), [error, setError] = useState(''), [pending, setPending] = useState(false), navigate = useNavigate(), location = useLocation();
  async function submit(e) {
    e.preventDefault(); const values = Object.fromEntries(new FormData(e.currentTarget)); setPending(true); setError('');
    try { const { user, memberships } = await signIn(values); const role = user.platformRole === 'platform_admin' ? 'admin' : memberships.some(m => m.status === 'active') ? 'seller' : 'customer'; navigate(safeDestination(new URLSearchParams(location.search).get('next'), role), { replace: true }); } catch (e) { setError(e.message); } finally { setPending(false); }
  }
  return <div className="container page customer-page"><span className="eyebrow">MATJARI</span><h1>Sign in</h1><p>Sign in to your Matjari workspace.</p><form className="customer-card auth-card" onSubmit={submit}><label>Email<input name="email" type="email" autoComplete="username" required /></label><label>Password<input name="password" type="password" autoComplete="current-password" required /></label>{error && <p role="alert" className="customer-error">{error}</p>}<button className="button" disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</button></form></div>;
}
