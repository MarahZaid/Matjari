// Small deterministic fixtures, a hookable database wrapper, and the business invariants for T04/T05.
import assert from 'node:assert/strict';
import { applyMigrations, startServer } from './lab.mjs';

export async function freshServer(name, upTo = 19) {
  const server = await startServer(name, { fresh: true });
  await applyMigrations(server, upTo); return server;
}
const id = async (db, sql, params) => String((await db.execute(sql, params))[0].insertId);
export async function seed(db, { tenants = 2, storesPerTenant = 2, productsPerStore = 4, customers = 20, stock = 1000 } = {}) {
  const world = { admins: [], customers: [], tenants: [] };
  const user = (label, role = 'customer') => id(db, "INSERT INTO users (full_name,email,password_hash,platform_role) VALUES (?,?,'login-disabled',?)", [label, `${label}@lab.invalid`, role]);
  for (const n of [1, 2]) world.admins.push(await user(`admin-${n}`, 'platform_admin'));
  for (let c = 1; c <= customers; c++) {
    const userId = await user(`customer-${c}`), customerId = await id(db, 'INSERT INTO customers (user_id) VALUES (?)', [userId]);
    const addressId = await id(db, "INSERT INTO customer_addresses (customer_id,recipient_name,line1,city,country,is_default) VALUES (?,'Lab','1 Example Street','Nablus','Palestine',1)", [customerId]);
    world.customers.push({ userId, customerId, addressId });
  }
  for (let t = 1; t <= tenants; t++) {
    const tenantId = await id(db, 'INSERT INTO tenants (name,slug) VALUES (?,?)', [`Tenant ${t}`, `tenant-${t}`]);
    const tenant = { id: tenantId, owners: [await user(`owner-${t}-1`), await user(`owner-${t}-2`)], stores: [] };
    for (const o of tenant.owners) await db.execute("INSERT INTO tenant_memberships (tenant_id,user_id,role) VALUES (?,?,'owner')", [tenantId, o]);
    for (let s = 1; s <= storesPerTenant; s++) {
      const storeId = await id(db, 'INSERT INTO stores (tenant_id,name,slug) VALUES (?,?,?)', [tenantId, `Store ${t}-${s}`, `store-${t}-${s}`]);
      const store = { id: storeId, tenantId, products: [] };
      for (let p = 1; p <= productsPerStore; p++) {
        const productId = await id(db, 'INSERT INTO products (tenant_id,store_id,sku,name,price) VALUES (?,?,?,?,?)', [tenantId, storeId, `P${p}`, `Product ${t}-${s}-${p}`, `${10 + p}.50`]);
        await db.execute('INSERT INTO inventory (product_id,tenant_id,store_id,quantity_on_hand) VALUES (?,?,?,0)', [productId, tenantId, storeId]);
        store.products.push(productId); await setStock(db, productId, stock);
      }
      tenant.stores.push(store);
    }
    world.tenants.push(tenant);
  }
  world.stores = world.tenants.flatMap(t => t.stores); world.products = world.stores.flatMap(s => s.products);
  return world;
}
// Stock changes always come with a movement, so that the ledger invariant stays checkable.
export async function setStock(db, productId, target) {
  const [[row]] = await db.execute('SELECT tenant_id,store_id,quantity_on_hand AS q FROM inventory WHERE product_id=?', [productId]);
  const delta = target - row.q; if (!delta) return;
  await db.execute('UPDATE inventory SET quantity_on_hand=? WHERE product_id=?', [target, productId]);
  await db.execute("INSERT INTO inventory_movements (tenant_id,store_id,product_id,movement_type,quantity_delta,note) VALUES (?,?,?,'adjustment',?,'lab reset')", [row.tenant_id, row.store_id, productId, delta]);
}
export const stockOf = async (db, productId) => Number((await db.execute('SELECT quantity_on_hand AS q FROM inventory WHERE product_id=?', [productId]))[0][0].q);

