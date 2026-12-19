// T01 runs only through the disposable environment. No connection creation or user SQL.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const reference = 'bulk-pilot-fe358945-c8cc-42af-b137-3af4b2fd4f65.json';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const samples = 10;
const customerUser = '42';
const periods = [
  [7, '2026-06-24'], [30, '2026-06-01'], [90, '2026-04-02']
];
const end = '2026-06-30';
const range = column => `${column} >= ? AND ${column} < DATE_ADD(?, INTERVAL 1 DAY)`;
const eventSql = where => `SELECT event_type AS eventType, COUNT(*) AS count FROM events${where}
  GROUP BY event_type ORDER BY event_type`;

// The offline parity test captures the application handlers' SQL and bindings.
function variant(id, sql, params) {
  return Object.freeze({ id, sql: sql.replace(/\s+/g, ' ').trim(), params: Object.freeze(params) });
}
export const workloads = Object.freeze([
  ...periods.map(([days, start]) => variant('Q1-' + days, eventSql(' WHERE ' + range('event_time')), [start, end])),
  variant('Q1-all', eventSql(''), []),
  ...periods.map(([days, start]) => variant('Q2-' + days,
    `SELECT DATE_FORMAT(event_time, '%Y-%m-%d') AS eventDate, COUNT(*) AS count
     FROM events WHERE ${range('event_time')} GROUP BY eventDate ORDER BY eventDate ASC`, [start, end])),
  variant('Q3', `SELECT COUNT(*) AS totalCustomers FROM customers WHERE ${range('created_at')}`,
    ['2026-01-01', '2026-01-15']),
  variant('Q4', `SELECT status, COUNT(*) AS count FROM orders WHERE ${range('placed_at')}
    GROUP BY status ORDER BY status`, ['2026-06-01', end]),
  variant('Q5', `SELECT currency, CAST(SUM(total_amount) AS CHAR) AS totalSales FROM orders
    WHERE status <> ? AND ${range('placed_at')} GROUP BY currency ORDER BY currency`,
    ['cancelled', '2026-06-01', end]),
  variant('Q6', `SELECT c.id AS customerId, u.id AS userId, u.full_name AS fullName, u.email, c.phone
    FROM users u LEFT JOIN customers c ON c.user_id = u.id WHERE u.id = ?`, [customerUser]),
  variant('Q7', `SELECT a.id, a.label, a.recipient_name AS recipientName, a.line1, a.line2, a.city,
    a.country, a.postal_code AS postalCode, a.is_default AS isDefault FROM customer_addresses a
    JOIN customers c ON c.id = a.customer_id WHERE c.user_id = ?
    ORDER BY a.is_default DESC, a.id DESC`, [customerUser])
]);

// Accumulate independent expectations during the single T03 input generation pass.
export function expectedResults() {
  const groups = new Map(workloads.map(({ id }) => [id, new Map()]));
  const increment = (id, key) => {
    const group = groups.get(id);
    group.set(key, (group.get(key) ?? 0) + 1);
  };
  let registrations = 0, user, customer;
  const addresses = [];
  function observe(table, rows) {
    for (const row of rows) {
      if (table === 'users' && String(row.id) === customerUser) user = row;
      if (table === 'customers') {
        if (String(row.user_id) === customerUser) customer = row;
        const date = row.created_at.slice(0, 10);
        if (date >= '2026-01-01' && date <= '2026-01-15') registrations++;
      }
      if (table === 'customer_addresses' && row.customer_id === customer?.id) {
        addresses.push({ id: String(row.id), label: row.label, recipientName: row.recipient_name,
          line1: row.line1, line2: row.line2 ?? null, city: row.city, country: row.country,
          postalCode: row.postal_code ?? null, isDefault: row.is_default });
      }
      if (table === 'events') {
        increment('Q1-all', row.event_type);
        const date = row.event_time.slice(0, 10);
        for (const [days, start] of periods) {
          if (date < start || date > end) continue;
          increment('Q1-' + days, row.event_type);
          increment('Q2-' + days, date);
        }
      }
      if (table === 'orders' && row.placed_at.startsWith('2026-06-')) {
        increment('Q4', row.status);
        if (row.status === 'cancelled') continue;
        const totals = groups.get('Q5');
        const cents = BigInt(row.subtotal.replace('.', '')) + BigInt(row.shipping_amount.replace('.', ''));
        totals.set(row.currency, (totals.get(row.currency) ?? 0n) + cents);
      }
    }
  }
  function results() {
    assert(user && customer && addresses.length === 2, 'Missing pilot customer or addresses');
    const expected = {};
    for (const [id, group] of groups) {
      if (!id.startsWith('Q1-') && !id.startsWith('Q2-')) continue;
      const field = id.startsWith('Q1-') ? 'eventType' : 'eventDate';
      expected[id] = [...group.keys()].sort().map(key => ({ [field]: key, count: group.get(key) }));
    }
    expected.Q3 = [{ totalCustomers: registrations }];
    // ORDER BY status uses the migration's ENUM declaration order.
    const statuses = ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled'];
    expected.Q4 = statuses.filter(status => groups.get('Q4').has(status))
      .map(status => ({ status, count: groups.get('Q4').get(status) }));
    expected.Q5 = [...groups.get('Q5').keys()].sort().map(currency => {
      const cents = groups.get('Q5').get(currency);
      return { currency, totalSales: String(cents / 100n) + '.' + String(cents % 100n).padStart(2, '0') };
    });
    expected.Q6 = [{ customerId: String(customer.id), userId: String(user.id),
      fullName: user.full_name, email: user.email, phone: customer.phone ?? null }];
    expected.Q7 = addresses.slice().sort((a, b) => b.isDefault - a.isDefault || Number(b.id) - Number(a.id));
    return expected;
  }
  return { observe, results };
}

