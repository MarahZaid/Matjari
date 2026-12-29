import { useEffect, useState } from 'react';
import { api, apiMode } from './api.js';

// The header, home page, directory and store form all need this short list: fetch it once per visit.
let request;
const load = () => (request ??= api.storeCategories().then(result => result.categories).catch(error => { request = undefined; throw error; }));

export function useStoreCategories() {
  const [state, setState] = useState({ categories: [], error: '', loading: apiMode });
  useEffect(() => {
    if (!apiMode) return;
    let live = true;
    load().then(categories => { if (live) setState({ categories, error: '' }); }, error => { if (live) setState({ categories: [], error: error.message }); });
    return () => { live = false; };
  }, []);
  return state;
}