// Fills a cart directly; the cart API itself is tested separately.
export async function fillCart(db, customer, lines) {
  for (let tries = 1; ; tries++) try { return await fillCartOnce(db, customer, lines); } catch (e) { if (e.errno !== 1213 || tries === 20) throw e; }
}
async function fillCartOnce(db, customer, lines) {
  await db.execute('INSERT INTO carts (customer_id) VALUES (?) ON DUPLICATE KEY UPDATE customer_id=customer_id', [customer.customerId]);
  const [[cart]] = await db.execute('SELECT id FROM carts WHERE customer_id=?', [customer.customerId]);
  await db.execute('DELETE FROM cart_items WHERE cart_id=?', [cart.id]);
  for (const [productId, quantity] of lines) await db.execute('INSERT INTO cart_items (cart_id,tenant_id,store_id,product_id,quantity) SELECT ?,tenant_id,store_id,id,? FROM products WHERE id=?', [cart.id, quantity, productId]);
}
export const checkout = (app, customer, key) => app.request('/api/checkout', { user: customer.userId, method: 'POST', key, body: { addressId: customer.addressId, paymentMethod: 'cash_on_delivery' } });

// Wraps a pool so a test can pause, fail or count transactional statements without editing the application.
// before/after(sql, params, conn, n): n is the statement number inside the transaction.
export function hooked(pool) {
  const hooks = { before: null, after: null, commit: null, committed: null }, errors = { 1213: 0, 1205: 0 }, errorSql = {}; let transactions = 0, commits = 0, retriesSeen = 0;
  const count = (e, sql) => { if (errors[e.errno] !== undefined) { errors[e.errno]++; const k = `${e.errno} ${sql.replace(/\s+/g, ' ').trim().slice(0, 110)}`; errorSql[k] = (errorSql[k] ?? 0) + 1; } };
  const db = { execute: (...a) => pool.execute(...a), query: (...a) => pool.query(...a),
    async getConnection() {
      const c = await pool.getConnection(); let n = 0, dead = false;
      const call = kind => async (sql, params) => {
        const at = ++n; await hooks.before?.(sql, params, c, at);
        let result; try { result = await c[kind](sql, params); } catch (e) { count(e, sql); throw e; }
        await hooks.after?.(sql, params, c, at); return result;
      };
      return { execute: call('execute'), query: call('query'), beginTransaction: () => { transactions++; n = 0; return c.beginTransaction(); },
        commit: async () => { await hooks.commit?.(n, c); await c.commit(); commits++; await hooks.committed?.(n, c); }, rollback: () => c.rollback(), release: () => c.release(), destroy: () => c.destroy() };
    } };
  return { db, hooks, errors, errorSql, stats: () => ({ transactions, commits, deadlocks1213: errors[1213], timeouts1205: errors[1205] }),
    reset() { transactions = commits = 0; errors[1213] = errors[1205] = 0; for (const k in errorSql) delete errorSql[k]; for (const k in hooks) hooks[k] = null; } };
}

