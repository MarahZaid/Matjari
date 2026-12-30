import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { fixtures, SEED } from './fixtures.mjs';
import { shardForTenant } from './router.mjs';

const hash = () => createHash('sha256');
const check = (condition, message) => { if (!condition) throw new Error(message); };
const ddl = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const digest = hash().update(ddl).digest('hex');
check(digest === '131ac3c811d4ba4a8e791911965974b72fa56ae15bf2033b1c48eb12692345dd', 'Schema drift');
const shared = ['users', 'customers', 'customer_addresses', 'store_categories'];
const facts = ['orders', 'order_items', 'payments', 'events'];
const populated = new Set([...shared, ...facts, 'tenants', 'tenant_memberships', 'stores',
  'categories', 'products', 'inventory']);

// Read the pinned DDL as text. Only populated tables need scalar validators.
function scalar(type) {
  const size = Number(type.match(/\d+/)?.[0]);
  if (type === 'bigint') return v => typeof v === 'string' && /^(0|[1-9]\d{0,19})$/.test(v)
    && BigInt(v) <= 18446744073709551615n;
  if (type.startsWith('enum')) {
    const values = type.slice(6, -2).split("','");
    return v => values.includes(v);
  }
  if (type.startsWith('decimal')) return v => typeof v === 'string' &&
    /^(0|[1-9]\d*)\.\d{2}$/.test(v) && v.length <= size + 1;
  if (type.startsWith('datetime')) return v => typeof v === 'string' &&
    new Date(v.replace(' ', 'T') + 'Z').toISOString() === v.replace(' ', 'T') + 'Z';
  if (type.startsWith('tinyint')) return v => v === 0 || v === 1;
  if (type === 'int') return v => Number.isInteger(v) && v >= 0 && v <= 4294967295;
  if (type === 'json') return v => typeof v === 'string' && JSON.parse(v) !== null;
  if (/^(var)?char|^text/.test(type)) return v => typeof v === 'string' && v.length <= (size || 65535);
  throw new Error('Unsupported fixture type ' + type);
}

const specs = new Map();
for (const block of ddl.replaceAll('`', '').trim().split('\n\n')) {
  const name = block.split(' ')[2];
  const columns = [];
  for (const line of block.split('\n')) {
    const m = /^  ([a-z0-9_]+) ([^ ]+)/.exec(line);
    if (m && populated.has(name)) {
      columns.push([m[1], scalar(m[2].replace(/,$/, '')), !line.includes('NOT NULL')]);
    }
  }
  const keys = [...block.matchAll(/(?:PRIMARY KEY|UNIQUE KEY \w+) \(([^)]+)\)/g)]
    .map(m => m[1].split(/, */));
  const refs = [...block.matchAll(/FOREIGN KEY \(([^)]+)\) REFERENCES (\w+) \(([^)]+)\)/g)]
    .map(m => [m[1].split(/, */), m[2], m[3].split(/, */)]);
  specs.set(name, { columns, keys, refs });
}
check(specs.size === 25 && [...specs.values()].flatMap(s => s.refs).length === 29, 'DDL parsing');

function validate(table, row) {
  check(populated.has(table), 'Table outside fixture scope');
  const { columns } = specs.get(table);
  check(Object.keys(row).length === columns.length, 'Column count ' + table);
  for (const [name, valid, nullable] of columns) {
    const v = row[name];
    check(v === null ? nullable : valid(v), 'Invalid ' + table + '.' + name);
  }
  if ('currency' in row) check(['USD', 'ILS', 'JOD'].includes(row.currency), 'Currency');
  if (table === 'products') check(/^[A-Z0-9_-]+$/.test(row.sku), 'SKU');
  if (table === 'inventory') check(row.reserved_quantity <= row.quantity_on_hand, 'Stock');
  if (table === 'events' && row.tenant_id === null) check(row.store_id === null, 'Global event scope');
}

export function destinations(table, row, order) {
  if (shared.includes(table)) return [0, 1];
  if (table === 'events' && row.tenant_id === null) return [0];
  if (table === 'payments') {
    check(order && row.order_id === order.id, 'Payment parent');
    return [shardForTenant(order.tenant_id)];
  }
  return [shardForTenant(table === 'tenants' ? row.id : row.tenant_id)];
}

