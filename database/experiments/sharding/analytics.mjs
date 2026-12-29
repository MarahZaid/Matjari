import { ensure, statuses } from './queries.mjs';

const compare = (x, y) => x < y ? -1 : x > y ? 1 : 0;
const cents = v => BigInt(v.replace('.', ''));
const amount = n => String(n / 100n) + '.' + String(n % 100n).padStart(2, '0');

export function page(rows, key, limit, descending) {
  ensure(new Set(rows.map(r => r[key])).size === rows.length, 'Duplicate page ID');
  const ordered = [...rows].sort((a, b) => compare(BigInt(a[key]), BigInt(b[key])) * (descending ? -1 : 1));
  return {rows: ordered.slice(0, limit), nextCursor: ordered.length > limit ? ordered[limit - 1][key] : null};
}

// Call only after validating both complete envelopes. The caller never sums customer snapshots.
export function merge(plan, rows) {
  const {name, limit, offset} = plan;
  if (name === 'customerHistory') return page(rows, 'orderId', limit, true);
  if (name === 'distinctBuyers') return {count: String(new Set(rows.map(r => r.customerId)).size)};
  if (name === 'topProducts') {
    const seen = new Set();
    for (const r of rows) {
      const key = r.productId + '/' + r.currency;
      ensure(!seen.has(key), 'Product appears on multiple shards');
      seen.add(key);
    }
    return [...rows].sort((a, b) => compare(BigInt(b.units), BigInt(a.units)) ||
      compare(BigInt(a.productId), BigInt(b.productId)) || compare(a.currency, b.currency))
      .slice(offset, offset + limit);
  }
  const keys = {
    orderCounts: ['status'], revenue: ['currency'], daily: ['orderDay', 'currency'],
    averageOrder: ['currency'], eventCounts: ['ownership', 'eventType'],
  }[name];
  ensure(keys, 'Unsupported aggregate');
  const groups = new Map();
  for (const row of rows) {
    const id = JSON.stringify(keys.map(k => row[k]));
    const acc = groups.get(id) ?? {group: Object.fromEntries(keys.map(k => [k, row[k]])), n: 0n, sum: 0n};
    acc.n += BigInt(row.n);
    if (row.gross !== undefined) acc.sum += cents(row.gross);
    groups.set(id, acc);
  }
  const result = Array.from(groups.values(), ({group, n, sum}) => {
    const record = {...group, n: String(n)};
    if (name === 'averageOrder') {
      // Round the combined rational once, half up, for nonnegative amounts.
      record.average = amount((2n * sum + n) / (2n * n));
    } else if (name === 'daily' || name === 'revenue') record.gross = amount(sum);
    return record;
  });
  result.sort((a, b) => {
    if (name === 'orderCounts') return statuses.indexOf(a.status) - statuses.indexOf(b.status);
    for (const k of keys) if (a[k] !== b[k]) return compare(a[k], b[k]);
    return 0;
  });
  if (name === 'orderCounts') return {
    total: String(result.reduce((sum, row) => sum + BigInt(row.n), 0n)), byStatus: result,
  };
  return result;
}
