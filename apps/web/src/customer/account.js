import { shoppingApi } from '../services/shopping.js';

export const addressFields = [
  ['label', 'Label', 60, false],
  ['recipientName', 'Recipient name', 160, true],
  ['line1', 'Street address', 255, true],
  ['line2', 'Address line 2', 255, false],
  ['city', 'City', 120, true],
  ['country', 'Country', 120, true],
  ['postalCode', 'Postal code', 30, false]
];

export function accountError(error) {
  if (error.status === 401) return 'Your session has expired. Please sign in again.';
  if (error.status === 403) return 'Customer access required.';
  return error.message || 'Unable to complete the request.';
}

// Ignore late responses even when the transport finishes after unmount.
export async function loadAccountSection(token, section, signal, publish) {
  try {
    const result = await shoppingApi[section](token);
    if (!signal.aborted) publish({ data: result[section] });
  } catch (error) {
    if (!signal.aborted) publish({ error: accountError(error) });
  }
}

export async function savePhone(token, value) {
  const phone = value.trim() || null;
  if (phone && (!/^[+\d ()-]{5,30}$/.test(phone) || phone.replace(/\D/g, '').length < 5)) {
    throw new Error('Enter at least five digits using numbers, spaces, +, - or parentheses.');
  }
  const { profile } = await shoppingApi.updateProfile(token, { phone });
  return profile;
}

export async function saveAddress(token, original, fields) {
  const body = {};
  for (const [key, label, limit, required] of addressFields) {
    // PUT replaces all fields. Only an explicit blank clears a stored value.
    const value = (fields.get(key) ?? original?.[key] ?? '').trim();
    if ((required && !value) || [...value].length > limit || /\p{Surrogate}/u.test(value)) {
      throw new Error('Check the ' + label.toLowerCase() + ' field.');
    }
    body[key] = value || null;
  }
  const result = original
    ? await shoppingApi.updateAddress(token, original.id, body)
    : await shoppingApi.createAddress(token, body);
  return result.address;
}
