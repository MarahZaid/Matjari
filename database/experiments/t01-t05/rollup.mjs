// T02: the daily event totals (migration 018) always give the same report as counting every event.
// node rollup.mjs            small private server, random events, no loaded dataset needed
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { applyFile, root, saveJson, schema, startApp } from './lab.mjs';
import { freshServer, reporter, seed } from './fixtures.mjs';
import { random } from './workload.mjs';

const { refreshEventRollup, rebuildEventRollup, verifyEventRollup } = await import(join(root, 'apps/api/src/event-rollup.js'));
const { results, test } = reporter('T02 daily event totals'), server = await freshServer('rollup', 11), pool = server.pool(16), job = await server.connect(), db = await server.connect(); let app;
const r = random(18), types = ['page_view', 'product_view', 'search', 'add_to_cart', 'checkout_started', 'purchase', 'order_cancelled'];
const today = async () => (await db.query("SELECT DATE_FORMAT(NOW(),'%Y-%m-%d') d"))[0][0].d, shift = (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
const one = async sql => Object.values((await db.query(sql))[0][0])[0];
try {
  const world = await seed(pool), now = await today(), first = shift(now, -120), [A, B] = world.tenants;
  // Random days with gaps and exact midnight edges, for two tenants, events without a store, and two days in the future.
  const rows = []; for (let i = 0; i < 6000; i++) { const t = [A, B, null][Math.floor(r() * 3)], d = shift(first, Math.floor(r() * 123)); if (Date.parse(d) % 7 === 3 || d === shift(now, -40)) continue;
    rows.push([t?.id ?? null, t?.stores[0].id ?? null, types[Math.floor(r() ** 2 * 7)], `${d} ${['00:00:00.000', '23:59:59.999', '12:30:00.000', '00:00:00.001'][Math.floor(r() * 4)]}`]); }
  await db.query('INSERT INTO events (tenant_id,store_id,event_type,event_time) VALUES ?', [rows]);
  app = await startApp(pool); const admin = world.admins[0];
  const report = async (kind, query, user = admin) => app.request(`/api/admin/analytics/${kind}?${query}`, { user });
  // The expected answer never touches the totals.
  const expected = async (from, to) => {
    const where = `WHERE 1=1${from ? ` AND event_time>='${from}'` : ''}${to ? ` AND event_time<DATE_ADD('${to}',INTERVAL 1 DAY)` : ''}`;
    const [byType] = await db.query(`SELECT event_type AS eventType, COUNT(*) AS n FROM events ${where} GROUP BY event_type ORDER BY event_type`), [byDay] = await db.query(`SELECT DATE_FORMAT(event_time,'%Y-%m-%d') d, COUNT(*) n FROM events ${where} GROUP BY d`);
    return { eventsByType: byType.map(x => ({ eventType: x.eventType, count: Number(x.n) })), days: new Map(byDay.map(x => [x.d, Number(x.n)])) };
  };
  async function same(from, to) {
    const e = await expected(from, to), q = [from && `from=${from}`, to && `to=${to}`].filter(Boolean).join('&'), ev = await report('events', q); assert.equal(ev.status, 200);
    assert.deepEqual(ev.body, { totalEvents: e.eventsByType.reduce((n, x) => n + x.count, 0), eventsByType: e.eventsByType }, `events ${q}`);
    if (from && to && (Date.parse(to) - Date.parse(from)) / 86400000 < 90) { const tr = await report('trends', q); assert.equal(tr.status, 200); for (const d of tr.body.dailyEvents) assert.equal(d.count, e.days.get(d.date) ?? 0, `trends ${q} ${d.date}`); assert.equal(tr.body.totalEvents, ev.body.totalEvents); }
  }
  const yesterday = shift(now, -1);
  async function everywhere(random_ = 60) {
    for (const [f, t] of [[], [first], [null, now], [null, yesterday], [yesterday, yesterday], [yesterday, now], [now, now], [shift(now, -2), shift(now, -2)], [now, shift(now, 2)], [shift(now, 1), shift(now, 2)], [shift(now, -89), now], [shift(first, -30), shift(first, -10)], [shift(now, -40), shift(now, -40)]]) await same(f, t);
    for (let i = 0; i < random_; i++) { const a = Math.floor(r() * 125) - 1, b = a + Math.floor(r() * 90); await same(shift(first, a), shift(first, b)); }
    return 13 + random_;
  }

  await test('Tables of migration 018 missing: the reports still answer, from events', async () => ({ ranges: await everywhere(10) }));
  await applyFile(server, 'database/migrations/018_proposed_event_daily_counts.sql');
  await test('Tables created but still empty: the reports still answer, from events', async () => ({ ranges: await everywhere(10) }));
  await test('Backfill, then the same answers for every date range', async () => {
    const run = await refreshEventRollup(job), check = await verifyEventRollup(job); assert.deepEqual(check.differences, []); assert(run.addedDays > 100); assert(run.sealedThrough < now);
    return { ...run, comparedRows: check.comparedRows, ranges: await everywhere() };
  });
  await test('Refreshing again changes nothing', async () => { const run = await refreshEventRollup(job); assert.equal(run.addedDays, 0); assert.deepEqual(run.recountedDays, []); return run; });
  await test('Events of today appear at once, without a refresh', async () => { const before = (await report('events', `from=${now}&to=${now}`)).body.totalEvents; await db.query("INSERT INTO events (event_type) VALUES ('search')"); assert.equal((await report('events', `from=${now}&to=${now}`)).body.totalEvents, before + 1); await same(first, now); });
  await test('Late events in finished days, also a day without any: found by the next refresh and recounted', async () => {
    const days = [shift(now, -40), shift(now, -70), shift(first, -200)]; for (const d of days) await db.query('INSERT INTO events (event_type,event_time) VALUES (?,?)', ['purchase', `${d} 09:00:00`]);
    assert((await verifyEventRollup(job)).differences.length > 0, 'verify must notice them first'); const run = await refreshEventRollup(job); assert.deepEqual(run.recountedDays, [...days].sort()); assert.deepEqual((await verifyEventRollup(job)).differences, []); await everywhere(15); return run;
  });
  await test('An old event whose transaction is still open during one refresh is counted by the next', async () => {
    await refreshEventRollup(job); await refreshEventRollup(job); // every new event is checked in two refreshes
    const slow = await server.connect(); await slow.beginTransaction(); await slow.query('INSERT INTO events (event_type,event_time) VALUES (?,?)', ['purchase', `${shift(now, -50)} 10:00:00`]); await db.query("INSERT INTO events (event_type) VALUES ('search')");
    const during = await refreshEventRollup(job); await slow.commit(); await slow.end(); const next = await refreshEventRollup(job); assert.deepEqual(during.recountedDays, []); assert.deepEqual(next.recountedDays, [shift(now, -50)]); assert.deepEqual((await verifyEventRollup(job)).differences, []); return { during: during.recountedDays, next: next.recountedDays };
  });
  await test('Only one refresh runs at a time', async () => { await db.query("SELECT GET_LOCK('matjari_event_rollup',0)"); await assert.rejects(refreshEventRollup(job), /Another run/); await db.query("SELECT RELEASE_LOCK('matjari_event_rollup')"); });
  await test('Backfill interrupted halfway: answers stay right, and the next refresh finishes it', async () => {
    const [[id]] = await job.query('SELECT CONNECTION_ID() id'); let calls = 0; const cut = new Proxy(job, { get: (c, k) => k === 'execute' ? async (s, p) => { if (++calls === 200) throw new Error('stopped'); return c.execute(s, p); } : typeof c[k] === 'function' ? c[k].bind(c) : c[k] });
    await assert.rejects(rebuildEventRollup(cut), /stopped/); const half = await one("SELECT DATE_FORMAT(sealed_through,'%Y-%m-%d') d FROM event_rollup_state"); await everywhere(20); const run = await refreshEventRollup(job); assert.deepEqual((await verifyEventRollup(job)).differences, []); await everywhere(10); return { stoppedAfter: half, connection: Number(id.id) > 0, ...run };
  });
  await test('Reports during repeated rebuilds and new events never show a wrong finished period', async () => {
    const f = shift(now, -80), t = shift(now, -3), e = await expected(f, t), total = e.eventsByType.reduce((n, x) => n + x.count, 0); let stop = false, reads = 0;
    const readers = Array.from({ length: 6 }, async () => { while (!stop) { const a = await report('events', `from=${f}&to=${t}`), b = await report('trends', `from=${f}&to=${t}`); assert.equal(a.status, 200); assert.equal(a.body.totalEvents, total); assert.deepEqual(a.body.eventsByType, e.eventsByType); assert.equal(b.body.totalEvents, total); reads += 2; } });
    let rebuilds = 0; try { for (; rebuilds < 6; rebuilds++) { await rebuildEventRollup(job); await db.query("INSERT INTO events (event_type) VALUES ('search')"); } } finally { stop = true; } await Promise.all(readers); assert(reads > 50); return { rebuilds, reads };
  });
  await test('Only platform administrators can read the totals, and nothing in them names a tenant', async () => {
    for (const user of [A.owners[0], B.owners[0], world.customers[0].userId]) for (const kind of ['events', 'trends', 'overview']) assert.equal((await report(kind, `from=${first}&to=${now}`, user)).status, 403); assert.equal((await app.request('/api/admin/analytics/events')).status, 401);
    const [cols] = await db.query("SELECT column_name AS c FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name IN ('event_daily_counts','event_rollup_state') ORDER BY 1"); const names = cols.map(c => c.c); assert(!names.some(c => /tenant|store|customer|user/.test(c))); return { refused: 10, columns: names };
  });
  await test('Without the right to read the totals the API falls back to events', async () => {
    await db.query("CREATE USER lab_app@localhost"); for (const t of ['users', 'events']) await db.query(`GRANT SELECT ON ${schema}.${t} TO lab_app@localhost`);
    const limited = server.pool(2, { user: 'lab_app' }), other = await startApp(limited); try { const q = `from=${first}&to=${now}`, a = await other.request(`/api/admin/analytics/events?${q}`, { user: admin }); assert.equal(a.status, 200); assert.deepEqual(a.body, (await report('events', q)).body); } finally { await other.close(); await limited.end(); }
  });
  await test('events partitioned by month, with key (id, event_time) and no foreign keys, as planned for T06', async () => {
    await db.query('ALTER TABLE events DROP FOREIGN KEY fk_events_store, DROP FOREIGN KEY fk_events_customer'); await db.query('ALTER TABLE events DROP PRIMARY KEY, ADD PRIMARY KEY (id,event_time)');
    const months = []; for (let m = -11; m <= 1; m++) { const d = new Date(`${now.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + m); months.push(d.toISOString().slice(0, 10)); }
    await db.query(`ALTER TABLE events PARTITION BY RANGE COLUMNS(event_time) (${months.map((m, i) => `PARTITION p${i} VALUES LESS THAN ('${m}')`).join(',')}, PARTITION pmax VALUES LESS THAN (MAXVALUE))`);
    await rebuildEventRollup(job); assert.deepEqual((await verifyEventRollup(job)).differences, []); await everywhere(15); await db.query('INSERT INTO events (event_type,event_time) VALUES (?,?)', ['purchase', `${shift(now, -60)} 09:00:00`]); const run = await refreshEventRollup(job); assert.deepEqual(run.recountedDays, [shift(now, -60)]); await everywhere(5);
    return { partitions: months.length + 1, ...run };
  });
  saveJson('t02-rollup.json', { mysql: server.version, passed: results.filter(x => x.passed).length, failed: results.filter(x => !x.passed).length, results });
} finally { await app?.close(); await job.end(); await db.end(); await pool.end(); await server.stop(); rmSync(server.base, { recursive: true, force: true }); }
process.exitCode = results.every(x => x.passed) ? 0 : 1;
