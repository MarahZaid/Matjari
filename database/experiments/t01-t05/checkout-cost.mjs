// Cost of the T02/T05 changes for the write path, through the real API with one client, alternating between two
// servers with identical data: the earlier code and schema, and the current code with migrations 016-019.
// Measured: add to cart, checkout, merchant confirms the order, merchant changes a product price.
// node checkout-cost.mjs --commit=<commit before the change>
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { applyFile, copyInstance, round, saveJson, sourceAt, startApp, startServer, stats, whole } from './lab.mjs';
import { random } from './workload.mjs';
const commit = /^--commit=(.+)$/.exec(process.argv[2] ?? '')?.[1]; assert(commit, 'Give --commit'); const arms = {};
const migrations = ['016_proposed_t02_workload_indexes', '017_proposed_users_role_lock_index', '018_proposed_event_daily_counts', '019_proposed_product_search_words'];
try {
  for (const [name, source, files] of [['before', sourceAt(commit), []], ['after', sourceAt(), migrations]]) {
    copyInstance('golden', `cost-${name}`); const server = await startServer(`cost-${name}`, { options: ['--innodb-buffer-pool-size=768M'] }); arms[name] = { server };
    for (const f of files) await applyFile(server, `database/migrations/${f}.sql`); const pool = server.pool(4);
    Object.assign(arms[name], { pool, app: await startApp(pool, { source }), addToCartMs: [], checkoutMs: [], confirmOrderMs: [], changePriceMs: [] });
  }
  const r = random(5), warm = 20, total = 140, owner = tenant => 50000 + Number(tenant);
  const { cpu } = await whole(async () => { for (let i = 0; i < total; i++) {
    const user = 1000 + i, products = Array.from({ length: 3 }, () => String(1 + Math.floor(r() * 90000))), codes = { before: [], after: [] };
    for (const name of i % 2 ? ['before', 'after'] : ['after', 'before']) {
      const a = arms[name], call = async (kind, ok, path, options) => { const t = performance.now(), res = await a.app.request(path, options); codes[name].push(res.status); if (i >= warm && res.status === ok) a[kind].push(performance.now() - t); return res; };
      for (const productId of products) await call('addToCartMs', 201, '/api/cart/items', { user, method: 'POST', body: { productId, quantity: 1 } });
      const made = await call('checkoutMs', 201, '/api/checkout', { user, method: 'POST', key: `cost-${i}`, body: { addressId: String(user), paymentMethod: 'cash_on_delivery' } }); if (made.status !== 201) continue;
      const o = made.body.orders[0], [[line]] = await a.pool.query('SELECT product_id AS p FROM order_items WHERE order_id=? ORDER BY id LIMIT 1', [o.orderId]), base = `/api/tenants/${o.tenantId}/stores/${o.storeId}`;
      await call('confirmOrderMs', 200, `${base}/orders/${o.orderId}/status`, { user: owner(o.tenantId), method: 'PATCH', body: { status: 'confirmed' } });
      await call('changePriceMs', 200, `${base}/products/${line.p}`, { user: owner(o.tenantId), method: 'PATCH', body: { price: `${10 + i}.50` } });
    }
    assert.deepEqual(codes.before, codes.after, `Arms disagree for customer ${user}`);
  } });
  const kinds = ['addToCartMs', 'checkoutMs', 'confirmOrderMs', 'changePriceMs'], result = Object.fromEntries(Object.entries(arms).map(([k, a]) => [k, Object.fromEntries(kinds.map(x => { assert(a[x].length > 50, `${k} ${x}: ${a[x].length} successful requests`); return [x, stats(a[x])]; }))]));
  const medianChangePct = Object.fromEntries(kinds.map(x => [x, round(100 * (result.after[x].median / result.before[x].median - 1), 1)])); console.log(JSON.stringify({ ...result, medianChangePct }, null, 1));
  saveJson('t02-checkout-cost.json', { commit, customers: total - warm, itemsPerCart: 'up to 3', cpu, ...result, medianChangePct });
} catch (e) { if (!e.throttled) throw e; } finally { for (const a of Object.values(arms)) { await a.app?.close(); await a.pool?.end(); await a.server.stop(); rmSync(a.server.base, { recursive: true, force: true }); } }
