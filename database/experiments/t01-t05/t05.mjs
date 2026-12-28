// T05: concurrency of the integrated application, on a private MySQL server.
// node t05.mjs races      overselling, lock waits, duplicate requests, authorization races, tenant isolation
// node t05.mjs deadlocks  a reproduced deadlock, its InnoDB report, and 8 workers before and after the fix
// node t05.mjs mixed      every kind of write at once through the real API  [--commit=<earlier API code>]
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { round, watchCpu, saveJson, saveText, sleep, sourceAt, startApp, stats } from './lab.mjs';
import { checkout, fillCart, fingerprint, freshServer, hooked, reconcile, reporter, seed, setStock, stockOf } from './fixtures.mjs';
import { random } from './workload.mjs';

const part = process.argv[2]; assert(['races', 'deadlocks', 'mixed'].includes(part), 'Use races, deadlocks or mixed');
const opt = Object.fromEntries(process.argv.slice(3).map(a => /^--([a-z]+)=(.+)$/.exec(a).slice(1)));
const { results, test } = reporter(`T05 ${part}`), server = await freshServer(`t05-${part}${opt.commit ? '-old' : ''}`, opt.commit ? 11 : 19), pool = server.pool(24), h = hooked(pool), observer = await server.connect(); let app;
const stopCpu = watchCpu();
const tally = list => list.reduce((o, x) => ({ ...o, [x]: (o[x] ?? 0) + 1 }), {});
const gate = () => { let open; const opened = new Promise(r => { open = r; }); return { opened, open }; };
const lockWaits = async () => (await observer.query(`SELECT wait_age_secs AS waitSecs, locked_table AS lockedTable, locked_index AS lockedIndex, waiting_lock_mode AS waitingMode, waiting_query AS waitingQuery, blocking_lock_mode AS blockingMode FROM sys.innodb_lock_waits`))[0];
const waitFor = async (check, what, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(15)) { const v = await check(); if (v) return v; } throw new Error(`Timed out waiting for ${what}`); };
const inside = async () => { const w = await lockWaits(); return w.length ? w : null; };
const deadlockReport = async () => { const [[r]] = await observer.query('SHOW ENGINE INNODB STATUS'); return /LATEST DETECTED DEADLOCK\n-+\n([\s\S]*?)\n-+\nTRANSACTIONS/.exec(r.Status)?.[1] ?? null; };
try {
  const world = await seed(pool, { tenants: 2, storesPerTenant: 2, productsPerStore: 8, customers: 40 }); app = await startApp(h.db, { source: sourceAt(opt.commit) });
  const [A, B] = world.tenants, own = A.owners[0], storeA = A.stores[0], storeB = B.stores[0], C = world.customers;
  const status = (id, to, user = own, store = storeA) => app.request(`/api/tenants/${store.tenantId}/stores/${store.id}/orders/${id}/status`, { user, method: 'PATCH', body: { status: to } });
  const order = async (c, lines, key) => { await fillCart(pool, c, lines); const r = await checkout(app, c, key); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.orders[0].orderId; };

  if (part === 'races') {
    const hot = storeA.products[0];
    await test('Last 100 units, 12 buyers x 10 units: read-then-write oversells; the real checkout never does', async () => {
      await setStock(pool, hot, 100); const conns = await Promise.all(Array.from({ length: 12 }, () => server.connect())); let accepted = 0;
      await Promise.all(conns.map(async c => { await c.beginTransaction(); const [[r]] = await c.execute('SELECT quantity_on_hand AS q FROM inventory WHERE product_id=?', [hot]); await sleep(30); if (r.q >= 10) { await c.execute('UPDATE inventory SET quantity_on_hand=? WHERE product_id=?', [r.q - 10, hot]); accepted++; } await c.commit(); }));
      await Promise.all(conns.map(c => c.end())); const naive = { accepted, unitsPromised: accepted * 10, stockLeft: await stockOf(pool, hot) };
      assert(naive.unitsPromised > 100); await pool.execute('UPDATE inventory SET quantity_on_hand=100 WHERE product_id=?', [hot]);
      const rounds = []; for (let r = 1; r <= 5; r++) {
        await setStock(pool, hot, 100); for (const c of C.slice(0, 12)) await fillCart(pool, c, [[hot, 10]]);
        const codes = (await Promise.all(C.slice(0, 12).map((c, i) => checkout(app, c, `last-${r}-${i}`)))).map(x => x.status); assert.deepEqual(tally(codes), { 201: 10, 409: 2 }); assert.equal(await stockOf(pool, hot), 0); rounds.push({ ...tally(codes), stockLeft: 0, oversold: 0 });
      }
      await reconcile(pool, 'last units'); return { naiveReadThenWrite: naive, realCheckoutRounds: rounds };
    });
    await test('Row locks: a second buyer of the same product waits; a buyer of another product does not', async () => {
      for (const p of storeA.products) await setStock(pool, p, 500); await fillCart(pool, C[0], [[hot, 1]]); await fillCart(pool, C[1], [[hot, 1]]); await fillCart(pool, C[2], [[storeA.products[1], 1]]);
      const held = gate(), go = gate(); let first = true;
      h.hooks.after = async sql => { if (/^\s*UPDATE inventory/.test(sql) && first) { first = false; held.open(); await go.opened; } };
      const one = checkout(app, C[0], 'wait-1'); await held.opened; const t = performance.now(), two = checkout(app, C[1], 'wait-2').then(r => [r, performance.now() - t]);
      const waits = await waitFor(inside, 'a lock wait'), other = performance.now(), three = await checkout(app, C[2], 'wait-3'), otherMs = performance.now() - other; assert.equal(three.status, 201);
      const [locks] = await observer.query("SELECT ENGINE_TRANSACTION_ID AS trx, OBJECT_NAME AS tableName, INDEX_NAME AS indexName, LOCK_MODE AS mode, LOCK_STATUS AS status, LOCK_DATA AS data FROM performance_schema.data_locks WHERE OBJECT_NAME='inventory' AND LOCK_TYPE='RECORD'");
      await sleep(200); go.open(); h.reset(); assert.equal((await one).status, 201); const [r2, ms2] = await two; assert.equal(r2.status, 201); return { sameProductWaitedMs: round(ms2, 0), otherProductMs: round(otherMs, 0), waits, inventoryLocks: locks };
    });
    await test('Same idempotency key sent 8 times at once: one order, seven replays', async () => {
      await fillCart(pool, C[3], [[hot, 2], [storeB.products[0], 1]]); const before = await stockOf(pool, hot); const rs = await Promise.all(Array.from({ length: 8 }, () => checkout(app, C[3], 'same-key')));
      assert.deepEqual(tally(rs.map(r => r.status)), { 200: 7, 201: 1 }); assert.equal(new Set(rs.map(r => r.body.checkoutReference)).size, 1); assert.equal(await stockOf(pool, hot), before - 2); return tally(rs.map(r => r.status));
    });
    await test('Same cart, 8 different keys at once: the cart is sold once', async () => {
      await fillCart(pool, C[4], [[hot, 2]]); const before = await stockOf(pool, hot); const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => checkout(app, C[4], `cart-${i}`))); assert.deepEqual(tally(rs.map(r => r.status)), { 201: 1, 409: 7 }); assert.equal(await stockOf(pool, hot), before - 2); return tally(rs.map(r => r.status));
    });
    await test('Cancel races with "processing", 20 times: exactly one wins, stock returns at most once', async () => {
      const out = []; for (let i = 0; i < 20; i++) { const id = await order(C[5], [[hot, 3]], `cancel-${i}`); assert.equal((await status(id, 'confirmed')).status, 200); const before = await stockOf(pool, hot);
        const [c1, c2, m] = await Promise.all([app.request(`/api/customer/orders/${id}/cancel`, { user: C[5].userId, method: 'POST' }), app.request(`/api/customer/orders/${id}/cancel`, { user: C[5].userId, method: 'POST' }), status(id, 'processing')]);
        const cancelled = c1.status === 200, won = cancelled ? 'cancel' : 'processing'; assert.equal(m.status, cancelled ? 409 : 200); assert.equal(c2.status, c1.status); assert.equal(await stockOf(pool, hot), before + (cancelled ? 3 : 0)); out.push(won); }
      await reconcile(pool, 'cancel race'); return tally(out);
    });
    await test('Store suspended while a checkout is running: the checkout sees the suspension and sells nothing', async () => {
      await fillCart(pool, C[6], [[storeB.products[1], 1]]); const before = await stockOf(pool, storeB.products[1]), held = gate(), go = gate();
      h.hooks.after = async sql => { if (/FROM cart_items/.test(sql) && /FOR UPDATE/.test(sql)) { held.open(); await go.opened; } };
      const buying = checkout(app, C[6], 'suspend'); await held.opened; h.hooks.after = null; const s = await app.request(`/api/admin/stores/${storeB.id}/status`, { user: world.admins[0], method: 'PATCH', body: { status: 'suspended' } }); go.open();
      const r = await buying; assert.equal(s.status, 200); assert.equal(r.status, 409); assert.equal(await stockOf(pool, storeB.products[1]), before); await pool.execute("UPDATE stores SET status='active' WHERE id=?", [storeB.id]); return { suspension: s.status, checkout: `${r.status} ${r.body.error}` };
    });
    await test('Membership revoked after the merchant request was authenticated: the write is refused', async () => {
      const id = await order(C[7], [[hot, 1]], 'revoke'), seller = A.owners[1], held = gate(), go = gate();
      h.hooks.before = async (sql, p) => { if (/FROM users WHERE id = \? FOR UPDATE/.test(sql) && String(p[0]) === seller) { h.hooks.before = null; held.open(); await go.opened; } };
      const change = status(id, 'confirmed', seller); await held.opened; const rm = await app.request(`/api/admin/users/${seller}/memberships/${A.id}`, { user: world.admins[0], method: 'DELETE' }); go.open(); const r = await change;
      assert.equal(rm.status, 200); assert.equal(r.status, 403); const [[o]] = await pool.execute('SELECT status FROM orders WHERE id=?', [id]); assert.equal(o.status, 'pending');
      await pool.execute("INSERT INTO tenant_memberships (tenant_id,user_id,role) VALUES (?,?,'owner')", [A.id, seller]); return { revoke: rm.status, write: `${r.status} ${r.body.error}`, orderStatus: o.status };
    });
    await test('Two admins remove the last two owners at once, 10 times: one owner always remains', async () => {
      const out = []; for (let i = 0; i < 10; i++) { const rs = await Promise.all(A.owners.map((o, k) => app.request(`/api/admin/users/${o}/memberships/${A.id}`, { user: world.admins[k], method: 'DELETE' }))); assert.deepEqual(tally(rs.map(r => r.status)), { 200: 1, 409: 1 }); out.push(rs.map(r => r.status).join('/')); await pool.execute("INSERT IGNORE INTO tenant_memberships (tenant_id,user_id,role) SELECT ?,id,'owner' FROM users WHERE id IN (?,?)", [A.id, ...A.owners]); } return tally(out);
    });
    await test('Tenant isolation under load: owner B attacks tenant A while A is selling; nothing leaks or changes', async () => {
      const id = await order(C[8], [[hot, 1]], 'victim'), attacker = B.owners[0], a = `/api/tenants/${A.id}/stores/${storeA.id}`, mixed = `/api/tenants/${B.id}/stores/${storeA.id}`, p = storeA.products[2], price = async () => (await pool.execute('SELECT price,active FROM products WHERE id=?', [p]))[0][0];
      const attacks = [['read orders', `${a}/orders`], ['read order', `${a}/orders/${id}`], ['read sales', `${a}/analytics/sales`], ['read inventory', `${a}/inventory`], ['read products', `${a}/products`],
        ['change order', `${a}/orders/${id}/status`, 'PATCH', { status: 'cancelled' }], ['change price', `${a}/products/${p}`, 'PATCH', { price: '0.01' }], ['change stock', `${a}/products/${p}/inventory/adjustments`, 'POST', { quantityDelta: 999 }], ['delete product', `${a}/products/${p}`, 'DELETE'],
        ['own tenant ID with the victim store: orders', `${mixed}/orders`], ['own tenant ID with the victim store: order', `${mixed}/orders/${id}/status`, 'PATCH', { status: 'cancelled' }], ['own tenant ID with the victim store: price', `${mixed}/products/${p}`, 'PATCH', { price: '0.01' }],
        ['another customer reads the order', `/api/customer/orders/${id}`, 'GET', undefined, C[9].userId], ['another customer cancels the order', `/api/customer/orders/${id}/cancel`, 'POST', undefined, C[9].userId], ['merchant opens admin users', '/api/admin/users']];
      const initial = JSON.stringify(await price()), stock = await stockOf(pool, p), seen = {}; let sold = 0, stop = false;
      const selling = Promise.all(C.slice(10, 14).map(async (c, w) => { for (let i = 0; !stop; i++) { await fillCart(pool, c, [[hot, 1], [storeB.products[2], 1]]); const r = await checkout(app, c, `load-${w}-${i}`); assert.equal(r.status, 201); sold++; } }));
      for (let r = 0; r < 10; r++) await Promise.all(attacks.map(async ([name, path, method = 'GET', body, user = attacker], i) => { const x = await app.request(path, { user, method, body, ...(method === 'POST' && { key: `attack-${r}-${i}` }) }); assert([403, 404].includes(x.status), `${name}: ${x.status}`); assert.deepEqual(Object.keys(x.body), ['error']); (seen[name] ??= new Set()).add(x.status); }));
      stop = true; await selling; assert.equal(JSON.stringify(await price()), initial); assert.equal(await stockOf(pool, p), stock); const [[o]] = await pool.execute('SELECT status FROM orders WHERE id=?', [id]); assert.equal(o.status, 'pending'); await reconcile(pool, 'isolation');
      return { attempts: attacks.length * 10, legitimateCheckoutsMeanwhile: sold, replies: Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, [...v].join('/')])) };
    });
    await test('Lock wait timeout (1205): full rollback, a clear retryable reply, then success', async () => {
      h.reset(); await fillCart(pool, C[15], [[hot, 1], [storeA.products[3], 1]]); const before = await fingerprint(pool), blocker = await server.connect(); await blocker.beginTransaction(); await blocker.execute('SELECT 1 FROM inventory WHERE product_id=? FOR UPDATE', [storeA.products[3]]);
      h.hooks.before = async (sql, _p, c, n) => { if (n === 1) await c.query('SET SESSION innodb_lock_wait_timeout=1'); }; const r = await checkout(app, C[15], 'timeout'); h.hooks.before = async (sql, _p, c, n) => { if (n === 1) await c.query('SET SESSION innodb_lock_wait_timeout=50'); };
      const unchanged = await fingerprint(pool) === before, seen = h.errors[1205]; await blocker.rollback(); await blocker.end(); const again = await checkout(app, C[15], 'timeout'); h.reset(); assert(unchanged); assert.equal(seen, 1); assert.equal(again.status, 201); if (!opt.commit) assert.equal(r.status, 503);
      return { timeoutReply: r.status, retryAfter: r.headers.get('retry-after'), error: r.body.error, tablesUnchanged: unchanged, retryReply: again.status };
    });
  }

  if (part === 'deadlocks') {
    const [X, Y] = [storeA.products[0], storeA.products[1]];
    await test('Two checkouts of the same two products in opposite order deadlock (1213)', async () => {
      const a = await server.connect(), b = await server.connect(), take = 'UPDATE inventory SET quantity_on_hand=quantity_on_hand-1 WHERE product_id=? AND quantity_on_hand>reserved_quantity', log = [];
      const step = async (who, c, p) => { const t = performance.now(); try { await c.execute(take, [p]); log.push(`${who}: sold product ${p} (waited ${round(performance.now() - t, 0)} ms)`); return null; } catch (e) { log.push(`${who}: product ${p} -> ERROR ${e.errno} (${e.sqlState}) ${e.message}`); return e; } };
      await a.beginTransaction(); await b.beginTransaction(); await step('Checkout A', a, X); await step('Checkout B', b, Y); const wait = step('Checkout A', a, Y); const waits = await waitFor(inside, 'A to wait'); const errB = await step('Checkout B', b, X), errA = await wait;
      assert.equal([errA, errB].filter(e => e?.errno === 1213).length, 1); const survivor = errA ? b : a; await (errA ? a : b).rollback(); await survivor.commit(); await a.end(); await b.end();
      const report = await deadlockReport(); assert(report.includes('WE ROLL BACK TRANSACTION')); saveText('t05-innodb-deadlock.txt', `Reproduced on the private lab with t05.mjs deadlocks\n\n${log.join('\n')}\n\nSHOW ENGINE INNODB STATUS, LATEST DETECTED DEADLOCK\n${report}`);
      for (const p of [X, Y]) await pool.execute('UPDATE inventory SET quantity_on_hand=quantity_on_hand+1 WHERE product_id=?', [p]); return { steps: log, waits };
    });
    // Same work in every arm: sell one unit of X and Y, with a movement for each, 8 workers x 40.
    const arms = {}; async function arm(name, { ordered, attempts }) {
      for (const p of [X, Y]) await setStock(pool, p, 5000); const before = [await stockOf(pool, X), await stockOf(pool, Y)], m = { requested: 320, commits: 0, deadlocks1213: 0, timeouts1205: 0, retries: 0, gaveUp: 0 }, ms = [], started = performance.now();
      await Promise.all(Array.from({ length: 8 }, async (_, w) => { const c = await server.connect(); try { for (let i = 0; i < 40; i++) { const t = performance.now(), lines = ordered || w % 2 ? [X, Y] : [Y, X];
        for (let n = 1; ; n++) try { await c.beginTransaction(); for (const p of lines) { await c.execute('UPDATE inventory SET quantity_on_hand=quantity_on_hand-1 WHERE product_id=? AND quantity_on_hand>reserved_quantity', [p]); await sleep(2); await c.execute("INSERT INTO inventory_movements (tenant_id,store_id,product_id,movement_type,quantity_delta,note) VALUES (?,?,?,'sale',-1,'lab arm')", [A.id, storeA.id, p]); } await c.commit(); m.commits++; break; }
          catch (e) { await c.rollback(); if (e.errno === 1205) m.timeouts1205++; else if (e.errno === 1213) m.deadlocks1213++; else throw e; if (e.errno === 1205 || n === attempts) { m.gaveUp++; break; } m.retries++; await sleep(5 * 2 ** (n - 1) + Math.random() * 10); } ms.push(performance.now() - t); } } finally { await c.end(); } }));
      const seconds = (performance.now() - started) / 1000; for (const [i, p] of [X, Y].entries()) assert.equal(await stockOf(pool, p), before[i] - m.commits); arms[name] = { ...m, successPct: round(100 * m.commits / 320, 1), commitsPerSecond: round(m.commits / seconds, 1), latencyMs: stats(ms), stockMatchesCommits: true }; }
    await test('8 workers x 40 sales: before the fix, with retry only, and with fixed order plus retry', async () => {
      for (const n of [1, 2, 3]) { await arm(`opposite order, no retry (run ${n})`, { ordered: false, attempts: 1 }); await arm(`opposite order, 3 attempts (run ${n})`, { ordered: false, attempts: 3 }); await arm(`fixed order, 3 attempts (run ${n})`, { ordered: true, attempts: 3 }); }
      for (const [k, v] of Object.entries(arms)) if (k.startsWith('fixed')) { assert.equal(v.deadlocks1213, 0); assert.equal(v.commits, 320); } else assert(v.deadlocks1213 > 0); return arms;
    });
    await test('The real checkout, 8 workers with carts filled in opposite order: no deadlock', async () => {
      for (const p of storeA.products) await setStock(pool, p, 5000); h.reset(); const codes = [], ms = [], started = performance.now();
      await Promise.all(Array.from({ length: 8 }, async (_, w) => { for (let i = 0; i < 20; i++) { const lines = storeA.products.slice(0, 4).map(p => [p, 1]); await fillCart(pool, C[w], w % 2 ? lines : lines.reverse()); const t = performance.now(), r = await checkout(app, C[w], `opp-${w}-${i}`); codes.push(r.status); ms.push(performance.now() - t); } }));
      assert.deepEqual(tally(codes), { 201: 160 }); const s = h.stats(); assert.equal(s.deadlocks1213, 0); await pool.query("DELETE FROM inventory_movements WHERE note='lab arm'"); return { replies: tally(codes), ...s, latencyMs: stats(ms), seconds: round((performance.now() - started) / 1000, 1) };
    });
    await test('withTransaction retries the whole checkout after a forced deadlock and sells exactly once', async () => {
      await fillCart(pool, C[20], [[X, 1], [Y, 1]]); const before = [await stockOf(pool, X), await stockOf(pool, Y)], rival = await server.connect(); let forced = false, rivalDone; h.reset();
      // The rival holds Y with many changed rows, then asks for X while the checkout holds X and asks for Y.
      h.hooks.before = async (sql, p) => { if (!forced && /FROM inventory/.test(sql) && /FOR UPDATE/.test(sql) && String(p[2]) === String(Y)) { forced = true; await rival.beginTransaction(); await rival.query('UPDATE users SET full_name=CONCAT(full_name,"") , updated_at=NOW(3) WHERE id > ?', [C[25].userId]); await rival.execute('SELECT 1 FROM inventory WHERE product_id=? FOR UPDATE', [Y]); rivalDone = rival.execute('SELECT 1 FROM inventory WHERE product_id=? FOR UPDATE', [X]).then(() => rival.commit()); await waitFor(inside, 'the rival to wait'); } };
      const r = await checkout(app, C[20], 'forced'); await rivalDone; const s = h.stats(); h.reset(); await rival.end(); assert.equal(r.status, 201); assert.equal(s.deadlocks1213, 1); assert.equal(s.transactions, 2); assert.equal(await stockOf(pool, X), before[0] - 1); assert.equal(await stockOf(pool, Y), before[1] - 1); return { reply: 201, ...s, unitsSoldPerProduct: 1 };
    });
  }

  if (part === 'mixed') {
    await test('Everything at once for 20 s, 16 clients: no lost invariant; deadlocks and errors counted by statement', async () => {
      for (const p of world.products) await setStock(pool, p, 100000); h.reset(); const codes = {}, ms = {}, open = []; let stop = false, serial = 0; const slugs = world.stores;
      const [[d0]] = await observer.query("SELECT COUNT AS n FROM information_schema.INNODB_METRICS WHERE NAME='lock_deadlocks'");
      const act = async (name, fn) => { const t = performance.now(), r = await fn(); (codes[name] ??= {})[r.status] = (codes[name][r.status] ?? 0) + 1; (ms[name] ??= []).push(performance.now() - t); return r; };
      const pick = (r, l) => l[Math.floor(r() * l.length)];
      const shopper = async w => { const r = random(w + 1), c = C[w]; for (let i = 0; !stop; i++) { for (let k = 0; k < 3; k++) await act('add to cart', () => app.request('/api/cart/items', { user: c.userId, method: 'POST', body: { productId: pick(r, world.products), quantity: 1 } }));
        const o = await act('checkout', () => checkout(app, c, `mix-${w}-${i}`)); if (o.status === 201) { for (const x of o.body.orders) open.push(x); if (r() < .3) await act('cancel', () => app.request(`/api/customer/orders/${o.body.orders[0].orderId}/cancel`, { user: c.userId, method: 'POST' })); } if (r() < .1) await act('empty cart', () => app.request('/api/cart', { user: c.userId, method: 'DELETE' })); } };
      const merchant = async (t, k) => { const r = random(100 + k), u = t.owners[k % 2]; while (!stop) { const s = pick(r, t.stores), base = `/api/tenants/${t.id}/stores/${s.id}`, p = pick(r, s.products), o = open.find(x => x.storeId === s.id && !x.used);
        if (o) { o.used = true; for (const to of ['confirmed', 'processing', 'shipped', 'delivered']) await act('order status', () => status(o.orderId, to, u, s)); }
        await act('adjust stock', () => app.request(`${base}/products/${p}/inventory/adjustments`, { user: u, method: 'POST', key: `m-${++serial}`, body: { quantityDelta: 5 } })); await act('edit product', () => app.request(`${base}/products/${p}`, { user: u, method: 'PATCH', body: { price: `${10 + Math.floor(r() * 9)}.00` } })); await act('sales dashboard', () => app.request(`${base}/analytics/sales`, { user: u })); await sleep(20); } };
      const newMerchants = async w => { for (let i = 0; i < 6 && !stop; i++) { const c = C[20 + w * 6 + i]; await act('onboarding', () => app.request('/api/merchant/onboarding', { user: c.userId, method: 'POST', body: { businessName: 'New', storeName: 'New', storeSlug: `new-${w}-${i}`, currency: 'USD' } })); } };
      const adminLoop = async () => { while (!stop) { for (const s of ['suspended', 'active']) await act('suspend/activate store', () => app.request(`/api/admin/stores/${slugs[3].id}/status`, { user: world.admins[0], method: 'PATCH', body: { status: s } })); await sleep(300); } };
      const started = performance.now(), jobs = [...Array.from({ length: 9 }, (_, w) => shopper(w)), merchant(A, 0), merchant(A, 1), merchant(B, 0), merchant(B, 1), newMerchants(0), newMerchants(1), newMerchants(2), adminLoop()]; await sleep(20000); stop = true; await Promise.all(jobs); const seconds = (performance.now() - started) / 1000;
      const [[d1]] = await observer.query("SELECT COUNT AS n FROM information_schema.INNODB_METRICS WHERE NAME='lock_deadlocks'"), report = await deadlockReport(); if (report) saveText(`t05-mixed-deadlock${opt.commit ? '-before' : '-after'}.txt`, report);
      const failed = Object.values(codes).reduce((n, c) => n + Object.entries(c).filter(([k]) => Number(k) >= 500).reduce((a, [, v]) => a + v, 0), 0), inv = await reconcile(pool, 'mixed load'), requests = Object.values(ms).reduce((n, l) => n + l.length, 0);
      return { seconds: round(seconds, 1), requests, ...h.stats(), serverDeadlocks: Number(d1.n) - Number(d0.n), failedRequests5xx: failed, deadlockedStatements: { ...h.errorSql }, replies: codes, latencyMs: Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, stats(v)])), invariants: inv };
    });
  }
} finally {
  await app?.close(); await observer.end(); await pool.end(); await server.stop(); rmSync(server.base, { recursive: true, force: true });
  // Counts and rates of these two parts depend on the speed of the computer; the pass/fail races do not.
  const cpu = stopCpu(); if (cpu.throttled && part !== 'races') { console.error('CPU throttled: result rejected'); process.exit(75); }
  saveJson(`t05-${part}${opt.commit ? '-before' : ''}.json`, { mysql: server.version, options: opt, cpu: { medianMHz: cpu.medianMHz }, passed: results.filter(r => r.passed).length, failed: results.filter(r => !r.passed).length, results });
}
