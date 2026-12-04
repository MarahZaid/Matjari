// Generated category photography is bundled with the app, not stored per store.
const categories = {
  books: 4,
  fashion: 4,
  other: 4,
  "food-grocery": 4,
  sports: 4,
  accessories: 4,
  beauty: 4,
  electronics: 4,
  "home-living": 4,
};
const baseUrl = import.meta.env?.BASE_URL || '/';
export const storeCoverGallery = Object.fromEntries(Object.entries(categories).map(([category, count]) => [
  category,
  Array.from({ length: count }, (_, index) => `${baseUrl}store-covers/${category}-${index + 1}.webp`),
]));

export function fallbackStoreCover(store) {
  const category = String(store.categorySlug || store.category || '').toLowerCase()
    .replaceAll('&', 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    .replace('home-and-living', 'home-living').replace('food-and-grocery', 'food-grocery');
  const gallery = storeCoverGallery[category];
  if (!gallery?.length) return '';
  const key = String(store.id ?? store.slug ?? '');
  // FNV-1a followed by an avalanche mixes the low bits even when category IDs
  // follow the same repeating pattern as store IDs.
  let hash = 2166136261;
  for (const char of key) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  hash ^= hash >>> 16; hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15; hash = Math.imul(hash, 0x846ca68b);
  hash ^= hash >>> 16;
  return gallery[(hash >>> 0) % gallery.length];
}
