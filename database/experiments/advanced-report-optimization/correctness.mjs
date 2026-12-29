// Proves that the reports of the proposal return exactly what the committed reports return, and that nothing gets lost.
// The authority is the API code of commit b268c58, which reads only orders and order_items. Both versions of the API answer
// the same requests on the same small private MySQL 8.0.46 server, and the complete JSON answers are compared.
//   node database/experiments/advanced-report-optimization/correctness.mjs [--part=reports|maintenance|concurrency|release]
import { repository } from './env.mjs';
import { applyProposal } from './arms.mjs';
import { addOrder, addWhole, answers, authority, change, compared, correct, pending, pick, r, ranges, rollback, same, world } from './world.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { applyFile, saveJson, sleep, startApp, startServer } from '../t01-t05/lab.mjs';
import { checkout, fillCart, reconcile, reporter } from '../t01-t05/fixtures.mjs';
import { random } from '../t01-t05/workload.mjs';
import { orderTotals, orderTotalsReady, rebuildOrderTotals, refreshOrderTotals, verifyOrderTotals } from '../../../apps/api/src/order-totals.js';

const part = /^--part=(reports|maintenance|concurrency|release)$/.exec(process.argv[2] ?? '')?.[1]; assert(part || process.argv.length === 2);
const T = reporter('Daily order totals: equivalence with the committed API');

