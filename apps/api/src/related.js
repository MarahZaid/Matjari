// The first step of choosing similar products: which of the candidates are close enough to be worth sending. The order is
// the one of pickRelated() in apps/web/src/services/relatedProducts.js (shared words, then the same currency and the nearest
// price). The website still makes the final choice, because only it knows the photos.
// tests/related.test.js checks on the generated catalogue that a short list leads to the same four products.
const words = name => new Set((String(name).toLowerCase().match(/\p{L}+/gu) || []).filter(word => word.length > 2 && word !== 'model'));

export function closestProducts(product, candidates, limit) {
  const wanted = words(product.name);
  return candidates.filter(item => item.id !== product.id && item.store.slug !== product.store.slug).map(item => ({
    item, shared: [...words(item.name)].filter(word => wanted.has(word)).length,
    distance: item.currency === product.currency ? Math.abs(Number(item.price) - Number(product.price)) : Infinity,
  })).sort((a, b) => b.shared - a.shared || (a.distance === b.distance ? 0 : a.distance - b.distance)).slice(0, limit).map(entry => entry.item);
}
