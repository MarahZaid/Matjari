import { Package } from 'lucide-react';
import { DefaultProductImage, PublicProductImage, SellerProductImage } from './ProductControls.jsx';
import { defaultProductPhoto, orderedProduct } from './productGallery.js';

// The product's first photo, as the API sends it. Photos that shoppers cannot open (an inactive product
// or a suspended store) have a member-only address and need the merchant's token.
// Without one, `product` ({ id, name }) allows a default photo.
export function ProductThumb({ image, token, product, label }) {
  if (image?.url.startsWith('/api/products/')) return <PublicProductImage path={image.url} alt="" compact />;
  if (image && token) return <SellerProductImage path={image.url.replace(/^\/api/, '')} token={token} alt="" compact />;
  const photo = image ? null : defaultProductPhoto(product);
  if (photo) return <DefaultProductImage key={photo.src} photo={photo} alt="" compact label={label} />;
  return <span className="product-tile" aria-hidden="true"><Package size={22} strokeWidth={1.6} /></span>;
}

// The first products of an order in a list. An API that sends no preview leaves the row as it was.
export function OrderThumbs({ order, token }) {
  if (!order.itemPreview?.length) return null;
  return <span className="order-thumbs" aria-hidden="true">{order.itemPreview.map(item =>
    <ProductThumb key={item.productId} image={item.primaryImage} token={token} product={orderedProduct(item)} />)}</span>;
}

// Small thumbnails have no room for a label, so the list says it once.
export function IllustrativeNote({ products }) {
  return products.some(defaultProductPhoto) && <p className="photo-note">Photos here are illustrative and may differ from the product.</p>;
}
