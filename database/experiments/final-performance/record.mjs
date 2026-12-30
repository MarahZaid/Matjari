// Records the SQL statements of every request apart, also when requests overlap or one request sends several at once.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import { busy } from './stats.mjs';

const current = new AsyncLocalStorage();
export function recorded(pool) {
  const note = (sql, run) => async (...args) => {
    const trace = current.getStore(), from = performance.now(), s = { sql: typeof sql === 'string' ? sql : sql?.sql }; trace?.statements.push(s);
    try { const result = await run(...args); s.rows = Array.isArray(result?.[0]) ? result[0].length : undefined; return result; } catch (e) { s.error = e.code ?? e.message; throw e; } finally { s.span = [from, performance.now()]; }
  };
  const control = run => async (...args) => { const trace = current.getStore(); if (trace) trace.transaction++; return run(...args); };
  const query = c => ({ execute: (s, ...rest) => note(s, () => c.execute(s, ...rest))(), query: (s, ...rest) => /^(SET|START|COMMIT|ROLLBACK)\b/i.test(s?.sql ?? s) ? control(() => c.query(s, ...rest))() : note(s, () => c.query(s, ...rest))() });
  return { ...query(pool), end: () => pool.end(), async getConnection() {
    const from = performance.now(), c = await pool.getConnection(); const trace = current.getStore(); if (trace) trace.waitedMs += performance.now() - from;
    return { ...query(c), beginTransaction: control(() => c.beginTransaction()), commit: control(() => c.commit()), rollback: control(() => c.rollback()), release: () => c.release(), destroy: () => c.destroy() };
  } };
}
// Serves an Express application so that take(id) returns what the request with that x-measure-id did.
export async function serve(app, { port = 0, host = '127.0.0.1' } = {}) {
  const traces = new Map(), server = createServer((req, res) => {
    const trace = { statements: [], transaction: 0, waitedMs: 0 }; if (req.headers['x-measure-id']) traces.set(req.headers['x-measure-id'], trace);
    current.run(trace, () => app(req, res));
  });
  await new Promise((done, no) => { server.once('error', no); server.listen(port, host, done); });
  return { url: `http://${host}:${server.address().port}`, close: () => new Promise(done => { server.closeAllConnections(); server.close(done); }),
    take(id) { const t = traces.get(id); traces.delete(id); if (!t) throw new Error('This request was not recorded'); return { ...t, sqlMs: busy(t.statements.map(s => s.span)), sqlSumMs: t.statements.reduce((n, s) => n + s.span[1] - s.span[0], 0), roundTrips: t.statements.length + t.transaction }; } };
}
