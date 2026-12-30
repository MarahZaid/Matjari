import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { registerAnalytics } from '../../apps/api/src/analytics.js';
import { encodeRow, pilotChunks } from '../experiments/feature4-bulk.mjs';
import {
  expectedResults, queryPilot, statementDelta, statistics, verifyDataset, workloads
} from '../experiments/feature4-queries.mjs';

// No HTTP listener, driver or server. Invoke GET handlers with a capture-only adapter.
async function capture(path, query = {}) {
  const calls = [];
  const db = {
    async execute(sql, params) {
      // Without migrations 018 and 020 the handlers read events and orders, as in this experiment.
      if (/FROM (event_rollup|order_totals)_state/.test(sql)) throw Object.assign(new Error('missing'), { code: 'ER_NO_SUCH_TABLE' });
      if (/FROM information_schema\.tables/.test(sql)) return [[]];
      calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      return sql.includes('AS totalCustomers') ? [[{ totalCustomers: 0 }]] : [[]];
    }
  };
  const ignore = () => {};
  const routes = new Map();
  const app = {
    get: (url, ...handlers) => routes.set(url, handlers.at(-1)),
    post: ignore, patch: ignore, delete: ignore
  };
  registerAnalytics(app, db, ignore, ignore);
  await routes.get(path)({ query, user: { id: '42', platformRole: 'customer' } }, { json: ignore });
  return calls;
}

test('twelve variants match live analytics handlers and recorded T01 customer SQL and bindings', async () => {
  const expected = {};
  const to = '2026-06-30';
  for (const [days, from] of [[7, '2026-06-24'], [30, '2026-06-01'], [90, '2026-04-02']]) {
    assert.equal(1 + (Date.parse(to) - Date.parse(from)) / 86400000, days);
    const [event] = await capture('/api/admin/analytics/events', { from, to });
    expected['Q1-' + days] = event;
  }
  [expected['Q1-all']] = await capture('/api/admin/analytics/events');
  [expected.Q3] = await capture('/api/admin/analytics/overview', { from: '2026-01-01', to: '2026-01-15' });
  // Q4 and Q5 measured the two overview statements of that time. One statement later replaced both, so that orders are read
  // once; database/experiments/advanced-report-optimization/correctness.mjs compares the answers.
  const overview = await capture('/api/admin/analytics/overview', { from: '2026-06-01', to });
  assert.equal(overview.length, 2);
  assert.equal(overview[1].sql, "WITH cells AS (SELECT status, currency, status + 0 AS position, COUNT(*) AS n, SUM(total_amount) AS amount FROM orders WHERE placed_at >= ? AND placed_at < DATE_ADD(?, INTERVAL 1 DAY) GROUP BY status, currency) SELECT 'status' AS part, position, status AS name, SUM(n) AS n, NULL AS amount FROM cells GROUP BY position, status UNION ALL SELECT 'currency', 99, currency, NULL, CAST(SUM(amount) AS CHAR) FROM cells WHERE status <> 'cancelled' GROUP BY currency ORDER BY position, name");
  assert.deepEqual(overview[1].params, ['2026-06-01', to]);
  // Q2 measured the trends statement of that time. T02 later replaced DATE_FORMAT per event by DATE per event; the
  // new statement returns the same rows (database/experiments/t01-t05/indexes.mjs compares both on 2.5 million events).
  const [trend] = await capture('/api/admin/analytics/trends', { from: '2026-04-02', to });
  assert.equal(trend.sql, 'SELECT CAST(day AS CHAR) AS eventDate, count FROM ( SELECT DATE(event_time) AS day, COUNT(*) AS count FROM events WHERE event_time >= ? AND event_time < DATE_ADD(?, INTERVAL 1 DAY) GROUP BY day) daily ORDER BY day ASC');
  assert.deepEqual(trend.params, ['2026-04-02', to]);
  // Q6 and Q7 measured the pre-integration customer routes at 3c5521f.
  // The canonical profile and address handlers have different joins and ordering.
  const { baseline } = JSON.parse(await readFile(new URL(
    '../../docs/db102/feature4/evidence/query-pilot-13cd4073-029d-45e7-827b-558bf84c926a.json',
    import.meta.url), 'utf8'));
  for (const id of ['Q6', 'Q7']) {
    const recorded = baseline.variants.filter(row => row.id === id);
    assert.equal(recorded.length, 1);
    const [{ sql, params }] = recorded;
    assert.deepEqual(params, ['42']);
    expected[id] = { sql, params };
  }
  for (const id of ['Q2-7', 'Q2-30', 'Q2-90', 'Q4', 'Q5']) {
    const [{ sql, params }] = baseline.variants.filter(row => row.id === id);
    expected[id] = { sql, params };
  }
  assert.equal(workloads.length, 12);
  assert.deepEqual(Object.fromEntries(workloads.map(({ id, ...query }) => [id, query])), expected);
  for (const { sql, params } of workloads) {
    assert.match(sql, /^SELECT /);
    assert.doesNotMatch(sql, /;|--|\/\*/);
    assert.equal(sql.split('?').length - 1, params.length);
  }
});

