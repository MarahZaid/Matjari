// Does an answer make sense by itself? A fast wrong answer must not become a good result.
import assert from 'node:assert/strict';
const count = n => assert(Number.isSafeInteger(n) && n >= 0, `not a count: ${n}`), money = x => assert.match(x, /^\d+\.\d{2}$/), sum = (rows, key) => rows.reduce((n, r) => n + r[key], 0);
const cents = x => BigInt(x.replace('.', '')), list = x => assert(Array.isArray(x), 'not a list');
const card = p => { assert(p.id && p.name && p.store?.slug); money(p.price); assert.match(p.currency, /^[A-Z]{3}$/); };
const products = b => { list(b.products); b.products.forEach(card); assert.equal(new Set(b.products.map(p => p.id)).size, b.products.length, 'a product appears twice'); assert(b.nextCursor === null || typeof b.nextCursor === 'string'); if (b.total !== undefined) { count(b.total); assert(b.total >= b.products.length); } };
export const answers = {
  overview(b) {
    count(b.totalCustomers); count(b.totalOrders); list(b.ordersByStatus); list(b.salesByCurrency); assert.equal(sum(b.ordersByStatus, 'count'), b.totalOrders); b.salesByCurrency.forEach(s => money(s.totalSales));
    assert.equal(b.ordersByStatus.some(s => s.status !== 'cancelled' && s.count), b.salesByCurrency.length > 0, 'orders and sales disagree');
  },
  sales(b) {
    for (const k of ['totals', 'ordersByStatus', 'daily', 'topProducts']) list(b[k]);
    const orders = sum(b.totals, 'orders'); assert.equal(sum(b.ordersByStatus, 'count'), orders, 'statuses and totals disagree'); assert.equal(sum(b.daily, 'orders'), orders, 'days and totals disagree');
    for (const t of b.totals) { money(t.grossSales); money(t.paidSales); assert(t.cancelledOrders <= t.orders); assert.equal(t.averageOrder === null, t.cancelledOrders === t.orders); assert.equal(b.daily.filter(d => d.currency === t.currency).reduce((n, d) => n + cents(d.grossSales), 0n), cents(t.grossSales), 'amounts of the days and totals disagree'); }
    assert(b.topProducts.length <= 10); assert.equal(b.topProducts.length > 0, b.totals.some(t => t.orders > t.cancelledOrders), 'sales without products'); b.topProducts.forEach((p, i, all) => assert(i === 0 || p.units <= all[i - 1].units, 'products are not in order'));
  },
  'events by day'(b) { list(b.dailyEvents); assert.equal(b.dailyEvents.length, (Date.parse(b.to) - Date.parse(b.from)) / 864e5 + 1); assert.equal(sum(b.dailyEvents, 'count'), b.totalEvents); },
  'events by type'(b) { list(b.eventsByType); assert.equal(sum(b.eventsByType, 'count'), b.totalEvents); },
  orders(b) { list(b.orders); b.orders.forEach(o => { assert(o.id && o.status); money(o.total); }); },
  catalogue: products, search: products,
  store(b) { assert(b.store?.slug ?? b.slug, 'no store'); }, product(b) { assert(b.product?.id ?? b.id, 'no product'); },
  directory(b) { list(b.stores); assert(b.stores.length); }, categories(b) { list(b.categories); },
};
// Returns the parsed answer, or throws.
export function valid(report, status, text) {
  if (status !== 200) throw new Error(`HTTP ${status}: ${String(text).slice(0, 200)}`);
  let body; try { body = JSON.parse(text); } catch { throw new Error('The answer is not JSON'); }
  if (!answers[report]) throw new Error(`No rule to check a ${report} answer`);
  try { answers[report](body); } catch (e) { throw new Error(`Wrong ${report} answer: ${e.message.split('\n')[0]}`); }
  return body;
}
