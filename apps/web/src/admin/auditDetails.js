const storeFields = new Set(['name', 'slug', 'description', 'currency', 'storeCategoryId']);

// Only a store edit can expose these field names; values are never displayed.
export function storeChangedFieldSummary(log) {
  if (log?.entityType !== 'store' || log?.action !== 'store_updated' || !Array.isArray(log.details?.fields)) return '';
  const fields = [...new Set(log.details.fields.filter(field => typeof field === 'string' && storeFields.has(field)))];
  return fields.length ? `Changed: ${fields.join(', ')}` : '';
}
