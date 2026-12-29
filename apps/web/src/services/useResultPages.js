import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { apiRequest } from './api.js';
import { loadCurrent } from './products.js';
import { idGroups, nextPages, pageProducts, previousPages, readPages } from './resultPages.js';

export function useResultPages(scope) {
  const { key, pathname, search, state } = useLocation(), navigate = useNavigate();
  const pages = readPages(state?.results, scope), { cursor, ids } = pages.trail.at(-1);
  // ScrollPosition brings the start of the results into view once the new entry is in place.
  const open = (trail, total) => navigate({ pathname, search }, { state: { results: { scope, trail, total }, scrollTo: 'results' } });
  return {
    key, cursor, number: pages.trail.length, total: pages.total,
    products: () => ids ?? pageProducts(key),
    next: (nextCursor, found, total) => open(nextPages(pages, nextCursor, found), total),
    previous: total => open(previousPages(pages), total),
    restart: () => navigate({ pathname, search }, { replace: true, state: { scrollTo: 'results' } }),
  };
}

// The products of a page whose search has ended, in their old order. Those no longer on sale are left out.
export function useSavedProducts(ids) {
  const [result, setResult] = useState(null);
  const groups = idGroups(ids).join('|');
  useEffect(() => {
    if (!groups) return;
    const controller = new AbortController();
    loadCurrent(async signal => (await Promise.all(groups.split('|').map(group => apiRequest(`/product-previews?ids=${group}`, { signal })))).flatMap(page => page.products),
      controller.signal, value => setResult({ groups, ...value }));
    return () => controller.abort();
  }, [groups]);
  return result?.groups === groups ? result : { loading: Boolean(groups) };
}
