const storeFields = new Set(['name', 'slug', 'description', 'currency', 'storeCategoryId']);

// Only a store edit can expose these field names; values are never displayed.
export function storeChangedFieldSummary(log) {
  if (log?.entityType !== 'store' || log?.action !== 'store_updated' || !Array.isArray(log.details?.fields)) return '';
  const fields = [...new Set(log.details.fields.filter(field => typeof field === 'string' && storeFields.has(field)))];
  return fields.length ? `Changed: ${fields.join(', ')}` : '';
}

const changedFields = { product_category: ['name', 'slug'], product: ['name', 'sku', 'description', 'price', 'categoryId', 'active'] };
const whole = Number.isSafeInteger;

function stockChange({ quantityDelta: delta, beforeOnHand: before, afterOnHand: after, initialQuantity: initial } = {}) {
  if (whole(delta)) return `Stock ${delta > 0 ? '+' : ''}${delta}${whole(before) && whole(after) ? ` (${before} to ${after})` : ''}`;
  return whole(initial) ? `Starting stock ${initial}` : '';
}

// Every other detail the API is willing to share: which fields changed, stock quantities, and the store.
export function auditSummary(log) {
  const store = storeChangedFieldSummary(log);
  if (store) return store;
  const known = Object.hasOwn(changedFields, log?.entityType) && changedFields[log.entityType];
  if (!known) return '';
  const fields = Array.isArray(log.details?.changedFields) ? log.details.changedFields.filter(field => known.includes(field)) : [];
  return [fields.length && `Changed: ${fields.join(', ')}`, log.entityType === 'product' && stockChange(log.details), /^\d+$/.test(String(log.details?.storeId ?? '')) && `Store #${log.details.storeId}`].filter(Boolean).join('. ');
}

export function actionTone(log) {
  const action = String(log?.action || '');
  if (/(deleted|removed)$/.test(action) || ['suspended', 'disabled'].includes(log?.details?.to)) return 'bad';
  return /(created|uploaded)$/.test(action) || log?.details?.to === 'active' ? 'good' : 'info';
}