export function statistics(values) {
  assert.equal(values.length, samples);
  assert(values.every(value => Number.isFinite(value) && value >= 0));
  const sorted = values.slice().sort((a, b) => a - b);
  return { min: sorted[0], max: sorted.at(-1), median: (sorted[4] + sorted[5]) / 2,
    mean: sorted.reduce((sum, value) => sum + value, 0) / samples };
}

function verifyRows(rows, expected, id) {
  // mysql2 returns BIGINT counts as strings with the API's bigNumberStrings option.
  const normalized = rows.map(row => {
    const copy = { ...row };
    for (const field of ['count', 'totalCustomers']) {
      if (Object.hasOwn(copy, field)) {
        assert(/^\d+$/.test(String(copy[field])), 'Invalid count');
        copy[field] = Number(copy[field]);
      }
    }
    return copy;
  });
  assert.deepEqual(normalized, expected, 'Result mismatch: ' + id);
}

export async function verifyDataset(report) {
  const url = new URL('../../docs/db102/feature4/evidence/' + reference, import.meta.url);
  const baseline = JSON.parse(await readFile(url, 'utf8'));
  assert.equal(report.migrationSHA256, baseline.migrationSHA256);
  assert.deepEqual(report.config, baseline.config);
  assert.deepEqual(report.dataset.files, baseline.dataset.files, 'T03 input fingerprint changed');
  assert.equal(report.dataset.total, 19060);
  assert.equal(report.dataset.bytes, baseline.dataset.bytes);
}

const statementCounters = ['COUNT_EXECUTE', 'SUM_TIMER_EXECUTE', 'SUM_ROWS_EXAMINED', 'SUM_ROWS_SENT',
  'SUM_CREATED_TMP_TABLES', 'SUM_CREATED_TMP_DISK_TABLES', 'SUM_SORT_ROWS', 'SUM_SELECT_SCAN',
  'SUM_NO_INDEX_USED', 'SUM_NO_GOOD_INDEX_USED'];
const unavailable = reason => ({ available: false, reason });

async function optionalRead(conn, sql, params = []) {
  try {
    const [rows] = await conn.query(sql, params);
    return rows.length ? { available: true, rows } : unavailable('No matching instrumentation rows');
  } catch (error) {
    // Do not turn lost connections or other unexpected database errors into missing metrics.
    if (!['ER_TABLEACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR', 'ER_NO_SUCH_TABLE',
      'ER_BAD_FIELD_ERROR', 'ER_SPECIFIC_ACCESS_DENIED_ERROR'].includes(error.code)) throw error;
    return unavailable(error.code);
  }
}

async function instrumentation(conn) {
  const consumers = await optionalRead(conn, `SELECT NAME, ENABLED FROM performance_schema.setup_consumers
    WHERE NAME IN ('global_instrumentation','thread_instrumentation','statements_digest',
      'events_statements_current','events_statements_history_long') ORDER BY NAME`);
  const instruments = await optionalRead(conn, `SELECT NAME, ENABLED, TIMED FROM performance_schema.setup_instruments
    WHERE NAME IN ('wait/io/table/sql/handler','statement/com/Execute','statement/sql/select') ORDER BY NAME`);
  return { consumers, instruments };
}

async function snapshot(conn, sql) {
  // Identify the exact prepared statement in this session. Several windows share one SQL digest.
  const statement = await optionalRead(conn, `
    SELECT p.STATEMENT_ID, ${statementCounters.map(key => 'p.' + key).join(', ')}
    FROM performance_schema.prepared_statements_instances p
    JOIN performance_schema.threads t ON t.THREAD_ID = p.OWNER_THREAD_ID
    WHERE t.PROCESSLIST_ID = CONNECTION_ID() AND p.SQL_TEXT = ?`, [sql]);
  const indexes = await optionalRead(conn, `
    SELECT OBJECT_NAME, INDEX_NAME, COUNT_READ, SUM_TIMER_READ
    FROM performance_schema.table_io_waits_summary_by_index_usage
    WHERE OBJECT_SCHEMA = DATABASE() AND OBJECT_NAME IN ('users','customers','customer_addresses','orders','events')
    ORDER BY OBJECT_NAME, INDEX_NAME`);
  return { statement, indexes };
}

