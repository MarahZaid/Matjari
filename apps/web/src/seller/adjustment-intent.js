const prefix = 'matjari-stock-intent-v1:';
const fields = ['actorId', 'tenantId', 'storeId', 'productId'];
const validId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)
  && BigInt(value) <= 18446744073709551615n;
const validKey = key => typeof key === 'string' && /^[A-Za-z0-9._~-]{1,128}$/.test(key);

function storageKey(scope) {
  if (!scope || !fields.every(field => validId(scope[field]))) throw new Error('Invalid adjustment workspace.');
  return prefix + fields.map(field => scope[field]).join(':');
}

export function adjustmentPayload(action, amount, note) {
  if (!['restock', 'reduce'].includes(action) || !/^\d{1,10}$/.test(amount)
    || Number(amount) < 1 || Number(amount) > 4294967295) throw new Error('Enter a whole quantity from 1 to 4,294,967,295.');
  const normalized = note.trim();
  if ([...normalized].length > 500 || /\p{Surrogate}/u.test(normalized) || (action === 'reduce' && !normalized)) {
    throw new Error('Use a note of up to 500 characters. A note is required for a reduction.');
  }
  return { quantityDelta: Number(amount) * (action === 'reduce' ? -1 : 1), note: normalized || null };
}

function validate(record, scope) {
  if (!record || typeof record !== 'object' || Object.keys(record).length !== 7
    || !fields.every(field => record[field] === scope[field]) || !validKey(record.key)
    || !Number.isInteger(record.quantityDelta) || record.quantityDelta === 0 || Math.abs(record.quantityDelta) > 4294967295
    || (record.note !== null && (typeof record.note !== 'string' || !record.note || record.note !== record.note.trim()
      || [...record.note].length > 500 || /\p{Surrogate}/u.test(record.note)))
    || (record.quantityDelta < 0 && !record.note)) throw new Error('Stored adjustment recovery data is invalid.');
  return Object.freeze(record);
}

export function readAdjustment(storage, scope) {
  const raw = storage.getItem(storageKey(scope));
  if (raw === null) return null;
  try { return validate(JSON.parse(raw), scope); }
  catch { throw new Error('Stored adjustment recovery data is invalid. Resolve it before submitting another adjustment.'); }
}

export function clearAdjustmentRecovery(storage) {
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (key?.startsWith(prefix)) storage.removeItem(key);
  }
}

const active = new Set();
function generateKey() {
  return globalThis.crypto.randomUUID?.()
    ?? Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
}

export async function sendAdjustment({ storage, scope, payload, retry = false, send, onConfirmed, makeKey = generateKey }) {
  const id = storageKey(scope);
  if (active.has(id)) throw new Error('An adjustment is already in progress.');
  active.add(id);
  try {
    const saved = readAdjustment(storage, scope);
    if (retry !== Boolean(saved)) throw new Error(saved ? 'Retry the unresolved adjustment first.' : 'No unresolved adjustment to retry.');
    const record = saved || validate({
      ...Object.fromEntries(fields.map(field => [field, scope[field]])), ...payload, key: makeKey(),
    }, scope);
    if (!retry) {
      try { storage.setItem(id, JSON.stringify(record)); }
      catch { throw new Error('Recovery storage is unavailable. The adjustment was not submitted.'); }
    }
    const { quantityDelta, note, key } = record;
    try {
      await send(note === null ? { quantityDelta } : { quantityDelta, note }, key);
    } catch (error) {
      const rejected = [400, 401, 403, 404].includes(error.status)
        || (error.status === 409 && error.message !== 'Idempotency key was used for another adjustment');
      if (!retry && rejected && readAdjustment(storage, scope)?.key === key) storage.removeItem(id);
      throw error;
    }
    try {
      if (readAdjustment(storage, scope)?.key === key) storage.removeItem(id);
    } finally {
      onConfirmed?.();
    }
  } finally {
    active.delete(id);
  }
}

export function submitAdjustment({ onAttempt, preparePayload, ...options }) {
  onAttempt();
  return sendAdjustment({
    ...options,
    payload: options.retry ? undefined : preparePayload(),
  });
}
