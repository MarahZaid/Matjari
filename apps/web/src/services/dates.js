const day = 86400000;
const iso = time => new Date(time).toISOString().slice(0, 10);
const valid = value => /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && iso(Date.parse(value)) === value;
export const lastDays = (count, now = Date.now()) => ({ from: iso(now - (count - 1) * day), to: iso(now) });
export function periodError({ from, to }, limit) {
  if (!valid(from) || !valid(to)) return 'Choose a valid start and end date.';
  if (from > to) return 'The start date must be on or before the end date.';
  return Date.parse(to) - Date.parse(from) >= limit * day ? `Choose up to ${limit} days, including both dates.` : '';
}
// The server omits days without rows; the chart needs every day of the period.
export function fillDays({ from, to }, rows, value) {
  const known = new Map(rows.map(row => [row.date, value(row)])), days = [];
  for (let time = Date.parse(from); time <= Date.parse(to); time += day) days.push({ label: iso(time), value: known.get(iso(time)) ?? 0 });
  return days;
}
