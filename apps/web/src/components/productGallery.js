// Default photographs for the synthetic catalogue, bundled with the app. Credits: public/product-images/README.md.
// The keys are the 36 product types of database/completion/generate.py; the values count the photos of each type.
export const productPhotoCounts = {
  'cotton-shirt': 12, 'linen-trousers': 9, 'wool-jacket': 10, 'everyday-scarf': 12,
  'desk-lamp': 10, 'ceramic-bowl': 10, 'cotton-towel': 10, 'oak-shelf': 9,
  'usb-cable': 9, 'wireless-mouse': 9, 'phone-stand': 11, headphones: 9,
  'hand-cream': 9, 'face-cleanser': 10, 'hair-brush': 8, 'soap-bar': 10,
  notebook: 10, 'travel-journal': 9, 'history-book': 9, 'sketch-pad': 9,
  'canvas-bag': 10, 'leather-belt': 10, 'key-holder': 9, 'watch-strap': 11,
  'yoga-mat': 9, 'water-bottle': 8, 'training-gloves': 6, 'jump-rope': 6,
  'olive-oil': 10, 'coffee-beans': 10, 'date-syrup': 9, 'herbal-tea': 10,
  'storage-box': 9, 'reusable-cup': 9, umbrella: 10, 'desk-organizer': 10,
};
const baseUrl = import.meta.env?.BASE_URL || '/';

// Only generated names ("Headphones / Model 60") match. A product a merchant named "Headphones" is a real
// listing, and showing a stock photo for it could mislead a shopper.
const generatedName = /^(.+) \/ Model \d+$/;

// The generated product's type ("Headphones") and its key here, or null for every other product.
export function generatedProduct(product) {
  const type = generatedName.exec(product?.name ?? '')?.[1];
  const slug = type?.toLowerCase().replaceAll(' ', '-');
  return slug && Object.hasOwn(productPhotoCounts, slug) ? { type, slug } : null;
}

export function defaultProductPhoto(product) {
  const generated = generatedProduct(product);
  if (!generated || product.id == null) return null;
  const { type, slug } = generated;
  // Neighbouring products should differ. This constant gave the fewest repeats on the pages shoppers see (home, stores,
  // categories and searches, in every sort order). Changing it, or a count, reassigns the default photos.
  const number = Math.floor((Math.imul(Number(product.id), 2336576667) >>> 0) / 2 ** 32 * productPhotoCounts[slug]) + 1;
  const path = `${baseUrl}product-images/${slug}-${number}`;
  return { type: type.toLowerCase().replace('usb', 'USB'), src: `${path}-400.webp`, srcSet: `${path}-400.webp 400w, ${path}-800.webp 800w` };
}

// Order items carry the product's ID and the name recorded with the order.
export const orderedProduct = item => ({ id: item.productId, name: item.name });
// The ordered products without an uploaded photo, for the note about illustrative photos.
export const withoutPhoto = items => (items || []).filter(item => !item.primaryImage).map(orderedProduct);
