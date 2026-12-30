// Pure fixture stream. All database identifiers are strings, all money starts as cents.
export const SEED = 20261229;
const created_at = '2025-12-01 00:00:00.000';
const dates = { created_at, updated_at: created_at };
const stamp = ms => new Date(ms).toISOString().slice(0, 23).replace('T', ' ');
const money = cents => String(Math.floor(cents / 100)) + '.' + String(cents % 100).padStart(2, '0');

export function* fixtures(orderCount = 1000) {
  if (!Number.isInteger(orderCount) || orderCount < 2 || orderCount > 200000) {
    throw new RangeError('Expected 2 to 200000 orders');
  }
  let serial = 9007199254740993n;
  const id = () => String(serial++);
  let state = SEED;
  function pick(limit) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state * limit / 4294967296);
  }
  const tenants = [], customers = [], catalog = [];
  for (let i = 0; i < 20; i++) {
    const tenant = id();
    tenants.push(tenant);
    yield ['tenants', { id: tenant, name: 'Merchant ' + i, slug: 'merchant-' + i,
      plan: 'starter', status: 'active', ...dates }];
  }
  const classes = [];
  for (const name of ['Home', 'Books', 'Sports', 'Fashion']) {
    const key = id();
    classes.push(key);
    yield ['store_categories', { id: key, name, slug: name.toLowerCase() }];
  }
  const user = (key, full_name) => ({ id: key, full_name, email: key + '@fixture.invalid',
    password_hash: 'disabled-synthetic-login', platform_role: 'customer', status: 'active', ...dates });
  for (const tenant_id of tenants) {
    const user_id = id();
    yield ['users', user(user_id, 'Owner ' + tenant_id)];
    yield ['tenant_memberships', { tenant_id, user_id, role: 'owner', created_at }];
  }
  for (let i = 0; i < 250; i++) {
    const user_id = id(), customer_id = id(), name = 'Shopper ' + i;
    yield ['users', user(user_id, name)];
    if (i === 0) {
      for (const tenant_id of tenants.slice(0, 2)) {
        yield ['tenant_memberships', { tenant_id, user_id, role: 'seller', created_at }];
      }
    }
    yield ['customers', { id: customer_id, user_id, phone: null, created_at }];
    const address = { id: id(), customer_id, label: 'Home', recipient_name: name,
      line1: (i + 1) + ' Example Street', line2: null, city: ['Hebron', 'Nablus', 'Jenin'][i % 3],
      country: 'Palestine', postal_code: null, is_default: 1 };
    yield ['customer_addresses', address];
    customers.push(address);
  }
  for (const [i, tenant_id] of [...tenants, tenants[0]].entries()) {
    const store_id = id(), scope = { tenant_id, store_id };
    const currency = ['USD', 'ILS', 'JOD'][i % 3];
    yield ['stores', { id: store_id, tenant_id, name: 'Store ' + i, slug: 'store-' + i,
      description: null, currency, status: 'active', ...dates, store_category_id: classes[i % 4] }];
    const products = [];
    for (let c = 0; c < 2; c++) {
      const category_id = id();
      yield ['categories', { id: category_id, ...scope, name: 'Collection ' + c, slug: 'collection-' + c }];
      for (let j = 0; j < 6; j++) {
        const cents = 500 + pick(19500), product_id = id();
        const product = { id: product_id, ...scope, category_id, sku: 'SKU-' + c + '-' + j,
          name: 'Item ' + product_id, description: null, image_url: null, price: money(cents),
          currency, active: 1, ...dates, search_revision: '0' };
        yield ['products', product];
        yield ['inventory', { product_id, ...scope, quantity_on_hand: 100 + j,
          reserved_quantity: j, updated_at: created_at }];
        products.push({ product, cents });
      }
    }
    catalog.push({ scope, currency, products });
  }

  for (let i = 0; i < orderCount; i++) {
    // The first shopper buys from opposite shards. Approximate 70/20/10 popularity tiers.
    const tier = pick(100);
    const index = i < 2 ? i : tier < 70 ? pick(2) : tier < 90 ? 2 + pick(4) : 6 + pick(15);
    const { scope, currency, products } = catalog[index];
    const address = customers[i < 2 ? 0 : pick(customers.length)];
    const { customer_id } = address;
    const ms = Date.UTC(2026, 0, 1) + 1000 + Math.floor(i * 360 * 86400000 / orderCount);
    const placed_at = stamp(ms), order_id = id(), p = pick(100);
    const status = p < 70 ? 'delivered' : p < 79 ? 'shipped' : p < 86 ? 'processing'
      : p < 92 ? 'confirmed' : p < 96 ? 'pending' : 'cancelled';
    const payment_status = status === 'pending' ? 'unpaid' : status === 'cancelled' ? 'failed' : 'paid';
    const items = [], first = pick(products.length), count = pick(100) < 40 ? 2 : 1;
    let subtotal = 0;
    for (let j = 0; j < count; j++) {
      const { product, cents } = products[(first + j) % products.length];
      const quantity = 1 + pick(3);
      subtotal += cents * quantity;
      items.push({ id: id(), order_id, ...scope, product_id: product.id,
        product_name_snapshot: product.name, sku_snapshot: product.sku, unit_price: product.price,
        currency, quantity, line_total: money(cents * quantity) });
    }
    const shipping = [0, 250, 500][pick(3)], total_amount = money(subtotal + shipping);
    yield ['orders', { id: order_id, checkout_reference: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
      ...scope, customer_id, status, payment_status, currency, subtotal: money(subtotal),
      shipping_amount: money(shipping), total_amount, shipping_name: address.recipient_name,
      shipping_address: address.line1 + ', ' + address.city, placed_at, updated_at: placed_at }];
    for (const item of items) yield ['order_items', item];
    yield ['payments', { id: id(), order_id, method: 'cash_on_delivery',
      status: { paid: 'succeeded', unpaid: 'pending', failed: 'failed' }[payment_status],
      amount: total_amount, currency, reference_code: 'PAY-' + order_id, created_at: placed_at }];
    const types = status === 'cancelled' ? ['add_to_cart', 'checkout_started', 'purchase', 'order_cancelled']
      : ['product_view', 'add_to_cart', 'checkout_started', 'purchase'];
    for (let k = 0; k < 4; k++) {
      const global = k === 0 && i % 100 === 0;
      yield ['events', { id: id(), ...(global ? { tenant_id: null, store_id: null } : scope),
        customer_id: global ? null : customer_id, event_type: global ? 'page_view' : types[k],
        event_time: stamp(ms + k - types.indexOf('purchase')),
        metadata: global ? null : JSON.stringify({ source: 'fixture', orderId: order_id }) }];
    }
  }
}
