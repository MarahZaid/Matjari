import { useEffect, useState } from 'react';
import { apiRequest } from './api.js';
import { takeEarly } from './early.js';
import { loadCurrent } from './products.js';

export function useProductRequest(path, token, revision = 0) {
  const [result, setResult] = useState(null);
  const key = JSON.stringify([path, token, revision]);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    loadCurrent(signal => (!token && takeEarly(path)) || apiRequest(path, { token, signal }), controller.signal, value => setResult({ key, ...value }));
    return () => controller.abort();
  }, [key, path, token]);
  return result?.key === key ? result : { loading: Boolean(path) };
}
