// Sends real searches to a running API, so that the dashboards have something to show. It only reads.
//   node database/experiments/search-bonus/traffic.mjs [http://127.0.0.1:15000] [seconds]
// These are demonstration requests, not shoppers: the measurements are real, the choice of texts is not.
const base = process.argv[2] ?? 'http://127.0.0.1:15000', seconds = Number(process.argv[3] ?? 60);
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('Expected an API on this computer');
const texts = ['desk lamp', 'desk lamp', 'desk lamp', 'ceramic bowl', 'ceramic bowl', 'cotton towel', 'leather belt', 'hand cream', 'oak shelf', 'wool jacket', 'canvas bag', 'cermic bowl', 'dsek lamp', 'zzqxv', 'la'];
const extras = [{}, {}, {}, { sort: 'relevance' }, { currency: 'USD', sort: 'price-asc' }, { currency: 'EUR', minPrice: '20', maxPrice: '90' }, { availability: 'IN_STOCK' }];
const pick = list => list[Math.floor(Math.random() * list.length)], counts = {}, end = Date.now() + seconds * 1000;
while (Date.now() < end) {
  const response = await fetch(`${base}/api/products?${new URLSearchParams({ q: pick(texts), ...pick(extras) })}`);
  const key = response.ok ? (await response.json()).matching : `HTTP ${response.status}`;
  counts[key] = (counts[key] ?? 0) + 1;
  await new Promise(resolve => setTimeout(resolve, 100 + Math.random() * 300));
}
console.log(JSON.stringify(counts));