// Keep unique-key indexes for dimensions and just the current order. Fact IDs
// are strictly increasing across all tables, so historical fact sets are unnecessary.
function ledger() {
  const indexes = new Map(), stream = hash();
  const tables = Object.fromEntries([...specs.keys()].map(t => [t, { rows: 0, content: hash() }]));
  let rows = 0;
  return {
    beginOrder() { indexes.delete('orders'); },
    add(table, row, bytes) {
      const { refs, keys } = specs.get(table);
      for (const [fields, parent, target] of refs) {
        const values = fields.map(k => row[k]);
        if (values.includes(null)) continue;
        const index = indexes.get(parent)?.get(target.join());
        check(index?.has(JSON.stringify(values)), 'Foreign key ' + table + ' -> ' + parent);
      }
      if (!facts.includes(table) || table === 'orders') {
        if (!indexes.has(table)) indexes.set(table, new Map(keys.map(k => [k.join(), new Set()])));
        for (const fields of keys) {
          const index = indexes.get(table).get(fields.join());
          const key = JSON.stringify(fields.map(k => row[k])).toLowerCase();
          check(!index.has(key), 'Duplicate key ' + table);
          index.add(key);
        }
      }
      tables[table].rows++;
      tables[table].content.update(bytes);
      rows++;
      stream.update(bytes);
    },
    finish() {
      for (const entry of Object.values(tables)) {
        entry.sha256 = entry.content.digest('hex');
        delete entry.content;
      }
      return { rows, sha256: stream.digest('hex'), tables };
    },
  };
}

const cents = v => BigInt(v.replace('.', ''));
export function plan(source = fixtures(), route = destinations) {
  const ledgers = [ledger(), ledger(), ledger()];
  const workload = {}, buyers = new Map(), members = new Map(), products = new Map(), stores = new Map();
  let last = 0n, order, subtotal = 0n, payments = 0, events = 0, globals = 0;
  function finishOrder() {
    if (order) check(payments === 1 && events === 4 && subtotal === cents(order.subtotal), 'Order group');
  }
  for (const [table, row] of source) {
    validate(table, row);
    Object.freeze(row);
    if ('id' in row) {
      check(BigInt(row.id) > last, 'Duplicate or unordered ID');
      last = BigInt(row.id);
    }
    if (table === 'tenants') workload[row.id] = 0;
    if (table === 'stores') stores.set(row.id, row.currency);
    if (table === 'products') products.set(row.id, row);
    if (row.store_id && row.currency) check(stores.get(row.store_id) === row.currency, 'Store currency');
    if (table === 'orders') {
      finishOrder();
      for (const target of ledgers) target.beginOrder();
      order = row;
      subtotal = 0n;
      events = payments = 0;
      workload[row.tenant_id]++;
      check(cents(row.subtotal) + cents(row.shipping_amount) === cents(row.total_amount), 'Order total');
    }
    if (table === 'order_items') {
      const product = products.get(row.product_id);
      check(product?.price === row.unit_price && row.quantity > 0 &&
        cents(row.unit_price) * BigInt(row.quantity) === cents(row.line_total), 'Line amount');
      subtotal += cents(row.line_total);
    }
    if (table === 'payments') {
      payments++;
      check(order && order.currency === row.currency && order.total_amount === row.amount &&
        { unpaid: 'pending', paid: 'succeeded', failed: 'failed' }[order.payment_status] === row.status,
        'Payment amount or status');
    }
    if (table === 'events') {
      events++;
      if (row.tenant_id === null) globals++;
      else check(Object.hasOwn(workload, row.tenant_id), 'Event tenant');
    }
    const targets = route(table, row, order);
    const owner = table === 'tenants' ? row.id : table === 'payments' ? order.tenant_id : row.tenant_id;
    const expected = shared.includes(table) ? [0, 1] :
      [table === 'events' && owner === null ? 0 : (BigInt(owner) & 1n) === 0n ? 0 : 1];
    check(JSON.stringify(targets) === JSON.stringify(expected), 'Invalid placement ' + table);
    if (table === 'orders' || table === 'tenant_memberships') {
      const seen = table === 'orders' ? buyers : members;
      const key = row.customer_id ?? row.user_id;
      seen.set(key, (seen.get(key) ?? 0) | (1 << targets[0]));
    }
    const bytes = JSON.stringify([table, row]) + '\n';
    ledgers[0].add(table, row, bytes);
    for (const target of targets) ledgers[target + 1].add(table, row, bytes);
  }
  finishOrder();
  const [baseline, shard0, shard1] = ledgers.map(l => l.finish());
  let replicas = 0;
  for (const [table, entry] of Object.entries(baseline.tables)) {
    const a = shard0.tables[table], b = shard1.tables[table];
    if (shared.includes(table)) {
      check([a, b].every(r => r.rows === entry.rows && r.sha256 === entry.sha256), 'Snapshot mismatch');
      replicas += entry.rows;
    } else check(a.rows + b.rows === entry.rows, 'Incomplete table ' + table);
  }
  const both = m => [...m.values()].filter(v => v === 3).length;
  const loads = Object.values(workload);
  check(globals && both(buyers) && both(members) && Math.max(...loads) > Math.min(...loads), 'Workload coverage');
  return { seed: SEED, schema_sha256: digest, globalEventsOnShard0: globals,
    crossShardCustomers: both(buyers), multiShardUsers: both(members), ordersByTenant: workload,
    sharedTables: shared, sharedRows: replicas, singleOwnerRows: baseline.rows - replicas,
    physicalShardRows: shard0.rows + shard1.rows, baseline, shard0, shard1 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(plan(), null, 2));
}
