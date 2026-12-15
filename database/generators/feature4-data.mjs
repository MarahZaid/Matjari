// Pure, deterministic row generation. No connection, filesystem or clock access.
export const counts = Object.freeze({
  tenants: 3, stores: 6, users: 20, customers: 20,
  customer_addresses: 40, orders: 60, events: 300
});
export const defaults = Object.freeze({ seed: 42, batchSize: 100, ...counts });

function validate(options) {
  for (const [name, value] of Object.entries(options)) {
    if (!Object.hasOwn(defaults, name) || !Number.isInteger(value) ||
        value < (name === 'seed' ? 0 : 1) || value > 0xffffffff) {
      throw new RangeError('Invalid generator option: ' + name);
    }
  }
  if (options.batchSize > 1000 || options.customers > options.users ||
      options.customer_addresses < options.customers || options.stores < options.tenants) {
    throw new RangeError('Invalid batch size or parent/child counts');
  }
}

function randomIntegers(seed) {
  // A 32-bit linear congruential generator, independent of batch boundaries.
  let state = seed;
  return limit => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return Math.floor(state / 0x100000000 * limit);
  };
}

function money(cents) {
  return Math.floor(cents / 100) + '.' + String(cents % 100).padStart(2, '0');
}

const day = 86400000;
const epoch = Date.UTC(2026, 0, 1);
const stamp = ms => new Date(epoch + ms).toISOString().slice(0, 23).replace('T', ' ');
const registration = id => stamp((id % 30) * day);
const currency = store => store % 2 ? 'USD' : 'ILS';
const statuses = ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled'];
const eventTypes = ['page_view', 'page_view', 'product_view', 'product_view', 'product_view',
  'search', 'search', 'add_to_cart', 'checkout_started', 'purchase'];

function* records(config) {
  const random = randomIntegers(config.seed);
  const tenant = store => (store - 1) % config.tenants + 1;
  const customer = id => (id - 1) % config.customers + 1;
  const created = stamp(0);
  for (let id = 1; id <= config.tenants; id++) {
    yield ['tenants', { id, name: 'Tenant ' + id, slug: 'f4-tenant-' + id,
      plan: ['starter', 'business', 'enterprise'][(id - 1) % 3], created_at: created, updated_at: created }];
  }
  for (let id = 1; id <= config.stores; id++) {
    yield ['stores', { id, tenant_id: tenant(id), name: 'Store ' + id, slug: 'f4-store-' + id,
      currency: currency(id), created_at: created, updated_at: created }];
  }
  for (let id = 1; id <= config.users; id++) {
    yield ['users', { id, full_name: 'Customer ' + id, email: 'customer-' + id + '@example.invalid',
      password_hash: 'synthetic-login-disabled', platform_role: 'customer',
      created_at: registration(id), updated_at: registration(id) }];
  }
  for (let id = 1; id <= config.customers; id++) {
    yield ['customers', { id, user_id: id, created_at: registration(id) }];
  }
  for (let id = 1; id <= config.customer_addresses; id++) {
    const owner = customer(id);
    yield ['customer_addresses', { id, customer_id: owner, label: 'Address ' + id,
      recipient_name: 'Customer ' + owner, line1: id + ' Example Street',
      city: ['Hebron', 'Ramallah', 'Nablus'][random(3)], country: 'Palestine',
      is_default: Number(id <= config.customers) }];
  }

  // All accounts exist before February. Select stores independently of the customer.
  const activityTime = () => stamp((31 + random(150)) * day + random(day));
  for (let id = 1; id <= config.orders; id++) {
    const store = random(config.stores) + 1;
    const status = statuses[(id - 1) % statuses.length];
    const subtotal = 100 + random(49900);
    const shipping = random(3) * 250;
    const placed = activityTime();
    yield ['orders', { id, checkout_reference: '00000000-0000-4000-8000-' + String(id).padStart(12, '0'),
      tenant_id: tenant(store), store_id: store, customer_id: customer(id), status,
      payment_status: ['pending', 'cancelled'].includes(status) ? 'unpaid' : 'paid',
      currency: currency(store), subtotal: money(subtotal), shipping_amount: money(shipping),
      total_amount: money(subtotal + shipping), placed_at: placed, updated_at: placed }];
  }
  for (let id = 1; id <= config.events; id++) {
    const store = random(config.stores) + 1;
    yield ['events', { id, tenant_id: tenant(store), store_id: store, customer_id: random(config.customers) + 1,
      event_type: eventTypes[random(eventTypes.length)], event_time: activityTime() }];
  }
}

export function* batches(options = {}) {
  const config = { ...defaults, ...options };
  validate(config);
  let table;
  let rows = [];
  for (const [next, row] of records(config)) {
    if (rows.length && (next !== table || rows.length === config.batchSize)) {
      yield { table, rows };
      rows = [];
    }
    table = next;
    rows.push(row);
  }
  if (rows.length) yield { table, rows };
}