const reference = JSON.parse(await readFile(new URL(
  '../../docs/db102/feature4/evidence/bulk-pilot-fe358945-c8cc-42af-b137-3af4b2fd4f65.json',
  import.meta.url), 'utf8'));
const pilot = queryPilot();
const oracle = expectedResults();
const hashes = {};
for (const { table, rows } of pilotChunks()) {
  pilot.observe(table, rows);
  oracle.observe(table, rows);
  const hash = hashes[table] ??= createHash('sha256');
  for (const row of rows) hash.update(encodeRow(reference.dataset.files[table].fields.map(key => row[key])));
}
const expected = oracle.results();

test('streaming dataset matches all seven T03 checksums and rejects baseline drift', async () => {
  for (const [table, hash] of Object.entries(hashes)) {
    assert.equal(hash.digest('hex'), reference.dataset.files[table].sha256);
  }
  await verifyDataset(reference);
  const altered = structuredClone(reference);
  altered.dataset.files.events.sha256 = 'changed';
  await assert.rejects(verifyDataset(altered), /fingerprint/);
  await assert.rejects(verifyDataset({ ...reference, migrationSHA256: 'changed' }));
});

test('independent expectations cover date windows, SQL grouping, exact amounts and customer ownership', () => {
  const total = id => expected[id].reduce((n, row) => n + row.count, 0);
  assert.equal(total('Q1-all'), 10000);
  assert.deepEqual(Object.fromEntries(expected['Q1-all'].map(r => [r.eventType, r.count])), reference.aggregates.eventTypes);
  for (const days of [7, 30, 90]) {
    assert.equal(total('Q1-' + days), total('Q2-' + days));
    const dates = expected['Q2-' + days].map(r => r.eventDate);
    assert.equal(dates.length, days);
    assert.deepEqual(dates, dates.slice().sort());
    assert.equal(dates.at(-1), '2026-06-30');
  }
  assert.deepEqual(expected.Q3, [{ totalCustomers: 505 }]);
  assert.deepEqual(expected.Q4.map(row => row.status), ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled']);
  assert.deepEqual(expected.Q5.map(row => row.currency), ['ILS', 'USD']);
  for (const row of expected.Q5) assert.match(row.totalSales, /^\d+\.\d{2}$/);
  assert.equal(expected.Q6[0].userId, '42');
  assert.deepEqual(expected.Q7.map(row => [row.id, row.isDefault]), [['42', 1], ['1042', 0]]);
});

test('range boundaries use stored calendar dates, sparse days and non-cancelled integer cents', () => {
  const fixture = expectedResults();
  fixture.observe('users', [{ id: 42 }]);
  fixture.observe('customers', [{ id: 1, user_id: 42, created_at: '2026-01-15 23:59:59.999' }]);
  fixture.observe('customer_addresses', [1, 2].map(id => ({ id, customer_id: 1, is_default: 0 })));
  fixture.observe('events', ['2026-06-23 23:59:59.999', '2026-06-24 00:00:00.000',
    '2026-06-30 23:59:59.999', '2026-07-01 00:00:00.000'].map(event_time => ({ event_time, event_type: 'visit' })));
  fixture.observe('orders', ['pending', 'cancelled'].map(status => ({
    status, placed_at: '2026-06-30 23:59:59.999', currency: 'USD', subtotal: '0.01', shipping_amount: '0.02'
  })));
  const result = fixture.results();
  assert.deepEqual(result['Q1-7'], [{ eventType: 'visit', count: 2 }]);
  assert.deepEqual(result['Q2-7'].map(r => r.eventDate), ['2026-06-24', '2026-06-30']);
  assert.deepEqual(result.Q5, [{ currency: 'USD', totalSales: '0.03' }]);
  assert.deepEqual(result.Q7.map(r => r.id), ['2', '1']);
});

test('statistics use ten samples and preserve raw sample order', () => {
  const values = [10, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  assert.deepEqual(statistics(values), { min: 1, max: 10, median: 5.5, mean: 5.5 });
  assert.equal(values[0], 10);
  assert.throws(() => statistics(values.slice(1)));
  assert.throws(() => statistics([...values.slice(1), NaN]));
});

function snapshot(count, timer) {
  return { available: true, rows: [{
    STATEMENT_ID: '8', COUNT_EXECUTE: count, SUM_TIMER_EXECUTE: timer, SUM_ROWS_EXAMINED: count * 100,
    SUM_ROWS_SENT: count, SUM_CREATED_TMP_TABLES: 0, SUM_CREATED_TMP_DISK_TABLES: 0,
    SUM_SORT_ROWS: 0, SUM_SELECT_SCAN: 0, SUM_NO_INDEX_USED: 0, SUM_NO_GOOD_INDEX_USED: 0
  }] };
}

test('statement counters must be attributable to exactly ten executions', () => {
  const before = snapshot(2, '9007199254740992');
  const result = statementDelta(before, snapshot(12, '9007199254741003'));
  assert.equal(result.counters.SUM_TIMER_EXECUTE, '11');
  assert.equal(result.counters.SUM_ROWS_EXAMINED, '1000');
  assert.equal(statementDelta(before, snapshot(11, '9007199254741003')).available, false);
  assert.equal(statementDelta(before, snapshot(12, '0')).available, false);
});

function mockSession() {
  const trace = [];
  const conn = {
    async execute(sql, params) {
      const variant = workloads.find(item => item.sql === sql && item.params === params);
      trace.push(variant.id);
      return [expected[variant.id].map(row => row.count == null ? row : { ...row, count: String(row.count) })];
    },
    async query(sql) {
      if (sql === 'START TRANSACTION READ ONLY') { trace.push('begin'); return; }
      if (sql.includes('performance_schema.')) {
        throw Object.assign(new Error('Unavailable'), { code: 'ER_TABLEACCESS_DENIED_ERROR' });
      }
      if (sql.startsWith('EXPLAIN ANALYZE SELECT')) {
        trace.push('tree');
        return [[{ EXPLAIN: '-> test plan' }]];
      }
      assert.match(sql, /^EXPLAIN FORMAT=JSON SELECT/);
      trace.push('json');
      return [[{ EXPLAIN: '{"query_block":{"test":true}}' }]];
    },
    async rollback() { trace.push('rollback'); }
  };
  return { trace, conn };
}

test('each warm-up and ten ordinary executions precede both separate plans, with explicit unavailable metrics', async () => {
  const { conn, trace } = mockSession();
  const report = await pilot.measure(conn, () => {});
  assert.deepEqual(trace, ['begin', ...workloads.flatMap(({ id }) => [...Array(11).fill(id), 'tree', 'json']), 'rollback']);
  assert.equal(report.variants.length, 12);
  for (const variant of report.variants) {
    assert.equal(variant.latencyMs.length, 10);
    assert.equal(variant.explain.analyze, '-> test plan');
    assert.equal(JSON.parse(variant.explain.formatJson).query_block.test, true);
    assert.equal(variant.performanceSchema.statement.available, false);
    assert.equal(variant.performanceSchema.indexUsage.reason, 'ER_TABLEACCESS_DENIED_ERROR');
    assert.match(variant.resultSHA256, /^[0-9a-f]{64}$/);
  }
});

test('incorrect results abort before plans and roll back the read-only transaction', async () => {
  const { conn, trace } = mockSession();
  conn.execute = async () => [[]];
  await assert.rejects(pilot.measure(conn, () => {}), /Result mismatch/);
  assert.deepEqual(trace, ['begin', 'rollback']);
});

test('available instrumentation records deltas before EXPLAIN and preserves nested optimizer estimates', async () => {
  const { conn, trace } = mockSession();
  const original = conn.query;
  const table = { table_name: 'events', access_type: 'range', key: 'ix_events_time', rows_examined_per_scan: 117 };
  const raw = JSON.stringify({ query_block: { grouping_operation: { table } } });
  conn.query = async (sql, params) => {
    const executions = trace.filter(step => step.startsWith('Q')).length;
    if (sql.includes('setup_consumers')) return [[]];
    if (sql.includes('setup_instruments')) {
      return [[{ NAME: 'wait/io/table/sql/handler', ENABLED: 'YES', TIMED: 'YES' }]];
    }
    if (sql.includes('prepared_statements_instances')) {
      assert.ok(workloads.some(item => item.sql === params[0]));
      return [snapshot(executions, executions * 500).rows];
    }
    if (sql.includes('table_io_waits_summary_by_index_usage')) {
      return [[{ OBJECT_NAME: 'events', INDEX_NAME: 'ix_events_time', COUNT_READ: executions * 100,
        SUM_TIMER_READ: executions * 200 }]];
    }
    if (sql.startsWith('EXPLAIN FORMAT=JSON')) return [[{ EXPLAIN: raw }]];
    return original(sql, params);
  };
  const { variants } = await pilot.measure(conn, () => {});
  const { performanceSchema, explain } = variants[0];
  assert.equal(performanceSchema.statement.counters.COUNT_EXECUTE, '10');
  assert.deepEqual(performanceSchema.indexUsage.reads,
    [{ table: 'events', index: 'ix_events_time', count: '1000', timerPs: '2000' }]);
  assert.equal(explain.formatJson, raw);
  assert.equal(explain.estimatedAccess[0].rows_examined_per_scan, 117);
});
