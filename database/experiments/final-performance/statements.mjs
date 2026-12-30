// Which SQL statements belong to which report, for every version of the API that was measured. A measurement is complete only
// if the statements it saw form one of the known plans. Anything else is an error, never a gap in the results:
// the overview once changed its SQL, and the old script went on measuring only the customer count without a word.
//
// kind: business   answers the question of the page; it is measured
//       readiness  asks whether optional tables can be used; may fail when they are absent
//       auth       who is asking, and may they
//       event      records the visit, as the deployed site does
const flat = sql => String(sql).replace(/\/\*[^]*?\*\//g, ' ').replace(/\s+/g, ' ').trim();
const shapes = [
  // admin overview
  ['customers', 'business', /^SELECT COUNT\(\*\) AS totalCustomers FROM customers/],
  ['orders by status', 'business', /^SELECT status, COUNT\(\*\) AS count FROM orders\b/],
  ['sales by currency', 'business', /^SELECT currency, CAST\(SUM\(total_amount\) AS CHAR\) AS totalSales FROM orders\b/],
  ['order figures', 'business', /^WITH cells AS \(.*SELECT 'status' AS part, position, status AS name/],
  // merchant sales
  ['store figures', 'business', /^WITH cells AS \(.*SELECT 'totals' AS part/],
  ['totals', 'business', /^SELECT (o\.)?currency, (COUNT\(\*\)|SUM\(n\)) AS orders, .* AS cancelledOrders/],
  ['by status', 'business', /^SELECT (o\.)?status, (COUNT\(\*\)|SUM\(n\)) AS count FROM (orders o|\()/],
  ['daily', 'business', /^SELECT DATE_FORMAT\((o\.placed_at|order_date),'%Y-%m-%d'\) AS date, (o\.)?currency/],
  ['top products', 'business', /^SELECT CAST\((top|p|i)\.(product_id|id) AS CHAR\) AS productId/],
  // admin events
  ['events by day', 'business', /^SELECT (CAST\(day AS CHAR\)|DATE_FORMAT\(event_time, '%Y-%m-%d'\)) AS eventDate/],
  ['events by type', 'business', /^SELECT event_type AS eventType/],
  // merchant orders
  ['orders', 'business', /^SELECT CAST\(o\.id AS CHAR\) AS id.* FROM orders o\b/],
  ['order previews', 'business', /^SELECT .* FROM \( SELECT id, tenant_id, store_id, order_id, product_id, product_name_snapshot,.* FROM order_items/],
  // catalogue
  ['page', 'business', /^WITH (eligible_store AS \(.*\), )?page AS \(/],
  ['total', 'business', /^SELECT COUNT\(\*\) AS total FROM \( SELECT 1 FROM products p/],
  ['word lookup', 'business', /^SELECT .* FROM search_words WHERE/],
  // optional tables
  ['order totals present', 'readiness', /^SELECT 1 AS present FROM information_schema\.tables/],
  ['order totals ready', 'readiness', /^SELECT .* FROM order_totals_state WHERE id = 1/],
  ['event totals ready', 'readiness', /^SELECT .* FROM event_rollup_state WHERE id = 1$/],
  ['search words ready', 'readiness', /^SELECT .* FROM search_word_state WHERE id = 1$/],
  ['visit', 'event', /^INSERT INTO events /],
  // sign-in and rights
  ['user', 'auth', /^SELECT .* FROM users (u )?WHERE (u\.)?id ?= ?/],
  ['membership', 'auth', /^SELECT m\.role FROM tenant_memberships m/],
  ['store', 'auth', /^SELECT id FROM stores WHERE tenant_id ?=/],
  ['store scope', 'auth', /^SELECT CAST\(s\.id AS CHAR\) AS storeId FROM tenant_memberships m/],
];
export function classify(sql) {
  const text = flat(sql), hits = shapes.filter(([, , shape]) => shape.test(text));
  if (hits.length !== 1) return { name: text.slice(0, 80), kind: 'unexpected' };
  const [name, kind] = hits[0];
  const source = /\b(order_daily_totals|order_total_changes|product_daily_sales)\b/.test(text) ? 'order totals (020)' : /\bevent_daily_counts\b/.test(text) ? 'event totals (018)' : 'original tables';
  return kind === 'business' ? { name, kind, source } : { name, kind };
}

// Every accepted plan of a report, newest first. "?" marks a statement that some answers do not need.
export const plans = {
  overview: { current: ['customers', 'order figures'], 'three statements': ['customers', 'orders by status', 'sales by currency'] },
  sales: { current: ['store figures', 'top products'], 'four statements': ['totals', 'by status', 'daily', 'top products'] },
  'events by day': { current: ['events by day'] }, 'events by type': { current: ['events by type'] },
  orders: { current: ['orders', 'order previews?'] },
  // The first attempt of a rare search is stopped after 100 ms and asked again, so a page may appear twice.
  catalogue: { current: ['page', 'total?'] }, search: { current: ['page', 'word lookup?', 'page?', 'total?'] },
};

// statements: [{ sql, error }] of one request, in any order. Returns the business statements, or throws and says why.
export function complete(report, statements) {
  if (!plans[report]) throw new Error(`Unknown report ${report}`);
  const seen = statements.map(s => ({ ...s, ...classify(s.sql) })), problems = [];
  for (const s of seen) {
    if (s.kind === 'unexpected') problems.push(`unexpected statement: ${s.name}`);
    const allowed = s.kind === 'readiness' || (report === 'search' && s.error === 'ER_QUERY_TIMEOUT') || (s.name === 'total' && s.error === 'ER_QUERY_TIMEOUT');
    if (s.error && !allowed) problems.push(`${s.name} failed: ${s.error}`);
  }
  const business = seen.filter(s => s.kind === 'business'), names = business.map(s => s.name);
  const misses = Object.entries(plans[report]).map(([plan, wanted]) => {
    const rest = [...names], missing = [];
    for (const item of wanted) { const at = rest.indexOf(item.replace('?', '')); if (at >= 0) rest.splice(at, 1); else if (!item.endsWith('?')) missing.push(item); }
    return { plan, missing, extra: rest };
  });
  const match = misses.find(m => !m.missing.length && !m.extra.length);
  if (!match) { const near = misses.sort((a, b) => a.missing.length + a.extra.length - b.missing.length - b.extra.length)[0]; problems.push(`incomplete: ${[near.missing.length && `missing ${near.missing.join(', ')}`, near.extra.length && `not expected here ${near.extra.join(', ')}`].filter(Boolean).join('; ')}`); }
  if (problems.length) throw new Error(`${report}: ${problems.join('; ')}`);
  return { plan: match.plan, business, other: seen.filter(s => s.kind !== 'business'), sources: [...new Set(business.filter(s => !['customers', 'page', 'total'].includes(s.name)).map(s => s.source))],
    fallback: seen.some(s => s.kind === 'readiness') && business.some(s => ['order figures', 'store figures', 'totals', 'events by day', 'events by type'].includes(s.name) && s.source === 'original tables') };
}
