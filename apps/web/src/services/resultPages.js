// Which page of results a shopper is on. The API continues a list from an opaque cursor, so the trail of cursors is kept
// in the browser's history entry, not in the address: Back, Forward and a reload ask for that same page, in one request.
export const firstPage = { trail: [{ cursor: '' }], total: undefined };

// Whatever the entry holds may be from another search or an older version of the website. Then it is the first page.
export function readPages(saved, scope) {
  const valid = saved?.scope === scope && Array.isArray(saved.trail) && saved.trail.length > 0
    && saved.trail.every((page, i) => typeof page?.cursor === 'string' && !page.cursor === !i);
  return valid ? { trail: saved.trail, total: Number.isSafeInteger(saved.total) ? saved.total : undefined } : firstPage;
}
export const nextPages = ({ trail }, cursor, ids) => [...trail.slice(0, -1), { ...trail.at(-1), ids }, { cursor }];
export const previousPages = ({ trail }) => trail.length > 1 ? trail.slice(0, -1) : trail;

// The product IDs of each page opened, by history entry. A ranked search ends after a minute, and its cursors with it;
// the IDs still bring back the same products, with the price and stock of now.
const KEY = 'matjari-result-pages', limit = 50;
const stored = () => { try { return globalThis.sessionStorage; } catch { return undefined; } };
function read(store) {
  try { const value = JSON.parse(store.getItem(KEY)); return Array.isArray(value) ? value.filter(Array.isArray) : []; } catch { return []; }
}
export function rememberPage(key, ids, store = stored()) {
  try { store.setItem(KEY, JSON.stringify([...read(store).filter(([other]) => other !== key), [key, ids]].slice(-limit))); } catch { /* Only an ended search needs them. */ }
}
export const pageProducts = (key, store = stored()) => read(store).find(([other]) => other === key)?.[1];

// The preview route takes eight IDs at a time and records no visit.
export function idGroups(ids, size = 8) {
  const valid = Array.isArray(ids) ? [...new Set(ids.filter(id => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id)))].slice(0, 100) : [];
  return Array.from({ length: Math.ceil(valid.length / size) }, (_, i) => valid.slice(i * size, i * size + size).join());
}
