import { defaultProductPhoto } from '../components/productGallery.js';

const words = name => new Set((String(name).toLowerCase().match(/\p{L}+/gu) || []).filter(word => word.length > 2 && word !== 'model'));
// The stock photo a product is shown with. A merchant's own photo, or none, never counts as a repetition.
const stockPhoto = product => product.primaryImage ? null : defaultProductPhoto(product)?.src ?? null;

// Chooses from one page of the same marketplace category: products on sale in other stores, the most similar name first,
// then the same currency and the nearest price. Among equally similar names, a stock photo that is not on the page yet
// comes before a repeated one, and no store gets more than two places while others can fill them.
export function pickRelated(product, candidates, count = 4) {
  const wanted = words(product.name), seen = new Set([String(product.id)]);
  const left = candidates.filter(item => {
    const id = String(item.id), fits = !seen.has(id) && item.store.slug !== product.store.slug && item.availability === 'IN_STOCK';
    seen.add(id);
    return fits;
  }).map(item => ({
    item, photo: stockPhoto(item),
    shared: [...words(item.name)].filter(word => wanted.has(word)).length,
    distance: item.currency === product.currency ? Math.abs(Number(item.price) - Number(product.price)) : Infinity,
  })).sort((a, b) => b.shared - a.shared || (a.distance === b.distance ? 0 : a.distance - b.distance));
  const photos = new Set([stockPhoto(product)]), perStore = new Map(), chosen = [];
  photos.delete(null);
  while (chosen.length < count && left.length) {
    const alike = left.filter(entry => entry.shared === left[0].shared);
    const fresh = entry => !photos.has(entry.photo), room = entry => (perStore.get(entry.item.store.slug) || 0) < 2;
    const next = alike.find(entry => fresh(entry) && room(entry)) ?? alike.find(fresh) ?? alike.find(room) ?? alike[0];
    left.splice(left.indexOf(next), 1);
    if (next.photo) photos.add(next.photo);
    perStore.set(next.item.store.slug, (perStore.get(next.item.store.slug) || 0) + 1);
    chosen.push(next.item);
  }
  return chosen;
}
