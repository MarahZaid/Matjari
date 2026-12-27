import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Boxes, ChartNoAxesCombined, PackageCheck, Store } from 'lucide-react';
import { useAuth } from '../auth/context';
import { apiMode, apiRequest } from '../services/api';
import { useStoreCategories } from '../services/useStoreCategories.js';

// Self-service onboarding (contract C-02) has no API route yet. The form stays off until one exists.
const signupEnabled = import.meta.env.VITE_MERCHANT_SIGNUP === '1';
const points = [
  [Store, 'One business, several stores', 'Give each store its own name, address, category and currency.'],
  [Boxes, 'Stock that stays correct', 'Orders reserve stock as they arrive, and every adjustment is recorded.'],
  [PackageCheck, 'Orders from placed to delivered', 'Confirm, process, ship and deliver from a single list.'],
  [ChartNoAxesCombined, 'Your own figures', 'Sales are kept per store and per currency, never mixed.'],
];

function Application() {
  const { token } = useAuth(), { categories } = useStoreCategories();
  const [state, setState] = useState({});
  async function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setState({ busy: true });
    try {
      await apiRequest('/merchant/onboarding', { method: 'POST', token, body: { ...values, currency: values.currency.toUpperCase() } });
      setState({ done: true });
    } catch (error) { setState({ error: error.status === 404 ? 'The server does not accept merchant applications yet.' : error.message }); }
  }
  if (state.done) return <div role="status" className="notice good">Your business was created. <a className="text-link" href="/seller/dashboard">Open the merchant workspace</a></div>;
  return <form className="auth-form" onSubmit={submit}>
    <label>Business name<input name="businessName" maxLength={160} required /></label>
    <label>First store name<input name="storeName" maxLength={160} required /></label>
    <label>Store address<input name="storeSlug" pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={160} placeholder="my-store" required /><small>Lowercase letters, numbers and single hyphens.</small></label>
    <label>Category<select name="storeCategoryId" required defaultValue=""><option value="" disabled>Choose a category</option>{categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
    <label>Currency<input name="currency" pattern="[A-Za-z]{3}" maxLength={3} placeholder="USD" required /></label>
    {state.error && <p role="alert" className="auth-error">{state.error}</p>}
    <button className="button" disabled={state.busy}>{state.busy ? 'Creating…' : 'Create my business'}</button>
  </form>;
}

function NextStep() {
  const { session } = useAuth();
  if (!apiMode) return <><h2>Try the merchant workspace</h2><p>This is a demonstration. Sign in with a seller demo account to manage sample stores, products and orders.</p><Link className="button" to="/login?next=/seller/dashboard">Choose a seller account</Link></>;
  if (session?.memberships.some(m => m.status === 'active')) return <><h2>You already sell here</h2><p>Your account belongs to a business. Add stores and products from your workspace.</p><Link className="button" to="/seller/dashboard">Open merchant workspace</Link></>;
  if (session && signupEnabled) return <><h2>Tell us about your business</h2><Application /></>;
  return <><h2>How to start</h2><p>Merchant access is set up by a platform administrator, who creates your business and links it to your account. Applying online is not available yet.</p>
    {session ? <p>Give the administrator this account email: <strong>{session.user.email}</strong></p> : <><p>Create your account first, so there is something to link.</p><Link className="button" to="/register">Create an account</Link></>}</>;
}

export default function Sell() {
  return <div className="container page sell-layout">
    <div><h1>Sell on Matjari</h1><p style={{ fontSize: 18, marginTop: 12, maxWidth: '52ch' }}>Put your products next to other independent stores, and keep control of your own prices, stock and orders.</p>
      <ul className="sell-steps">{points.map(([Icon, title, text]) => <li key={title}><Icon size={22} aria-hidden="true" /><h3>{title}</h3><p>{text}</p></li>)}</ul></div>
    <aside className="customer-card" style={{ display: 'grid', gap: 12, justifyItems: 'start' }}><NextStep /></aside>
  </div>;
}
