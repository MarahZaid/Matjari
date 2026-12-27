import { Package } from 'lucide-react';
import { PublicProductImage } from './ProductControls.jsx';

// The photo shoppers see. Products without a known public photo keep a neutral tile.
export function ProductThumb({ id, photos }) {
  const path = photos.get(String(id));
  return path ? <PublicProductImage path={path} alt="" compact /> : <span className="product-tile" aria-hidden="true"><Package size={22} strokeWidth={1.6} /></span>;
}