function delta(before, after, fields) {
  const changes = {};
  for (const field of fields) {
    if (before[field] == null || after[field] == null) return null;
    const difference = BigInt(after[field]) - BigInt(before[field]);
    if (difference < 0n) return null;
    // Preserve picosecond counters exactly in JSON.
    changes[field] = String(difference);
  }
  return changes;
}

export function statementDelta(before, after) {
  if (!before.available || !after.available) return unavailable(before.reason ?? after.reason);
  if (before.rows.length !== 1 || after.rows.length !== 1 ||
      before.rows[0].STATEMENT_ID !== after.rows[0].STATEMENT_ID) {
    return unavailable('Prepared statement identity changed or ambiguous');
  }
  const counters = delta(before.rows[0], after.rows[0], statementCounters);
  if (!counters || counters.COUNT_EXECUTE !== String(samples)) {
    return unavailable('Counters missing, reset or execution count differs from ten');
  }
  if (counters.SUM_TIMER_EXECUTE === '0') return unavailable('Statement timer did not advance');
  return { available: true, counters };
}

function indexDelta(before, after, setup) {
  if (!before.available || !after.available) return unavailable(before.reason ?? after.reason);
  const instrument = setup.instruments.rows?.find(row => row.NAME === 'wait/io/table/sql/handler');
  if (instrument?.ENABLED !== 'YES') return unavailable('Table I/O instrument disabled or unavailable');
  if (before.rows.length !== after.rows.length) return unavailable('Index instrumentation rows changed');
  const reads = [];
  for (const row of after.rows) {
    const old = before.rows.find(item => item.OBJECT_NAME === row.OBJECT_NAME && item.INDEX_NAME === row.INDEX_NAME);
    if (!old) return unavailable('Index instrumentation rows changed');
    const counters = delta(old, row, ['COUNT_READ', 'SUM_TIMER_READ']);
    if (!counters) return unavailable('Missing or reset table I/O counters');
    if (counters.COUNT_READ !== '0') {
      reads.push({ table: row.OBJECT_NAME, index: row.INDEX_NAME, count: counters.COUNT_READ,
        timerPs: instrument.TIMED === 'YES' ? counters.SUM_TIMER_READ : null });
    }
  }
  if (!reads.length) return unavailable('No table read increments observed');
  return { available: true, timerAvailable: instrument.TIMED === 'YES', reads };
}

function accessSummary(node, result = []) {
  if (!node || typeof node !== 'object') return result;
  if (node.table_name && node.access_type) {
    const { table_name, access_type, possible_keys, key, rows_examined_per_scan, rows_produced_per_join } = node;
    result.push({ table_name, access_type, possible_keys, key, rows_examined_per_scan, rows_produced_per_join });
  }
  for (const child of Object.values(node)) accessSummary(child, result);
  return result;
}

async function plans(conn, sql, params) {
  // Text protocol for EXPLAIN only. The driver quotes the same fixed string parameters.
  const [tree] = await conn.query('EXPLAIN ANALYZE ' + sql, params);
  const [json] = await conn.query('EXPLAIN FORMAT=JSON ' + sql, params);
  const analyze = tree.map(row => String(row.EXPLAIN)).join('\n');
  assert(analyze.includes('->'), 'Missing EXPLAIN ANALYZE tree');
  const raw = json[0].EXPLAIN;
  const optimizer = typeof raw === 'string' ? JSON.parse(raw) : raw;
  assert(optimizer?.query_block, 'Missing optimizer plan');
  return { analyze, formatJson: raw, estimatedAccess: accessSummary(optimizer) };
}

async function benchmark(conn, workload, expected, setup, check) {
  const { id, sql, params } = workload;
  check();
  const [warm] = await conn.execute(sql, params);
  verifyRows(warm, expected, id);
  const before = await snapshot(conn, sql);
  const latencyMs = [];
  for (let i = 0; i < samples; i++) {
    check();
    const start = performance.now();
    const [rows] = await conn.execute(sql, params);
    latencyMs.push(performance.now() - start);
    verifyRows(rows, expected, id);
  }
  const after = await snapshot(conn, sql);
  check();
  const performanceSchema = {
    statement: statementDelta(before.statement, after.statement),
    indexUsage: indexDelta(before.indexes, after.indexes, setup)
  };
  const explain = await plans(conn, sql, params);
  return { id, sql, params, resultRows: expected.length, resultSHA256: hash(expected),
    latencyMs, statisticsMs: statistics(latencyMs), performanceSchema, explain };
}

export function queryPilot() {
  const expectations = expectedResults();
  return {
    observe: expectations.observe,
    verifyDataset,
    async measure(conn, check) {
      const expected = expectations.results();
      const variants = [];
      check();
      await conn.query('START TRANSACTION READ ONLY');
      try {
        const setup = await instrumentation(conn);
        for (const workload of workloads) {
          variants.push(await benchmark(conn, workload, expected[workload.id], setup, check));
        }
        return { reference, workloadSHA256: hash(workloads), warmups: 1, samples, setup, variants };
      } finally {
        await conn.rollback();
      }
    }
  };
}
