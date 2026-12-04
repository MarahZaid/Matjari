import { useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Eye, EyeOff, ShieldCheck, Store } from 'lucide-react';
import { Brand } from '../components/Marketplace';
import ThemeToggle from '../theme/ThemeToggle';
import { api } from '../services/api';
import { useAuth } from './context';
import { safeDestination } from './model';
import './auth.css';

export default function ApiLogin({ register = false }) {
  const { signIn } = useAuth(), [error,setError] = useState(''), [pending,setPending] = useState(false), [visible,setVisible] = useState(false), [showConfirmation,setShowConfirmation] = useState(false), navigate = useNavigate(), location = useLocation();
  async function submit(e) {
    e.preventDefault(); const values = Object.fromEntries(new FormData(e.currentTarget)); setError('');
    const bytes = new TextEncoder().encode(values.password).length;
    if (register && (!values.fullName.trim() || Array.from(values.fullName.trim()).length > 160)) return setError('Please enter your full name (up to 160 characters).');
    if (register && (bytes < 12 || bytes > 72)) return setError('Your password must be 12–72 UTF-8 bytes.');
    if (register && values.password !== values.passwordConfirmation) return setError('Passwords do not match.');
    setPending(true);
    try {
      if (register) { await api.register(values); navigate(`/login${location.search}`, { replace:true, state:{ registered:true } }); return; }
      const { user,memberships } = await signIn(values); const role = user.platformRole === 'platform_admin' ? 'admin' : memberships.some(m => m.status === 'active') ? 'seller' : 'customer'; navigate(safeDestination(new URLSearchParams(location.search).get('next'),role), {replace:true});
    } catch (e) { setError(e.message); } finally { setPending(false); }
  }
  return <div className="auth-layout"><aside className="auth-story"><Brand /><div className="auth-story-content"><span className="auth-story-mark"><Store size={25} /></span><p className="auth-overline">WELCOME TO MATJARI</p><h2>Everything starts with a connection.</h2><p>Discover stores, connect with businesses, and manage your Matjari experience in one place.</p><div className="auth-story-note"><ShieldCheck size={20} /><span>One account for your Matjari experience</span></div></div><span className="auth-story-footer">Your marketplace, connected.</span></aside><section className="auth-panel"><div className="auth-top"><Link to="/" className="auth-back"><ArrowLeft size={17} /> Back to marketplace</Link><ThemeToggle /></div><div className="auth-main"><div className="auth-mobile-brand"><Brand /></div><span className="auth-kicker">{register ? 'GET STARTED' : 'WELCOME BACK'}</span><h1>{register ? 'Create your account' : 'Sign in to Matjari'}</h1><p className="auth-subtitle">{register ? 'Join Matjari with a few simple details.' : 'Enter your details to continue to your account.'}</p>{location.state?.registered && !register && <div role="status" className="auth-success">Your account is ready. Sign in to continue.</div>}<form className="auth-form" onSubmit={submit}>
    {register && <label>Full name<input name="fullName" autoComplete="name" placeholder="Your full name" maxLength={160} required /></label>}
    <label>Email address<input name="email" type="email" autoComplete="email" placeholder="you@example.com" maxLength={254} required /></label>
    <label>Password<div className="auth-password"><input name="password" type={visible ? 'text' : 'password'} autoComplete={register ? 'new-password' : 'current-password'} placeholder={register ? 'Create a password' : 'Enter your password'} required /><button type="button" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={19} /> : <Eye size={19} />}</button></div>{register && <small>Use 12–72 UTF-8 bytes.</small>}</label>
    {register && <label>Confirm password<div className="auth-password"><input name="passwordConfirmation" type={showConfirmation ? 'text' : 'password'} autoComplete="new-password" placeholder="Repeat your password" required /><button type="button" aria-label={showConfirmation ? 'Hide password confirmation' : 'Show password confirmation'} onClick={() => setShowConfirmation(!showConfirmation)}>{showConfirmation ? <EyeOff size={19} /> : <Eye size={19} />}</button></div></label>}
    {error && <p role="alert" className="auth-error">{error}</p>}<button className="button auth-submit" disabled={pending}>{pending ? (register ? 'Creating account…' : 'Signing in…') : (register ? 'Create account' : 'Sign in')} {!pending && <ArrowRight size={18} />}</button></form><p className="auth-switch">{register ? 'Already have an account?' : 'New to Matjari?'} <Link to={`${register ? '/login' : '/register'}${location.search}`}>{register ? 'Sign in' : 'Create an account'}</Link></p></div><p className="auth-footnote">Matjari · Your marketplace, connected.</p></section></div>;
}
