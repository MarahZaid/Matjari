export const readAlias = 'matjari-products-read';
export const writeAlias = 'matjari-products-write';
export const versionedIndex = /^matjari-products-v[0-9]{3,9}$/;
// A test database gets its own index names, so it can never touch the index of the shared catalogue.
export function indexNames(suffix = '') {
  if (!/^(?:-[a-z]{2,12})?$/.test(suffix)) throw new Error('Invalid index name suffix');
  const prefix = `matjari-products${suffix}`;
  return { read: `${prefix}-read`, write: `${prefix}-write`, version: n => `${prefix}-v${String(n).padStart(3, '0')}`,
    pattern: new RegExp(`^${prefix}-v([0-9]{3,9})$`) };
}
export const uint = (value, zero = false) => typeof value === 'string'
  && /^(0|[1-9][0-9]{0,19})$/.test(value) && (zero || value !== '0') && BigInt(value) <= 18446744073709551615n;
export const keyFor = ({ tenantId, storeId, productId }) => [tenantId, storeId, productId].join(':');

export const projectionColumns = `
  CAST(id AS CHAR) AS productId, CAST(tenant_id AS CHAR) AS tenantId,
  CAST(store_id AS CHAR) AS storeId, CAST(category_id AS CHAR) AS categoryId,
  CAST(search_revision AS CHAR) AS revision, name, description, CAST(price AS CHAR) AS price, currency,
  CONCAT(LEFT(DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z') AS createdAt`;

export function document(row, deleted = false) {
  const { tenantId, storeId, productId, revision } = row;
  if (![tenantId, storeId, productId].every(id => uint(id)) || !uint(revision, true)) throw new Error('Invalid search identity');
  const identity = { tenantId, storeId, productId, revision: revision.padStart(20, '0'),
    productSort: productId.padStart(20, '0'), deleted };
  if (deleted) return identity;
  const { name, description, categoryId, price, currency, createdAt } = row;
  if (typeof name !== 'string' || (description !== null && typeof description !== 'string')
    || (categoryId !== null && !uint(categoryId)) || !/^[0-9]{1,11}\.[0-9]{2}$/.test(price)
    || !/^[A-Z]{3}$/.test(currency) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(createdAt)) {
    throw new Error('Invalid search projection');
  }
  return { ...identity, name, description, categoryId, price, currency, createdAt,
    priceMinor: Number(BigInt(price.replace('.', ''))) };
}

const scope = 'tenant_id = CAST(? AS UNSIGNED) AND store_id = CAST(? AS UNSIGNED) AND id = CAST(? AS UNSIGNED)';

async function append(conn, row, deleted) {
  const payload = document(row, deleted);
  await conn.execute(`INSERT INTO product_search_outbox
    (tenant_id, store_id, product_id, revision, event_type, payload, available_at)
    VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))`, [row.tenantId, row.storeId, row.productId, row.revision,
    deleted ? 'tombstone' : 'upsert', JSON.stringify(payload)]);
}

export async function projectProduct(conn, { tenantId, storeId }, id, deleted = false) {
  const params = [tenantId, storeId, id];
  await conn.execute(`UPDATE products SET search_revision = search_revision + 1,
    updated_at = updated_at WHERE ${scope}`, params);
  const [[row]] = await conn.execute(`SELECT ${projectionColumns} FROM products WHERE ${scope}`, params);
  await append(conn, row, deleted);
}
