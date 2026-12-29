// Answers kept in memory for a few minutes, so moving between the products of a store does not ask for the same store again.
// Nothing here is written to the browser's storage.
export function remembered(load, lifetime = 5 * 60 * 1000, now = Date.now) {
  const entries = new Map();
  return key => {
    const entry = entries.get(key);
    if (entry && entry.until > now()) return entry.value;
    const value = load(key);
    entries.set(key, { value, until: now() + lifetime });
    value.catch(() => { if (entries.get(key)?.value === value) entries.delete(key); });
    return value;
  };
}