const parts = {
  async reports() {
    const w = await world('correct-reports'), day = n => `2026-0${1 + Math.floor(n / 28)}-${String(1 + n % 28).padStart(2, '0')}`;
    try {
      await T.test('No orders at all: same empty answers without, with empty and with built totals', async () => { await same(w); await rebuildOrderTotals(w.conn); assert.equal(await orderTotalsReady(w.conn), true); await same(w); });
      await T.test('400 orders in 9 stores of 3 tenants, 3 currencies, every status and payment status: same answers before any refresh', async () => {
        for (let i = 0; i < 400; i++) w.data.last = await addWhole(w); assert.equal(await pending(w), 400); await same(w); return { pendingChanges: 400 }; });
      await T.test('Same answers after a refresh, and nothing is pending', async () => { const { movedChanges } = await refreshOrderTotals(w.conn); assert.equal(movedChanges, 400); assert.equal(await pending(w), 0); await same(w); return { comparedRows: await correct(w) }; });
      await T.test('Refreshing again changes nothing', async () => { const before = await answers(w), f = async () => (await w.conn.query('SELECT * FROM order_daily_totals ORDER BY 1,2,3,4,5,6'))[0], rows = await f();
        assert.deepEqual(await refreshOrderTotals(w.conn), { movedChanges: 0 }); assert.deepEqual(await f(), rows); assert.equal(await answers(w), before); return { answersSha256: before }; });
      await T.test('600 random changes in 12 rounds (status, payment, refund, amount, date, currency, delete, insert) with refreshes in between: same answers after each', async () => {
        for (let round = 0; round < 12; round++) { for (let i = 0; i < 50; i++) await change(w.pool, w); if (round % 3 === 1) await refreshOrderTotals(w.conn, { batch: 7 });
          await same(w, [...ranges.slice(0, 4), ...Array.from({ length: 4 }, () => { const [a, b] = [Math.floor(r() * 112), Math.floor(r() * 112)].sort((x, y) => x - y); return `from=${day(a)}&to=${day(b)}`; })]); }
        return { comparedRows: await correct(w) }; });
      await T.test('A row that ends in the state it started in leaves no trace; an update of other columns records nothing', async () => {
        await refreshOrderTotals(w.conn); const [[o]] = await w.pool.query("SELECT id,status FROM orders WHERE status<>'shipped' LIMIT 1");
        await w.pool.query("UPDATE orders SET shipping_name='x' WHERE id=?", [o.id]); assert.equal(await pending(w), 0);
        await w.pool.query("UPDATE orders SET status='shipped' WHERE id=?", [o.id]); await w.pool.query('UPDATE orders SET status=? WHERE id=?', [o.status, o.id]); assert.equal(await pending(w), 4); await same(w); await refreshOrderTotals(w.conn); await same(w); await correct(w); });
      await T.test('A rolled back order or status change is not counted', async () => {
        const c = await w.server.connect(), before = await answers(w); await c.beginTransaction(); await addOrder(c, w); await c.query("UPDATE orders SET status='cancelled' ORDER BY id LIMIT 20"); assert.equal(await answers(w), before); await c.rollback(); await c.end(); assert.equal(await pending(w), 0); assert.equal(await answers(w), before); await same(w); });
      await T.test('Sales reports: other tenants 403, foreign store 404, no sign-in 401, customers on the overview 403, exactly as before', async () => {
        const [a, b] = w.data.tenants, path = (t, s) => `/api/tenants/${t.id}/stores/${s.id}/analytics/sales`, seen = [];
        for (const [p, user, expected] of [[path(a, a.stores[0]), b.owners[0], 403], [path(a, b.stores[0]), a.owners[0], 404], [path(a, a.stores[0]), undefined, 401], [path(a, a.stores[0]), '9002', 403], [path(a, a.stores[0]), '9001', 200], [path(a, a.stores[0]), w.data.admins[0], 403],
          ['/api/admin/analytics/overview', w.data.customers[0].userId, 403], ['/api/admin/analytics/overview', undefined, 401], [`${path(a, a.stores[0])}?from=2026-02-30`, a.owners[0], 400]]) {
          const [x, y] = [await w.old.request(p, { user }), await w.app.request(p, { user })]; assert.equal(y.status, expected, p); assert.equal(x.status, expected); assert.deepEqual(y.body, x.body); seen.push(expected); } return seen; });
      await T.test('Every store total contains only orders of that tenant and store', async () => { for (const s of w.data.stores) { const t = orderTotals({ tenant: s.tenantId, store: s.id }); const [[x]] = await w.pool.query(`SELECT COALESCE(SUM(n),0) AS n FROM (${t.sql}) t`, t.params), [[y]] = await w.pool.query('SELECT COUNT(*) AS n FROM orders WHERE tenant_id=? AND store_id=?', [s.tenantId, s.id]); assert.equal(Number(x.n), Number(y.n)); }
        const wrong = orderTotals({ tenant: w.data.tenants[0].id, store: w.data.tenants[1].stores[0].id }); assert.equal((await w.pool.query(wrong.sql, wrong.params))[0].length, 0); });
      await T.test('Withdrawn and renamed products, and suspended stores, keep the same report', async () => { await w.pool.query("UPDATE products SET active=0 WHERE id%2=0"); await w.pool.query("UPDATE products SET name=CONCAT('Renamed ',id) WHERE id%3=0"); await w.pool.query("UPDATE stores SET status='suspended' WHERE id%2=0"); await same(w, ranges.slice(0, 3)); });
    } finally { await w.close(); }
  },
  async maintenance() {
    let w = await world('correct-maintenance', { deploy: false });
    try {
      for (let i = 0; i < 150; i++) w.data.last = await addWhole(w);
      await T.test('Before the proposal is applied: same answers, orders work', async () => { assert.equal(await orderTotalsReady(w.conn), false); await same(w); });
      await T.test('Tables and triggers without a first fill: reports still read orders', async () => { await applyProposal(w.server); w.data.last = await addWhole(w); assert.equal(await orderTotalsReady(w.conn), false); await same(w, ranges.slice(0, 4)); });
      await T.test('The first rebuild fills the totals, although changes were already recorded; refresh never does it by itself', async () => { for (let i = 0; i < 20; i++) await change(w.pool, w); await assert.rejects(refreshOrderTotals(w.conn), /not built yet; run rebuild/); assert.equal(await orderTotalsReady(w.conn), false); const result = await rebuildOrderTotals(w.conn); assert.equal(result.rebuilt, true); assert.equal(await pending(w), 0); await same(w); await correct(w); return result; });
      await T.test('An account without rights on the totals still creates and changes orders, and its reports read orders', async () => {
        await w.pool.query("CREATE USER basic@localhost IDENTIFIED BY ''"); const [[{ db }]] = await w.pool.query('SELECT DATABASE() AS db');
        for (const t of ['orders', 'order_items', 'products', 'stores', 'tenants', 'users', 'customers', 'tenant_memberships']) await w.pool.query(`GRANT SELECT, INSERT, UPDATE ON ${db}.${t} TO basic@localhost`);
        const pool = w.server.pool(4, { user: 'basic' }), app = await startApp(pool); try { const before = await pending(w); const id = await addOrder(pool, w); await pool.query("UPDATE orders SET status=IF(status='shipped','pending','shipped') WHERE id=?", [id]); assert.equal(await pending(w), before + 3);
          assert.equal(await orderTotalsReady(pool), false); await assert.rejects(pool.query('SELECT * FROM order_total_changes'), { code: 'ER_TABLEACCESS_DENIED_ERROR' });
          const s = w.data.stores[0], owner = w.data.tenants[0].owners[0], path = `/api/tenants/${s.tenantId}/stores/${s.id}/analytics/sales?from=2026-01-01&to=2026-04-30`; assert.deepEqual((await app.request(path, { user: owner })).body, (await w.old.request(path, { user: owner })).body); assert.deepEqual((await app.request('/api/admin/analytics/overview', { user: w.data.admins[0] })).body, (await w.old.request('/api/admin/analytics/overview', { user: w.data.admins[0] })).body);
        } finally { await app.close(); await pool.end(); } await same(w, ranges.slice(0, 3)); });
      await T.test('A refresh that fails between two steps changes nothing; the next one completes', async () => {
        for (let i = 0; i < 60; i++) await change(w.pool, w); const before = await answers(w), waiting = await pending(w); let queries = 0;
        for (const stopAt of [5, 6, 7, 8]) { queries = 0; const c = await w.server.connect(), failing = new Proxy(c, { get: (t, k) => k === 'query' ? async (...a) => { if (++queries === stopAt) throw new Error('interrupted'); return t.query(...a); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k] });
          await assert.rejects(refreshOrderTotals(failing, { batch: 10 }), /interrupted/); await c.end(); assert.equal(await pending(w), waiting); assert.equal(await answers(w), before); }
        await assert.rejects(refreshOrderTotals(w.conn, { batch: 10, afterBatch: n => { if (n >= 30) throw new Error('stopped after three batches'); } }), /three batches/); assert.equal(await pending(w), waiting - 30); assert.equal(await answers(w), before);
        await refreshOrderTotals(w.conn, { batch: 10 }); assert.equal(await pending(w), 0); assert.equal(await answers(w), before); await same(w); await correct(w); return { waiting }; });
      await T.test('The server is killed during a refresh and during a rebuild: same answers after recovery', async () => {
        for (let i = 0; i < 80; i++) await change(w.pool, w); const before = await answers(w), seen = [];
        for (const work of [c => refreshOrderTotals(c, { batch: 20, afterBatch: n => { if (n === 40) kill(); } }), c => rebuildOrderTotals(new Proxy(c, { get: (t, k) => k === 'query' ? async (...a) => { const x = await t.query(...a); if (/^INSERT INTO order_daily_totals/.test(a[0])) kill(); return x; } : typeof t[k] === 'function' ? t[k].bind(t) : t[k] }))]) {
          const kill = () => execFileSync('podman', ['kill', '-s', 'KILL', `matjari-aro-${w.server.pid}`], { stdio: 'ignore' }); const c = await w.server.connect(); c.on('error', () => {}); await assert.rejects(work(c)); c.destroy();
          w.conn.destroy(); w.pool.end().catch(() => {}); await Promise.all([w.old.close(), w.app.close()]); await w.server.stop(); w.server = await startServer('correct-maintenance'); const { server } = w;
          w.pool = server.pool(24); w.old = await startApp(w.pool, { source: authority }); w.app = await startApp(w.pool); w.conn = await server.connect(); w.close = async () => { await w.old.close(); await w.app.close(); await w.conn.end().catch(() => {}); await w.pool.end(); await server.stop(); };
          assert.equal(await answers(w), before); await same(w, ranges.slice(0, 3)); seen.push(await pending(w)); await correct(w); }
        await refreshOrderTotals(w.conn); assert.equal(await answers(w), before); return { pendingAfterEachCrash: seen }; });
      await T.test('A total that was changed by hand is found by verify and repaired by rebuild', async () => { await w.pool.query('UPDATE order_daily_totals SET order_count=order_count+1 LIMIT 1'); assert.equal((await verifyOrderTotals(w.conn)).differences.length, 1); await rebuildOrderTotals(w.conn); await correct(w); await same(w, ranges.slice(0, 3)); });
      await T.test('A missing trigger: the next report reads orders, and maintenance refuses without changing anything (more in safety.mjs)', async () => {
        const [[t]] = await w.pool.query('SHOW CREATE TRIGGER orders_totals_update'), state = async () => JSON.stringify((await w.pool.query('SELECT * FROM order_totals_state'))[0]), before = await state();
        await w.pool.query('DROP TRIGGER orders_totals_update'); assert.equal(await orderTotalsReady(w.conn), false); for (let i = 0; i < 10; i++) await change(w.pool, w); await same(w);
        for (const work of [refreshOrderTotals, rebuildOrderTotals]) await assert.rejects(work(w.conn), /not in use, reports read orders: orders_totals_update missing/); assert.match((await verifyOrderTotals(w.conn)).reason, /orders_totals_update missing/); assert.equal(await state(), before);
        await w.pool.query(t['SQL Original Statement']); await assert.rejects(refreshOrderTotals(w.conn), /dropped or created again/); await same(w, ranges.slice(0, 4)); await rebuildOrderTotals(w.conn); assert.equal(await orderTotalsReady(w.conn), true); await same(w, ranges.slice(0, 4)); await correct(w); });
      await T.test('Rollback: tables and triggers disappear, orders are untouched, both versions still agree, and it can be applied again', async () => {
        const f = async () => (await w.pool.query('CHECKSUM TABLE orders, order_items, payments'))[0], before = await f(), shown = await answers(w); await applyFile(w.server, rollback); assert.deepEqual(await f(), before);
        const [left] = await w.pool.query("SELECT table_name AS n FROM information_schema.tables WHERE table_schema=DATABASE() AND (table_name LIKE 'order\\_%total%' OR table_name='product_daily_sales') UNION ALL SELECT trigger_name FROM information_schema.triggers WHERE trigger_schema=DATABASE() UNION ALL SELECT routine_name FROM information_schema.routines WHERE routine_schema=DATABASE()"); assert.deepEqual(left, []);
        assert.equal(await answers(w), shown); for (let i = 0; i < 20; i++) await change(w.pool, w); await same(w); await applyProposal(w.server); await rebuildOrderTotals(w.conn); await same(w); await correct(w); });
    } finally { await w.close(); }
  },
  async concurrency() {
    const w = await world('correct-concurrency');
    try {
      await rebuildOrderTotals(w.conn);
      await T.test('An older order that commits after a refresh is not lost', async () => {
        const [early, late] = [await w.server.connect(), await w.server.connect()]; await early.beginTransaction(); const a = await addOrder(early, w), b = await addOrder(late, w); assert(a < b);
        assert.equal((await refreshOrderTotals(w.conn)).movedChanges, 1); await early.commit(); assert.equal(await pending(w), 1); await same(w); await correct(w); await refreshOrderTotals(w.conn); await same(w); await correct(w); await early.end(); await late.end(); });
      await T.test('New orders do not wait for an open refresh, nor for an open order of the same store and day', async () => {
        const [a, b, c] = await Promise.all([1, 2, 3].map(() => w.server.connect())); await b.query('SET innodb_lock_wait_timeout=1'); const s = { store: w.data.stores[0], at: '2026-03-03 10:00:00' }; await a.beginTransaction(); await addOrder(a, w, s); await addOrder(b, w, s); await a.commit();
        let ms = 0; await refreshOrderTotals(new Proxy(c, { get: (t, k) => k === 'commit' ? async () => { const at = performance.now(); await addOrder(b, w, s); await b.query("UPDATE orders SET status=IF(status='shipped','pending','shipped') WHERE store_id=? LIMIT 1", [s.store.id]); ms = Math.max(ms, performance.now() - at); return t.commit(); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k] }), { batch: 1000 });
        await same(w, ranges.slice(0, 3)); await correct(w); for (const x of [a, b, c]) await x.end(); return { writeDuringOpenRefreshMs: Math.round(ms) }; });
      await T.test('Only one refresh runs at a time', async () => { const c = await w.server.connect(); await c.query("SELECT GET_LOCK('matjari_order_totals',0)"); await assert.rejects(refreshOrderTotals(w.conn), /Another run holds/); await c.end(); });
      await T.test('Real checkouts, status changes and cancellations by 12 clients, during refreshes, rebuilds and reports: every snapshot is exact', async () => {
        const end = performance.now() + 15000, seen = { checkouts: 0, statusChanges: 0, cancellations: 0, refreshes: 0, rebuilds: 0, snapshots: 0, completeComparisons: 0, reports: 0 }, unexpected = []; let running = true, n = 0;
        await w.pool.query("UPDATE stores SET status='active'"); await w.pool.query('DELETE i FROM order_items i'); await w.pool.query('DELETE FROM orders'); await rebuildOrderTotals(w.conn);
        const shopper = async (c, k) => { const rr = random(k); while (performance.now() < end) { const lines = [...new Set(Array.from({ length: 3 }, () => w.data.products[Math.floor(rr() ** 2 * w.data.products.length)]))].map(p => [p, 1]); await fillCart(w.pool, c, lines); const made = await checkout(w.app, c, `c-${k}-${n++}`); if (made.status !== 201) { unexpected.push(made); continue; } seen.checkouts++;
          for (const o of made.body.orders) { const owner = w.data.tenants.find(t => t.id === o.tenantId).owners[0]; for (const status of rr() < .3 ? ['cancelled'] : ['confirmed', 'processing', 'shipped', 'delivered'].slice(0, Math.floor(rr() * 5))) { const x = await w.app.request(`/api/tenants/${o.tenantId}/stores/${o.storeId}/orders/${o.orderId}/status`, { user: owner, method: 'PATCH', body: { status } }); if (x.status !== 200) unexpected.push(x); else status === 'cancelled' ? seen.cancellations++ : seen.statusChanges++; } } } };
        const maintain = async () => { const c = await w.server.connect(); for (let i = 1; running; i++) { if (i % 8) { await refreshOrderTotals(c, { batch: 50 }); seen.refreshes++; } else { await rebuildOrderTotals(c); seen.rebuilds++; } await sleep(20); } await c.end(); };
        const snapshots = async () => { const c = await w.server.connect(), t = orderTotals(); while (running) { await c.query('START TRANSACTION WITH CONSISTENT SNAPSHOT'); assert.equal(await orderTotalsReady(c), true); const [a] = await c.query(`${t.sql} ORDER BY position,currency`, t.params), [b] = await c.query('SELECT status,currency,status+0 AS position,COUNT(*) AS n,SUM(total_amount) AS amount FROM orders GROUP BY status,currency ORDER BY position,currency'); await c.commit(); assert.deepEqual(a.map(x => ({ ...x, n: Number(x.n) })), b.map(x => ({ ...x, n: Number(x.n) }))); seen.snapshots++; } await c.end(); };
        // Every row of both daily tables against orders and order_items, in one snapshot each time.
        const complete = async () => { const c = await w.server.connect(); while (running) { const v = await verifyOrderTotals(c); assert.equal(v.ready, true); assert.deepEqual(v.differences, []); seen.completeComparisons++; } await c.end(); };
        const reports = async () => { while (running) { const s = pick(w.data.stores), x = await w.app.request(`/api/tenants/${s.tenantId}/stores/${s.id}/analytics/sales`, { user: w.data.tenants.find(t => t.id === s.tenantId).owners[0] }), y = await w.app.request('/api/admin/analytics/overview', { user: w.data.admins[0] }); assert.equal(x.status, 200); assert.equal(y.status, 200); const sum = k => x.body[k].reduce((m, z) => m + Number(z.orders ?? z.count), 0); assert.equal(sum('totals'), sum('daily')); assert.equal(sum('totals'), sum('ordersByStatus')); seen.reports++; } };
        const others = Promise.all([maintain(), snapshots(), complete(), reports()]); others.catch(() => {}); await Promise.all(w.data.customers.slice(0, 12).map(shopper)); running = false; await others;
        assert.deepEqual(unexpected, []); await same(w); await correct(w); await refreshOrderTotals(w.conn); assert.equal(await pending(w), 0); await same(w); await correct(w); const invariants = Object.keys(await reconcile(w.pool)).length; assert(seen.checkouts > 100 && seen.cancellations > 10 && seen.snapshots > 50); return { ...seen, businessInvariants: invariants }; });
    } finally { await w.close(); }
  },
  async release() {
    const w = await world('correct-release', { deploy: false }), folder = `${repository}/database/releases/advanced-report-optimization`, [[{ db }]] = await w.pool.query('SELECT DATABASE() AS db');
    const base = { PATH: process.env.PATH, HOME: process.env.HOME }, socket = w.server.socket;
    const run = (file, args, user = 'root') => { const r = spawnSync(file, args, { encoding: 'utf8', env: { ...base, FINAL_DB_SOCKET: socket, FINAL_DB_USER: user, FINAL_DB_NAME: db, DERIVED_DB_SOCKET: socket, DERIVED_DB_USER: user, DERIVED_DB_NAME: db } }); return { code: r.status, text: r.stdout + r.stderr }; };
    const release = (...args) => run(`${folder}/release.sh`, args), derived = (command, user) => run(process.execPath, [`${repository}/apps/api/scripts/derived-data.mjs`, command, '--approved', 'orders'], user);
    const ok = r => { assert.equal(r.code, 0, r.text); return r.text; };
    try {
      for (let i = 0; i < 60; i++) w.data.last = await addWhole(w);
      await T.test('release.sh: preflight, refusal without approval, apply, second apply refused', async () => { assert.match(ok(release('preflight')), /020: absent[^]*No blocking finding/); assert.equal(release('apply').code, 2); assert.match(ok(release('apply', '--approved')), /020: applied[^]*totals NOT in use/); assert.match(release('apply', '--approved').text, /BLOCKING: 020 is applied[^]*STOPPED, nothing was changed/); assert.equal(release('preflight').code, 1); await same(w, ranges.slice(0, 3)); });
      await T.test('derived-data.mjs rebuild, refresh, verify and invalidate through the documented commands, with exactly the documented rights', async () => {
        await w.pool.query("CREATE USER app@localhost, keeper@localhost"); const grants = readFileSync(`${folder}/020_grants.sql`, 'utf8').replaceAll("'matjari_app'", "'app'").split('\n').filter(l => l.startsWith('GRANT')); for (const g of grants) { await w.pool.query(g); await w.pool.query(g.replace("'app'", "'keeper'")); }
        for (const t of ['orders', 'order_items', 'stores']) await w.pool.query(`GRANT SELECT ON ${t} TO keeper@localhost`); for (const t of ['order_daily_totals', 'product_daily_sales', 'order_total_changes', 'order_totals_state']) await w.pool.query(`GRANT INSERT, UPDATE, DELETE ON ${t} TO keeper@localhost`);
        assert.match(derived('rebuild', 'keeper').text, /no TRIGGER right on orders and order_items/); for (const t of ['orders', 'order_items']) await w.pool.query(`GRANT TRIGGER ON ${t} TO keeper@localhost`);
        const early = derived('verify', 'keeper'); assert.equal(early.code, 1); assert.match(early.text, /"ready":false,"reason":"not built yet"/); assert.equal(derived('refresh', 'keeper').code, 1);
        assert.match(ok(derived('rebuild', 'keeper')), /"rebuilt":true/); assert.match(ok(derived('verify', 'keeper')), /"ready":true.*"differences":\[\]/); assert.match(ok(derived('refresh', 'keeper')), /"movedChanges":0/); assert.match(ok(release('status')), /totals in use/); await same(w);
        assert.match(ok(derived('invalidate', 'keeper')), /"invalidated":true/); assert.match(ok(release('status')), /totals NOT in use/); await same(w, ranges.slice(0, 3)); assert.match(derived('refresh', 'keeper').text, /switched off/); ok(derived('rebuild', 'keeper')); assert.match(ok(release('status')), /totals in use/); });
      await T.test('Rollback, and cleaning up after an apply that stopped half way', async () => { assert.match(ok(release('rollback', '--approved')), /020: absent/); await same(w, ranges.slice(0, 3));
        const blocker = await w.server.connect(); await blocker.beginTransaction(); await blocker.query('SELECT 1 FROM orders LIMIT 1'); const stopped = await new Promise(done => { const p = spawn(`${folder}/release.sh`, ['apply', '--approved'], { env: { ...base, FINAL_DB_SOCKET: socket, FINAL_DB_USER: 'root', FINAL_DB_NAME: db } }); let text = ''; p.stderr.on('data', d => text += d); p.on('exit', code => done({ code, text })); }); await blocker.end();
        assert.equal(stopped.code, 1); assert.match(stopped.text, /Lock wait timeout/); assert.match(ok(release('status')), /020: partial/); await addWhole(w); await same(w, ranges.slice(0, 3)); assert.match(ok(release('rollback', '--approved')), /020: absent/); assert.match(ok(release('apply', '--approved')), /020: applied/); });
      await T.test('An account without administrator rights is stopped by preflight', async () => { ok(release('rollback', '--approved')); await w.pool.query('CREATE USER marah@localhost'); await w.pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX ON ${db}.* TO marah@localhost`); const r = run(`${folder}/release.sh`, ['preflight'], 'marah'); assert.equal(r.code, 1); assert.match(r.text, /cannot create triggers/); assert.match(r.text, /no TRIGGER right/); });
    } finally { await w.close(); }
  },
};
for (const name of part ? [part] : Object.keys(parts)) { try { await parts[name](); } finally { execFileSync('rm', ['-rf', `${process.env.MATJARI_DB102_LAB}/correct-${name}`]); } }
saveJson(`correctness${part ? `-${part}` : ''}.json`, { authority: 'API at commit b268c58', mysql: '8.0.46', passed: T.results.filter(x => x.passed).length, failed: T.results.filter(x => !x.passed).length, comparedAnswers: compared, results: T.results });
