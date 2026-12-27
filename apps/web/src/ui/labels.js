const tones = {
  good: ['active', 'delivered', 'paid', 'succeeded', 'completed', 'published', 'in stock', 'resolved', 'owner'],
  wait: ['pending', 'processing', 'unpaid', 'draft', 'low stock', 'pending payment'],
  bad: ['suspended', 'cancelled', 'canceled', 'failed', 'out of stock', 'firing', 'critical', 'disabled'],
  info: ['confirmed', 'shipped', 'fulfilled', 'refunded'],
};
export const badgeTone = value => Object.keys(tones).find(tone => tones[tone].includes(String(value).toLowerCase())) || '';
export const readable = value => String(value ?? '').replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
export const orderSteps = ['pending', 'confirmed', 'processing', 'shipped', 'delivered'];
export const orderStatuses = [...orderSteps, 'cancelled'];
const dayFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const format = (formatter, value) => { const date = new Date(value); return value && !Number.isNaN(date.getTime()) ? formatter.format(date) : '—'; };
export const day = value => format(dayFormat, value);
export const dayTime = value => format(timeFormat, value);
