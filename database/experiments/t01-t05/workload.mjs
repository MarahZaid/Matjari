// A fixed, seeded request list for the real API. The same list is replayed in every arm.
// Weights are an assumption (there is no production traffic to copy); they are saved with the results.
export const mix = [
  // customer
  ['home: newest products', 'customer', 10], ['store page', 'customer', 10], ['product page', 'customer', 16], ['search products', 'customer', 8],
  ['filter by price', 'customer', 3], ['store directory', 'customer', 5], ['store product categories', 'customer', 5],
  ['add to cart', 'customer', 8], ['view cart', 'customer', 6], ['checkout', 'customer', 4], ['order history', 'customer', 4], ['order details', 'customer', 3],
  // merchant
  ['merchant orders', 'merchant', 4], ['merchant orders by status', 'merchant', 3], ['merchant sales dashboard', 'merchant', 4], ['merchant products', 'merchant', 3],
  ['merchant low stock', 'merchant', 2], ['merchant stock history', 'merchant', 1],
  // admin
  ['admin overview', 'admin', 1], ['admin analytics page', 'admin', 2], ['admin users search', 'admin', 1], ['admin audit log', 'admin', 1], ['admin stores', 'admin', 1],
];
export function random(seed) {
  let s = seed >>> 0;
  return () => { s = s + 0x6D2B79F5 >>> 0; let t = s; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const words = ['Lamp', 'Chair', 'Mug', 'Backpack', 'Smart Camera', 'Vintage Clock', 'Organic', 'Wallet 77', 'Rug 1234', 'zzz'];
const statuses = ['pending', 'confirmed', 'processing', 'shipped', 'cancelled'];

// Each entry is a session: a function that receives request() and performs one user action.
export function plan(count, size, seed = 102) {
  const r = random(seed), total = mix.reduce((n, m) => n + m[2], 0), { customers: C, tenants: T, stores: S, products: P } = size;
  const day = (back) => new Date(Date.parse(size.anchor.replace(' ', 'T') + 'Z') - back * 86400000).toISOString().slice(0, 10);
  const pick = list => list[Math.floor(r() * list.length)];
  const activeStore = () => { let s; do s = 1 + Math.floor(S * r() ** 4); while (s % 50 === 49); return s; };
  let customer = 0;
  // Exact proportions, then a seeded shuffle.
  const names = mix.flatMap(([name, role, weight]) => Array.from({ length: Math.round(count * weight / total) }, () => [name, role]));
  for (let i = names.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [names[i], names[j]] = [names[j], names[i]]; }
  return names.map(([name, role], i) => {
    const store = activeStore(), tenant = (store - 1) % T + 1, owner = C + tenant, admin = C + T + 1, range = pick([7, 30, 90]);
    const user = 1 + (customer += 7) % C, product = 1 + Math.floor(P * r()), product2 = 1 + Math.floor(P * r()), word = pick(words), status = pick(statuses), page = 1 + Math.floor(r() * 5), price = 10 + Math.floor(r() * 200);
    const m = `/api/tenants/${tenant}/stores/${store}`, dates = `from=${day(range - 1)}&to=${day(0)}`;
    const get = (path, u) => call => call(path, { user: u });
    const add = p => call => call('/api/cart/items', { user, method: 'POST', body: { productId: String(p), quantity: 1 } });
    const steps = {
      'home: newest products': [get('/api/products?limit=20')], 'store page': [get(`/api/stores/lab-store-${store}`), get(`/api/stores/lab-store-${store}/products?limit=20`)],
      'product page': [get(`/api/products/${product}`)], 'search products': [get(`/api/products?q=${encodeURIComponent(word)}&limit=20`)],
      'filter by price': [get(`/api/products?currency=USD&minPrice=${price}&maxPrice=${price + 50}&sort=price-asc&limit=20`)],
      'store directory': [get(`/api/store-directory?page=${page}`)], 'store product categories': [get(`/api/stores/lab-store-${store}/product-categories`)],
      'add to cart': [add(product)], 'view cart': [get('/api/cart', user)],
      checkout: [add(product), add(product2), call => call('/api/checkout', { user, method: 'POST', key: `workload-${i}`, body: { addressId: String(user), paymentMethod: 'cash_on_delivery' } })],
      'order history': [get('/api/customer/orders?limit=20', user)],
      'order details': [async call => { const list = await call('/api/customer/orders?limit=1', { user }); const o = list.body.orders[0]; return o ? call(`/api/customer/orders/${o.id}`, { user }) : list; }],
      'merchant orders': [get(`${m}/orders?limit=20`, owner)], 'merchant orders by status': [get(`${m}/orders?limit=20&status=${status}`, owner)],
      'merchant sales dashboard': [get(`${m}/analytics/sales?${dates}`, owner)], 'merchant products': [get(`${m}/products?limit=20`, owner)],
      'merchant low stock': [get(`${m}/inventory?limit=20&stockStatus=LOW`, owner)], 'merchant stock history': [get(`${m}/inventory?limit=1`, owner), async call => {
        const list = await call(`${m}/inventory?limit=1`, { user: owner }); return call(`${m}/products/${list.body.items[0].product.id}/inventory/movements`, { user: owner }); }],
      'admin overview': [get('/api/admin/overview', admin)],
      'admin analytics page': ['overview', 'events', 'trends'].map(p => get(`/api/admin/analytics/${p}?${dates}`, admin)),
      'admin users search': [get('/api/admin/users?search=user%204321&page=1', admin)], 'admin audit log': [get(`/api/admin/audit-logs?page=${page}`, admin)], 'admin stores': [get(`/api/admin/stores?page=${page}`, admin)],
    }[name];
    return { name, role, steps };
  });
}

export async function replay(request, sessions, clients) {
  const timings = new Map(), failures = []; let next = 0;
  async function client() {
    while (next < sessions.length) {
      const { name, steps } = sessions[next++], started = performance.now();
      for (const step of steps) { const res = await step(request); if (res.status >= 400 && res.status !== 409 && res.status !== 404) failures.push({ name, status: res.status }); }
      if (!timings.has(name)) timings.set(name, []); timings.get(name).push(performance.now() - started);
    }
  }
  const started = performance.now(); await Promise.all(Array.from({ length: clients }, client));
  return { seconds: (performance.now() - started) / 1000, timings, failures };
}
