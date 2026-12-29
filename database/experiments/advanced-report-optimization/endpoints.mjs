// Before and after for the complete reports: HTTP response times of the real API, and each SQL statement inside them.
//   node database/experiments/advanced-report-optimization/endpoints.mjs
// A and B run the API of commit b268c58, C the working tree. Order of the runs: A B C C B A, one server at a time with the
// recorded settings of the shared server. Every answer is compared by SHA-256.
import { range } from './env.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evidenceDir, rowsRead, saveJson, saveText, sourceAt, startApp, stats, steady } from '../t01-t05/lab.mjs';
import { ensureB, ensureC, start } from './arms.mjs';

await ensureB(); await ensureC();
const { largestStore: big, smallestStore: small } = JSON.parse(readFileSync(join(evidenceDir, 'dataset.json'))), q = `from=${range.from}&to=${range.to}`, admin = '60001';
const sales = s => [`/api/tenants/${s.tenant}/stores/${s.store}/analytics/sales?${q}`, s.tenant];
const reports = { 'Admin overview, 90 days': [`/api/admin/analytics/overview?${q}`, admin], 'Merchant sales, largest store, 90 days': sales(big), 'Merchant sales, smallest store, 90 days': sales(small) };
const arms = { A: { instance: 'golden', source: sourceAt('b268c58') }, B: { instance: 'arm-b', source: sourceAt('b268c58') }, C: { instance: 'arm-c', source: sourceAt() } };
const result = {}, hashes = {}, plans = [];
for (const [leg, arm] of ['A', 'B', 'C', 'C', 'B', 'A'].entries()) {
  const server = await start(arms[arm].instance), pool = server.pool(10); let seen = null;
  const timed = c => async (sql, params) => { const t = performance.now(), r = await c.execute(sql, params); seen?.push({ sql, params, ms: performance.now() - t }); return r; };
  const db = { execute: timed(pool), query: (...a) => pool.query(...a), getConnection: async () => { const c = await pool.getConnection(); return { execute: timed(c), query: (...a) => c.query(...a), beginTransaction: () => c.beginTransaction(), commit: () => c.commit(), rollback: () => c.rollback(), release: () => c.release() }; } };
  const app = await startApp(db, { source: arms[arm].source });
  try {
    for (const [name, [path, user]] of Object.entries(reports)) {
      const call = async () => { const t = performance.now(), res = await app.request(path, { user }); assert.equal(res.status, 200); return { ms: performance.now() - t, body: res.body }; };
      const { body } = await call(); await call(); const hash = createHash('sha256').update(JSON.stringify(body)).digest('hex'); assert.equal(hash, hashes[name] ??= hash, `${name}: arm ${arm} answers differently`);
      const m = await steady(async () => {
        seen = []; const one = [], until = performance.now() + 2500; while (one.length < 5 || (one.length < 40 && performance.now() < until)) one.push((await call()).ms); const statements = seen; seen = null;
        const eight = [], end = performance.now() + 3000; await Promise.all(Array.from({ length: 8 }, async () => { do eight.push((await call()).ms); while (performance.now() < end); })); return { one, eight, statements }; }, 4);
      const r = (result[name] ??= {})[arm] ??= { one: [], eight: [], statements: new Map(), cpu: [] }; r.one.push(...m.one); r.eight.push(...m.eight); r.cpu.push(m.cpu);
      for (const s of m.statements) { const key = s.sql.replace(/\s+/g, ' ').trim(); if (!r.statements.has(key)) r.statements.set(key, { ...s, ms: [] }); r.statements.get(key).ms.push(s.ms); }
      if (leg < 3) { const c = await server.connect(); for (const s of r.statements.values()) { s.rowsRead = await rowsRead(c, s.sql, s.params); if (/order|FROM customers/.test(s.sql)) { const [tree] = await c.query(`EXPLAIN ANALYZE ${s.sql}`, s.params); plans.push(`Arm ${arm} | ${name}\n${s.sql.trim()}\nparameters ${JSON.stringify(s.params)}\n\n${Object.values(tree[0])[0]}`); } } await c.end(); }
      console.log(`${arm} | ${name}: 1 client ${stats(m.one).median} ms, 8 clients ${stats(m.eight).median} ms`);
    }
  } finally { await app.close(); await pool.end(); await server.stop(); }
}
const reportsOut = Object.fromEntries(Object.entries(result).map(([name, byArm]) => [name, { answerSha256: hashes[name], ...Object.fromEntries(Object.entries(byArm).map(([arm, r]) => [arm, { oneClientMs: stats(r.one), eightClientsMs: stats(r.eight), rowsRead: [...r.statements.values()].reduce((n, s) => n + s.rowsRead, 0), cpu: r.cpu, statements: [...r.statements.values()].map(s => ({ sql: s.sql.replace(/\s+/g, ' ').trim(), rowsRead: s.rowsRead, ms: stats(s.ms) })) }])) }]));
saveJson('endpoints.json', { mysql: '8.0.46', range, order: 'A B C C B A', arms: { A: 'migrations 001-011, API b268c58', B: '017, reduced 016, 018, API b268c58', C: 'B plus the proposal, new API code' }, note: 'HTTP response times over loopback; no network round trips as on the shared server.', reports: reportsOut });
saveText('endpoints-plans.txt', plans.join(`\n\n${'='.repeat(100)}\n`));
