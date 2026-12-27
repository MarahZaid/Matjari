// Only server-selected, allowlisted fields. Never store search text, addresses,
// tokens, or other personal information. Transactional callers must await this.
const types = new Set(['page_view','product_view','search','add_to_cart','checkout_started','purchase','order_cancelled']);
export function recordEvent(db, type, { tenantId = null, storeId = null, metadata = null } = {}) {
  if (!types.has(type)) throw new Error('Unsupported event type');
  return db.execute('INSERT INTO events (tenant_id,store_id,event_type,metadata) VALUES (?,?,?,?)',
    [tenantId,storeId,type,metadata === null ? null : JSON.stringify(metadata)]);
}

// GET events are observational, not necessary for a successful catalogue read.
// Logging failure does not take the marketplace down.
export function publicEventRecorder(db, logError) {
  return async (type, scope) => {
    try { await recordEvent(db,type,scope); }
    catch { logError('Public analytics event could not be recorded'); }
  };
}
