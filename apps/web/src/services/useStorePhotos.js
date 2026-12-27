import { useMemo } from 'react';
import { publicStore } from './products.js';
import { useProductRequest } from './useProductRequest.js';

// Merchant products and cart lines carry no image (contracts C-13 and C-08), but the store's public list does.
// One request covers the 100 newest products on sale; a failure only leaves neutral tiles.
export function useStorePhotos(slug, revision = 0) {
  const { data } = useProductRequest(slug ? `${publicStore(slug)}/products?sort=newest&limit=100` : null, undefined, revision);
  return useMemo(() => new Map((data?.products || []).filter(product => product.primaryImage).map(product => [String(product.id), product.primaryImage.url])), [data]);
}
