import { base } from '../services/api.js';
import { defaultProductPhoto } from './productGallery.js';

export const mediaUrl = path => /^\/api\/products\/\d+\/media\/\d+(?:\?v=\d+)?$/.test(path || '') ? `${base}${path}` : '';

// The photos of the product page, in the merchant's order. A stock photo stands in only when there is no upload, and
// always alone: photos of other items of the same type are not more views of this product.
export function productPhotos(product) {
  const uploads = (product.images?.length ? product.images : [product.primaryImage])
    .map(image => ({ key: image?.id ?? image?.url, src: mediaUrl(image?.url) })).filter(photo => photo.src);
  if (uploads.length) return uploads.map((photo, i) => ({ ...photo, alt: uploads.length > 1 ? `${product.name}, photo ${i + 1} of ${uploads.length}` : product.name }));
  const stock = product.primaryImage || product.images?.length ? null : defaultProductPhoto(product);
  return stock ? [{ key: stock.src, src: stock.src, srcSet: stock.srcSet, full: stock.src.replace('-400.', '-800.'), width: 800, height: 600, illustrative: true, alt: `Illustrative photo of ${stock.type}, not supplied by the store` }] : [];
}
