// The ID stays constant when a store is renamed or its cover changes.
export function storeAccent(store) {
  const key = String(store.id ?? store.slug ?? '');
  let hash = 2166136261;
  for (const char of key) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  hash = (hash ^ (hash >>> 16)) >>> 0;
  return `hsl(${hash % 360} ${42 + ((hash >>> 9) % 22)}% 27%)`;
}

export function storeMonogram(name) {
  const words = String(name || '').match(/[\p{L}\p{N}]+/gu) || [];
  if (!words.length) return '•';
  const letters = words.length > 1 ? [Array.from(words[0])[0], Array.from(words[1])[0]] : Array.from(words[0]).slice(0, 2);
  return letters.join('').toLocaleUpperCase();
}
