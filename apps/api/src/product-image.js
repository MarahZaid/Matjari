// Replacing an image keeps its ID, so the address also carries the time of the last change.
// A cached copy (contract C-12) is then never shown in place of a newer image.
export const imageKey = alias => `CONCAT(${alias}.id, ':', LEFT(DATE_FORMAT(${alias}.updated_at, '%Y%m%d%H%i%s%f'), 17))`;

// The first image of a product row, as one column of a list query.
export const primaryImageColumn = (scope, productId = `${scope}.id`) => `(SELECT ${imageKey('m')} FROM product_media m
    WHERE m.tenant_id = ${scope}.tenant_id AND m.store_id = ${scope}.store_id AND m.product_id = ${productId}
    ORDER BY m.position LIMIT 1) AS primaryImageKey`;

// The key is "id:version", or null when the product has no image.
export function productImage(productId, key, base = '/api') {
  if (key == null) return null;
  const [id, version] = String(key).split(':');
  return { id, url: `${base}/products/${productId}/media/${id}${version ? `?v=${version}` : ''}` };
}

// Shoppers' address when the image is public; otherwise the one that needs a signed-in member.
export function merchantImage(row, tenantId, storeId) {
  const isPublic = Boolean(row.active) && row.storeStatus === 'active';
  return productImage(row.id, row.primaryImageKey, isPublic ? '/api' : `/api/tenants/${tenantId}/stores/${storeId}`);
}
