// T04: ACID behaviour of the integrated application's own transactions, on a private MySQL server.
// node database/experiments/t01-t05/t04.mjs acid    (atomicity, consistency, isolation)
// node database/experiments/t01-t05/t04.mjs crash   (durability)
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { saveJson, sleep, startApp, startServer } from './lab.mjs';
import { checkout, fillCart, fingerprint, freshServer, hooked, reconcile, reporter, seed, setStock, stockOf } from './fixtures.mjs';

const part = process.argv[2] ?? 'acid'; assert(['acid', 'crash'].includes(part), 'Use acid or crash');
const instance = `t04-${part}`;
const { results, test } = reporter('T04 transactions');
let server = await freshServer(instance), pool = server.pool(12), app, settings;
const extra = {};
try {
  const world = await seed(pool), h = hooked(pool); app = await startApp(h.db);
  const [[s]] = await pool.query(`SELECT VERSION() AS version, @@transaction_isolation AS isolation, @@innodb_flush_log_at_trx_commit AS flushAtCommit, @@sync_binlog AS syncBinlog, @@log_bin AS binlog,
    @@innodb_doublewrite AS doublewrite, @@innodb_deadlock_detect AS deadlockDetect, @@innodb_lock_wait_timeout AS lockWaitTimeout, @@innodb_rollback_on_timeout AS rollbackOnTimeout, @@autocommit AS autocommit`); settings = s;
  const [A, B] = world.tenants, buyer = world.customers[0]; let serial = 0;
  const twoStoreCart = c => fillCart(pool, c, [[A.stores[0].products[0], 2], [A.stores[0].products[1], 1], [B.stores[0].products[0], 3]]);
  const newOrder = async (c = buyer) => { await fillCart(pool, c, [[A.stores[0].products[0], 2], [A.stores[0].products[2], 1]]); const r = await checkout(app, c, `order-${++serial}`); assert.equal(r.status, 201); return r.body.orders[0].orderId; };
  const orderPath = id => `/api/tenants/${A.id}/stores/${A.stores[0].id}/orders/${id}/status`, own = A.owners[0], productPath = `/api/tenants/${A.id}/stores/${A.stores[0].id}/products`;
  const newcomer = world.customers[19];

  if (part === 'acid') {
  // Every write path of the application. prepare() builds the state, act() performs one request.
  const flows = {
    'checkout across two stores': { ok: 201, prepare: async () => { await twoStoreCart(buyer); return `atomic-${++serial}`; }, act: key => checkout(app, buyer, key) },
    'customer cancels an order': { ok: 200, prepare: () => newOrder(), act: id => app.request(`/api/customer/orders/${id}/cancel`, { user: buyer.userId, method: 'POST' }) },
    'merchant delivers an order (cash collected)': { ok: 200, prepare: async () => { const id = await newOrder(); for (const status of ['confirmed', 'processing', 'shipped']) assert.equal((await app.request(orderPath(id), { user: own, method: 'PATCH', body: { status } })).status, 200); return id; },
      act: id => app.request(orderPath(id), { user: own, method: 'PATCH', body: { status: 'delivered' } }) },
    'merchant adjusts stock': { ok: 201, prepare: async () => `adjust-${++serial}`, act: key => app.request(`${productPath}/${A.stores[0].products[0]}/inventory/adjustments`, { user: own, method: 'POST', key, body: { quantityDelta: 5 } }) },
    'merchant creates a product with stock': { ok: 201, prepare: async () => `NEW-${++serial}`, act: sku => app.request(productPath, { user: own, method: 'POST', body: { name: 'New product', sku, price: '9.99', active: true, initialQuantity: 7 } }) },
    'customer adds to cart': { ok: 201, prepare: async () => fillCart(pool, buyer, []), act: () => app.request('/api/cart/items', { user: buyer.userId, method: 'POST', body: { productId: A.stores[0].products[3], quantity: 1 } }) },
    'new merchant onboarding': { ok: 201, prepare: async () => `new-store-${++serial}`, act: slug => app.request('/api/merchant/onboarding', { user: newcomer.userId, method: 'POST', body: { businessName: 'New business', storeName: 'New store', storeSlug: slug, currency: 'USD', storeCategoryId: '1' } }) },
    'admin suspends a store': { ok: 200, prepare: async () => { await pool.execute("UPDATE stores SET status='active' WHERE id=?", [B.stores[1].id]); }, act: () => app.request(`/api/admin/stores/${B.stores[1].id}/status`, { user: world.admins[0], method: 'PATCH', body: { status: 'suspended' } }) },
  };
  for (const [name, flow] of Object.entries(flows)) await test(`Atomicity: "${name}" leaves no trace when it fails at any statement or at COMMIT`, async () => {
    const input = await flow.prepare(), before = await fingerprint(pool); let points = 0, statements = [];
    for (let k = 1; ; k++) {
      let hit = false;
      h.hooks.after = (sql, _p, _c, n) => { if (n === k) { hit = true; statements.push(sql.replace(/\s+/g, ' ').trim().slice(0, 60)); throw new Error(`Injected failure after statement ${n}`); } };
      h.hooks.commit = n => { if (n < k) { hit = true; statements.push('COMMIT'); throw new Error('Injected failure before COMMIT'); } };
      const r = await flow.act(input); h.reset(); assert(hit, 'Injection did not run');
      assert.equal(r.status, 500); assert.equal(await fingerprint(pool), before, `Statement ${k} left a partial change`); points++;
      if (statements.at(-1) === 'COMMIT') break;
    }
    const done = await flow.act(input); assert.equal(done.status, flow.ok, JSON.stringify(done.body)); assert.notEqual(await fingerprint(pool), before);
    return { failurePointsTested: points, writes: statements.filter(x => /^(INSERT|UPDATE|DELETE)/.test(x)).length, thenSucceeded: done.status };
  });

  await test('Lost reply: COMMIT succeeds but the client gets an error; the same key returns the same order', async () => {
    await twoStoreCart(buyer); const stock = await stockOf(pool, A.stores[0].products[0]);
    h.hooks.committed = () => { throw new Error('Connection lost after COMMIT'); };
    const first = await checkout(app, buyer, 'lost-reply'); h.reset(); const second = await checkout(app, buyer, 'lost-reply');
    assert.equal(first.status, 500); assert.equal(second.status, 200); assert.equal(second.body.replayed, true);
    assert.equal(await stockOf(pool, A.stores[0].products[0]), stock - 2);
    const [[n]] = await pool.execute('SELECT COUNT(*) AS n FROM orders WHERE checkout_reference=?', [second.body.checkoutReference]); assert.equal(Number(n.n), 2);
    return { firstReply: 500, retryReply: 200, ordersCreated: 2, unitsDeducted: 2 };
  });
  await test('Connection killed in the middle of checkout: rolled back, and the retry succeeds', async () => {
    await twoStoreCart(buyer); const before = await fingerprint(pool); let killed = 0;
    h.hooks.after = async (sql, _p, c) => { if (/^\s*UPDATE inventory/.test(sql) && !killed++) await pool.query(`KILL ${c.threadId}`); };
    const first = await checkout(app, buyer, 'killed'); h.reset(); await sleep(200);
    assert.equal(first.status, 500); assert.equal(await fingerprint(pool), before);
    const again = await checkout(app, buyer, 'killed'); assert.equal(again.status, 201); return { killedReply: 500, tablesUnchanged: true, retryReply: 201 };
  });
  await test('Consistency: MySQL itself rejects overselling, foreign rows and wrong values', async () => {
    const p = A.stores[0].products[0], expected = {};
    for (const [rule, sql, params] of [
      ['stock below reserved', 'UPDATE inventory SET quantity_on_hand=1,reserved_quantity=2 WHERE product_id=?', [p]], ['negative stock', 'UPDATE inventory SET quantity_on_hand=quantity_on_hand-4000000000 WHERE product_id=?', [p]],
      ['product of another store in an order', 'INSERT INTO order_items (order_id,tenant_id,store_id,product_id,product_name_snapshot,sku_snapshot,unit_price,currency,quantity,line_total) SELECT id,tenant_id,store_id,?,"x","x",1,"USD",1,1 FROM orders WHERE store_id=? LIMIT 1', [B.stores[0].products[0], A.stores[0].id]],
      ['store of another tenant', 'INSERT INTO products (tenant_id,store_id,sku,name,price) VALUES (?,?,"X","x",1)', [B.id, A.stores[0].id]], ['zero movement', 'INSERT INTO inventory_movements (tenant_id,store_id,product_id,movement_type,quantity_delta) VALUES (?,?,?,"sale",0)', [A.id, A.stores[0].id, p]],
    ]) { const error = await pool.execute(sql, params).then(() => null, e => e); assert(error, `${rule} was accepted`); expected[rule] = `${error.errno} ${error.code}`; }
    return expected;
  });

  // Two-session anomalies on the real inventory table.
  const pair = async (level, fn) => { const a = await server.connect(), b = await server.connect(); try { for (const c of [a, b]) await c.query(`SET SESSION TRANSACTION ISOLATION LEVEL ${level}`); return await fn(a, b); } finally { await a.end(); await b.end(); } };
  const read = async (c, p) => Number((await c.execute('SELECT quantity_on_hand AS q FROM inventory WHERE product_id=?', [p]))[0][0].q), hot = A.stores[1].products[0];
  await test('Anomaly 1, lost update: REPEATABLE READ loses a sale; a guarded UPDATE does not', async () => {
    const unsafe = await pair('REPEATABLE READ', async (a, b) => { await setStock(pool, hot, 100); await a.beginTransaction(); await b.beginTransaction(); const x = await read(a, hot), y = await read(b, hot);
      await a.execute('UPDATE inventory SET quantity_on_hand=? WHERE product_id=?', [x - 3, hot]); await a.commit(); await b.execute('UPDATE inventory SET quantity_on_hand=? WHERE product_id=?', [y - 2, hot]); await b.commit(); return read(pool, hot); });
    const guarded = 'UPDATE inventory SET quantity_on_hand=quantity_on_hand-? WHERE product_id=? AND quantity_on_hand>=reserved_quantity+?';
    const safe = await pair('REPEATABLE READ', async (a, b) => { await pool.execute('UPDATE inventory SET quantity_on_hand=100 WHERE product_id=?', [hot]); await a.beginTransaction(); await b.beginTransaction(); await read(a, hot); await read(b, hot);
      await a.execute(guarded, [3, hot, 3]); await a.commit(); await b.execute(guarded, [2, hot, 2]); await b.commit(); return read(pool, hot); });
    assert.equal(unsafe, 98); assert.equal(safe, 95); await pool.execute('UPDATE inventory SET quantity_on_hand=100 WHERE product_id=?', [hot]);
    return { start: 100, sold: '3 + 2', unsafeFinal: unsafe, guardedFinal: safe, correct: 95 };
  });
  await test('Anomaly 2, non-repeatable read: READ COMMITTED changes its answer; REPEATABLE READ does not', async () => {
    const out = {}; for (const level of ['READ COMMITTED', 'REPEATABLE READ']) out[level] = await pair(level, async (a, b) => { await setStock(pool, hot, 100); await a.beginTransaction(); const first = await read(a, hot); await setStock(b, hot, 90); const second = await read(a, hot); await a.commit(); return [first, second]; });
    assert.deepEqual(out, { 'READ COMMITTED': [100, 90], 'REPEATABLE READ': [100, 100] }); return out;
  });
  await test('Real sales dashboard: an order placed between its queries splits top products from the order figures under READ COMMITTED, not under REPEATABLE READ', async () => {
    const out = {}; let c = 3;
    for (const level of ['READ COMMITTED', 'REPEATABLE READ']) {
      const shopper = world.customers[++c]; await fillCart(pool, shopper, [[A.stores[1].products[1], 1]]); let placed = false;
      const [[{ today }]] = await pool.query('SELECT CAST(CURDATE() AS CHAR) AS today'); // The day of this server, which is not always the UTC day.
      const [[{ units }]] = await pool.execute("SELECT COALESCE(SUM(i.quantity),0) AS units FROM orders o JOIN order_items i ON i.order_id=o.id WHERE o.store_id=? AND o.status<>'cancelled'", [A.stores[1].id]);
      h.hooks.before = async (sql, _p, conn, n) => { if (/tenant_memberships m\s+JOIN tenants/.test(sql) && n === 1) { await conn.query('COMMIT'); await conn.query(`SET SESSION TRANSACTION ISOLATION LEVEL ${level}`); await conn.query('START TRANSACTION'); } };
      h.hooks.after = async sql => { if (/AS cancelledOrders/.test(sql) && !placed) { placed = true; h.hooks.before = null; assert.equal((await checkout(app, shopper, `dash-${c}`)).status, 201); } };
      const r = await app.request(`/api/tenants/${A.id}/stores/${A.stores[1].id}/analytics/sales?from=${today}&to=${today}`, { user: own }); h.reset(); assert.equal(r.status, 200);
      out[level] = { totals: r.body.totals.reduce((n, t) => n + t.orders, 0), byStatus: r.body.ordersByStatus.reduce((n, t) => n + t.count, 0), daily: r.body.daily.reduce((n, t) => n + t.orders, 0), unitsBefore: Number(units), units: r.body.topProducts.reduce((n, t) => n + t.units, 0) };
    }
    // Totals, statuses and days come from one statement, so they agree at any level. The top products are a second statement.
    for (const x of Object.values(out)) { assert.equal(x.totals, x.byStatus); assert.equal(x.totals, x.daily); }
    assert.equal(out['READ COMMITTED'].units, out['READ COMMITTED'].unitsBefore + 1); assert.equal(out['REPEATABLE READ'].units, out['REPEATABLE READ'].unitsBefore); return out;
  });
  await test('All business invariants hold after every scenario above', () => reconcile(pool, 'after atomicity tests'));

  }
  if (part === 'crash') {
  await app.close(); await pool.end();
  await test('Durability: mysqld killed with SIGKILL during live checkouts; no confirmed order is lost', async () => {
    const rounds = [];
    for (let round = 1; round <= 3; round++) {
      pool = server.pool(12); app = await startApp(pool); for (const p of world.products) await setStock(pool, p, 100000);
      const confirmed = [], unknown = []; let stop = false;
      const worker = async w => { const c = world.customers[w]; for (let i = 0; !stop; i++) {
        const key = `crash-${round}-${w}-${i}`; try { await fillCart(pool, c, [[world.products[(w + i) % world.products.length], 1], [world.products[(w + i + 5) % world.products.length], 2]]); } catch { return; }
        const r = await checkout(app, c, key).catch(() => null); if (r?.status === 201) confirmed.push({ key, ref: r.body.checkoutReference, orders: r.body.orders.length }); else { unknown.push({ c, key, status: r?.status }); return; } } };
      const workers = Array.from({ length: 8 }, (_, w) => worker(w)); let ended = false; const all = Promise.all(workers).then(() => { ended = true; }); while (confirmed.length < 60 * round) { assert(!ended, `All workers stopped: ${JSON.stringify(unknown.map(u => u.status))}`); await sleep(5); }
      await server.crash(); stop = true; await all; await app.close(); await pool.end().catch(() => {});
      server = await startServer(instance); pool = server.pool(12); app = await startApp(pool);
      let lost = 0; for (const o of confirmed) { const [[n]] = await pool.execute('SELECT COUNT(*) AS n FROM orders WHERE checkout_reference=?', [o.ref]); if (Number(n.n) !== o.orders) lost++; }
      assert.equal(lost, 0); await reconcile(pool, `crash round ${round}`);
      // The interrupted customers retry with the same key: either a replay of a committed order or a first success.
      const retries = {}; for (const { c, key } of unknown) { const r = await checkout(app, c, key); const label = r.status === 200 ? 'already committed, replayed' : r.status === 201 ? 'rolled back by the crash, now completed' : `${r.status} ${r.body.error}`; retries[label] = (retries[label] ?? 0) + 1; }
      await reconcile(pool, `retries of round ${round}`); rounds.push({ round, confirmedBeforeKill: confirmed.length, confirmedLost: lost, interrupted: unknown.length, retries }); await app.close(); await pool.end();
    }
    extra.recoveryLog = (await import('node:fs')).readFileSync(`${server.base}/mysql.log`, 'utf8').split('\n').filter(l => /crash recovery|recovered|ready for connections|[Rr]olling back|rollback/.test(l)).map(l => l.replaceAll(server.base, '<lab>')).slice(-14);
    return rounds;
  });
  }
} finally {
  await app?.close().catch(() => {}); await pool.end().catch(() => {}); await server.stop(); rmSync(server.base, { recursive: true, force: true });
  saveJson(`t04-${part}.json`, { settings, passed: results.filter(r => r.passed).length, failed: results.filter(r => !r.passed).length, results, ...extra });
}
