const storeFields = new Set(['name', 'slug', 'description', 'currency', 'storeCategoryId']);

// Only a store edit can expose these field names; values are never displayed.
export function storeChangedFieldSummary(log) {
  if (log?.entityType !== 'store' || log?.action !== 'store_updated' || !Array.isArray(log.details?.fields)) return '';
  const fields = [...new Set(log.details.fields.filter(field => typeof field === 'string' && storeFields.has(field)))];
  return fields.length ? `Changed: ${fields.join(', ')}` : '';
}

// Every other detail the API is willing to share: which fields of a category changed, and its store.
export function auditSummary(log) {
  const store = storeChangedFieldSummary(log);
  if (store) return store;
  if (log?.entityType !== 'product_category') return '';
  const fields = Array.isArray(log.details?.changedFields) ? log.details.changedFields.filter(field => field === 'name' || field === 'slug') : [];
  return [fields.length && `Changed: ${fields.join(', ')}`, /^\d+$/.test(String(log.details?.storeId ?? '')) && `Store #${log.details.storeId}`].filter(Boolean).join('. ');
}

export function actionTone(log) {
  const action = String(log?.action || '');
  if (/(deleted|removed)$/.test(action) || ['suspended', 'disabled'].includes(log?.details?.to)) return 'bad';
  return /(created|uploaded)$/.test(action) || log?.details?.to === 'active' ? 'good' : 'info';
}
