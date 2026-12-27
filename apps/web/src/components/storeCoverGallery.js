// Category photography is bundled with the app, not stored per store. Credits: public/store-covers/README.md.
const categories = ['books', 'fashion', 'other', 'food-grocery', 'sports', 'accessories', 'beauty', 'electronics', 'home-living'];
const coversPerCategory = 16;
const baseUrl = import.meta.env?.BASE_URL || '/';
export const storeCoverGallery = Object.fromEntries(categories.map(category => [
  category,
  Array.from({ length: coversPerCategory }, (_, index) => `${baseUrl}store-covers/${category}-${index + 1}.webp`),
]));

export function fallbackStoreCover(store) {
  const category = String(store.categorySlug || store.category || '').toLowerCase()
    .replaceAll('&', 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    .replace('home-and-living', 'home-living').replace('food-and-grocery', 'food-grocery');
  const gallery = storeCoverGallery[category];
  if (!gallery?.length) return '';
  const key = String(store.id ?? store.slug ?? '');
  if (/^\d+$/.test(key)) {
    // Database IDs are sequential. Multiplying by this constant and keeping the top bits walks round the
    // gallery, so shares stay equal and stores created close together rarely repeat a picture. The value was
    // picked by testing ID gaps of 1 to 24; changing it, or the gallery size, reassigns every default cover.
    return gallery[Math.floor((Math.imul(Number(key), 2665987631) >>> 0) / 2 ** 32 * gallery.length)];
  }
  // Other IDs: FNV-1a followed by an avalanche.
  let hash = 2166136261;
  for (const char of key) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  hash ^= hash >>> 16; hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15; hash = Math.imul(hash, 0x846ca68b);
  hash ^= hash >>> 16;
  return gallery[(hash >>> 0) % gallery.length];
}
