// Products opened in this browser: only their IDs are stored, newest first.
export const RECENT_KEY = 'matjari-recently-viewed';
const limit = 8;
const validId = id => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id);

function storage() {
  try { return globalThis.localStorage; } catch { return undefined; }
}
function write(ids, store) {
  try {
    if (ids.length) store.setItem(RECENT_KEY, JSON.stringify(ids)); else store.removeItem(RECENT_KEY);
  } catch { /* The list is a convenience; the page works without it. */ }
  return ids;
}
export function readRecent(store = storage()) {
  try {
    const value = JSON.parse(store.getItem(RECENT_KEY));
    return Array.isArray(value) ? [...new Set(value.filter(validId))].slice(0, limit) : [];
  } catch { return []; }
}
export function rememberProduct(id, store = storage()) {
  const known = readRecent(store);
  return validId(String(id)) ? write([String(id), ...known.filter(other => other !== String(id))].slice(0, limit), store) : known;
}
export const forgetProduct = (id, store = storage()) => write(readRecent(store).filter(other => other !== String(id)), store);
export const clearRecent = (store = storage()) => write([], store);