export const invariants = {
  'stock never below reserved': 'SELECT COUNT(*) n FROM inventory WHERE quantity_on_hand < reserved_quantity',
  'stock equals the sum of its movements': 'SELECT COUNT(*) n FROM inventory i LEFT JOIN (SELECT product_id,SUM(quantity_delta) d FROM inventory_movements GROUP BY product_id) m ON m.product_id=i.product_id WHERE i.quantity_on_hand<>COALESCE(m.d,0)',
  'order total equals its lines': 'SELECT COUNT(*) n FROM orders o LEFT JOIN (SELECT order_id,SUM(line_total) t FROM order_items GROUP BY order_id) i ON i.order_id=o.id WHERE i.t IS NULL OR i.t<>o.total_amount',
  'exactly one matching payment per order': 'SELECT COUNT(*) n FROM orders o LEFT JOIN (SELECT order_id,COUNT(*) c,SUM(amount) a FROM payments GROUP BY order_id) p ON p.order_id=o.id WHERE p.c IS NULL OR p.c<>1 OR p.a<>o.total_amount',
  'order and payment states agree': "SELECT COUNT(*) n FROM orders o JOIN payments p ON p.order_id=o.id WHERE (o.status='cancelled')<>(p.status='failed') OR (o.status='delivered')<>(p.status='succeeded') OR (o.status='delivered')<>(o.payment_status='paid')",
  'sold units equal sale movements': "SELECT COUNT(*) n FROM orders o JOIN (SELECT order_id,SUM(quantity) q FROM order_items GROUP BY order_id) i ON i.order_id=o.id LEFT JOIN (SELECT note,SUM(quantity_delta) d FROM inventory_movements WHERE movement_type='sale' GROUP BY note) m ON m.note=CONCAT('Order ',o.id) WHERE COALESCE(m.d,0)<>-CAST(i.q AS SIGNED)",
  'cancelled orders returned stock exactly once': "SELECT COUNT(*) n FROM orders o JOIN (SELECT order_id,SUM(quantity) q FROM order_items GROUP BY order_id) i ON i.order_id=o.id LEFT JOIN (SELECT note,SUM(quantity_delta) d FROM inventory_movements WHERE movement_type='return' GROUP BY note) m ON m.note=CONCAT('Cancellation of order ',o.id) WHERE COALESCE(m.d,0)<>IF(o.status='cancelled',i.q,0)",
  'exactly one purchase event per order': "SELECT COUNT(*) n FROM orders o LEFT JOIN (SELECT JSON_UNQUOTE(metadata->'$.orderId') oid,COUNT(*) c FROM events WHERE event_type='purchase' GROUP BY oid) e ON e.oid=o.id WHERE COALESCE(e.c,0)<>1",
  'every order belongs to a saved receipt': "SELECT COUNT(*) n FROM orders o LEFT JOIN (SELECT JSON_UNQUOTE(response_json->'$.checkoutReference') ref,COUNT(*) c FROM checkout_requests GROUP BY ref) r ON r.ref=o.checkout_reference WHERE COALESCE(r.c,0)<>1",
  'every item stays inside its own tenant and store': 'SELECT COUNT(*) n FROM order_items i JOIN orders o ON o.id=i.order_id JOIN products p ON p.id=i.product_id WHERE i.tenant_id<>o.tenant_id OR i.store_id<>o.store_id OR p.tenant_id<>o.tenant_id OR p.store_id<>o.store_id',
};
export async function reconcile(db, label = '') {
  const result = {}; for (const [name, sql] of Object.entries(invariants)) result[name] = Number((await db.query(sql))[0][0].n);
  assert(Object.values(result).every(n => n === 0), `${label}: ${JSON.stringify(result)}`); return result;
}
// Exact fingerprint of every table, to prove that a failed request changed nothing.
export async function fingerprint(db) {
  const [tables] = await db.query('SHOW TABLES'), names = tables.map(r => Object.values(r)[0]);
  const [sums] = await db.query(`CHECKSUM TABLE ${names.join(',')}`); return JSON.stringify(sums.map(r => [r.Table, r.Checksum]));
}
export function reporter(title) {
  const results = []; console.log(title);
  return { results, async test(name, fn) {
    const started = performance.now();
    let timer; const limit = new Promise((_, no) => { timer = setTimeout(() => no(new Error('Test exceeded 60 s')), 60000); });
    try { const evidence = await Promise.race([fn(), limit]); results.push({ name, passed: true, ms: Math.round(performance.now() - started), evidence }); console.log(`PASS ${results.length}: ${name}`); }
    catch (e) { results.push({ name, passed: false, error: e.message }); console.log(`FAIL ${results.length}: ${name}\n     ${e.stack}`); process.exitCode = 1; }
    finally { clearTimeout(timer); }
  } };
}
