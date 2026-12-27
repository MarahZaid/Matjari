import { useCallback, useEffect, useState } from 'react';
import { api, apiMode } from '../services/api';
import { clearAdjustmentRecovery } from '../seller/adjustment-intent.js';
import { AuthContext } from './context';
import { shoppingApi } from '../services/shopping.js';
const key = 'matjari-token';
export default function AuthProvider({ children }) {
  const [token, setToken] = useState(() => apiMode ? sessionStorage.getItem(key) : null);
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(Boolean(token));
  const [error, setError] = useState('');
  const expireSession = useCallback(() => { sessionStorage.removeItem(key); setToken(null); setSession(null); setLoading(false); }, []);
  useEffect(() => {
    if (!token) return;
    let live = true;
    api.me(token).then(result => { if (live) { setSession(result); setLoading(false); setError(''); } }).catch(e => { if (!live) return; if (e.status === 401) expireSession(); else { setError(e.message); setLoading(false); } });
    return () => { live = false; };
  }, [token, expireSession]);
  // Leave locally at once, so no page keeps showing private data, then revoke on the server.
  async function signOut() {
    const ending = token;
    try { clearAdjustmentRecovery(sessionStorage); } finally { expireSession(); }
    if (!apiMode || !ending) return;
    try {
      await shoppingApi.logout(ending);
    } catch (e) {
      if (e.status !== 401) console.warn('Server session revocation failed:', e.message);
    }
  }
  // After the account gained a membership, for example by opening a business.
  async function refreshSession() {
    const identity = await api.me(token);
    setSession(identity);
    return identity;
  }
  async function signIn(credentials) {
    const result = await api.login(credentials);
    const identity = await api.me(result.token);
    sessionStorage.setItem(key, result.token); setSession(identity); setToken(result.token); setError('');
    return identity;
  }
  return <AuthContext.Provider value={{ apiMode, token, session, loading, error, signIn, signOut, refreshSession }}>{children}</AuthContext.Provider>;
}
