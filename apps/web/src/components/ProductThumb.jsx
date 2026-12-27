import { Package } from 'lucide-react';
import { PublicProductImage, SellerProductImage } from './ProductControls.jsx';

// The product's first photo, as the API sends it. Photos that shoppers cannot open (an inactive product
// or a suspended store) have a member-only address and need the merchant's token.
export function ProductThumb({ image, token }) {
  if (image?.url.startsWith('/api/products/')) return <PublicProductImage path={image.url} alt="" compact />;
  if (image && token) return <SellerProductImage path={image.url.replace(/^\/api/, '')} token={token} alt="" compact />;
  return <span className="product-tile" aria-hidden="true"><Package size={22} strokeWidth={1.6} /></span>;
}
