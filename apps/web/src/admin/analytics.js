import { apiRequest } from '../services/api.js';

const day = 86400000;
const isoDate = time => new Date(time).toISOString().slice(0, 10);

export function defaultRange(now = Date.now()) {
  return { from: isoDate(now - 29 * day), to: isoDate(now) };
}

function validDate(value) {
  return /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && isoDate(Date.parse(value)) === value;
}

export function rangeError({ from, to }) {
  if (!validDate(from) || !validDate(to)) return 'Choose a valid start and end date.';
  if (from > to) return 'The start date must be on or before the end date.';
  if (Date.parse(to) - Date.parse(from) >= 90 * day) return 'Choose up to 90 days, including both dates.';
  return '';
}

export async function loadAnalytics(range, token, signal, onResult) {
  const error = rangeError(range);
  if (error) throw new Error(error);
  const query = new URLSearchParams({ from: range.from, to: range.to });
  await Promise.all(['overview', 'events', 'trends'].map(async section => {
    let result;
    try {
      const data = await apiRequest(`/admin/analytics/${section}?${query}`, { token, signal });
      result = { data };
    } catch (error) {
      result = { error };
    }
    if (!signal.aborted) onResult(section, result);
  }));
}
