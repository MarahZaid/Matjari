// T02 has no connection factory, command-line options or user-provided SQL.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { statistics, workloads } from './feature4-queries.mjs';

const reference = 'query-pilot-13cd4073-029d-45e7-827b-558bf84c926a.json';
const schema = 'matjari_feature4_bench';
const candidates = {
  B0: null,
  B1: ['events', 'ix_f4_events_time_type', 'event_time,event_type'],
  B2: ['orders', 'ix_f4_orders_time_status_sales', 'placed_at,status,currency,total_amount'],
  B3: ['customers', 'ix_f4_customers_created', 'created_at'],
  B4: ['events', 'ix_f4_events_type_time', 'event_type,event_time']
};
const ids = Object.freeze(Object.keys(candidates));

export function candidateSql(id) {
  assert(ids.includes(id), 'Unknown index configuration');
  if (id === 'B0') return null;
  const [table, name, columns] = candidates[id];
  return `CREATE INDEX ${name} ON ${schema}.${table} (${columns})`;
}

async function inventory(conn) {
  const [rows] = await conn.execute(`
    SELECT TABLE_NAME AS tbl, INDEX_NAME AS idx, NON_UNIQUE AS nonUnique,
           GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
    FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ?
    GROUP BY TABLE_NAME, INDEX_NAME, NON_UNIQUE ORDER BY TABLE_NAME, INDEX_NAME`, [schema]);
  return rows.map(row => ({ ...row, nonUnique: Number(row.nonUnique) }));
}

// Each expression changes every selected key. The rollback restores the same
// population before each sample, including automatic order timestamps.
const writes = {
  events: [500, "event_type = IF(event_type = 'page_view', 'product_view', 'page_view')"],
  orders: [500, "status = CASE status WHEN 'pending' THEN 'cancelled' WHEN 'cancelled' THEN 'pending' WHEN 'confirmed' THEN 'processing' ELSE 'confirmed' END"],
  customers: [100, 'created_at = created_at + INTERVAL 1 SECOND']
};

async function updates(conn, check) {
  const results = {};
  for (const [table, [rows, assignment]] of Object.entries(writes)) {
    const sql = `UPDATE ${schema}.${table} SET ${assignment} WHERE id BETWEEN ? AND ?`;
    const latencyMs = [];
    for (let i = 0; i <= 10; i++) {
      check();
      await conn.beginTransaction();
      try {
        const started = performance.now();
        const [result] = await conn.execute(sql, [1, rows]);
        const elapsed = performance.now() - started;
        assert.equal(result.warningStatus, 0);
        assert.equal(result.affectedRows, rows);
        assert.equal(result.changedRows, rows);
        if (i) latencyMs.push(elapsed);
      } finally {
        await conn.rollback();
      }
    }
    const statisticsMs = statistics(latencyMs);
    results[table] = { sql, params: [1, rows], rows, latencyMs, statisticsMs,
      rowsPerSecond: rows * 1000 / statisticsMs.median };
  }
  return results;
}

export function difference(before, after) {
  assert([before, after].every(n => Number.isFinite(n) && n >= 0));
  return { before, after, delta: after - before,
    changePct: before ? 100 * (after - before) / before : null };
}

function examined(variant) {
  const statement = variant.performanceSchema.statement;
  if (!statement.available) return null;
  return Number(statement.counters.SUM_ROWS_EXAMINED) / Number(statement.counters.COUNT_EXECUTE);
}

function compare(runs) {
  assert.deepEqual(runs.map(run => run.experiment.id), ids);
  assert(runs.every(run => run.serverCleanedUp && run.integrityVerified));
  const [base, ...others] = runs;
  return others.map(run => {
    const [table] = candidates[run.experiment.id];
    const reads = run.queries.variants.map((variant, i) => {
      const before = base.queries.variants[i];
      const medianMs = difference(before.statisticsMs.median, variant.statisticsMs.median);
      return { id: variant.id, medianMs,
        improvementPct: medianMs.changePct === null ? null : -medianMs.changePct,
        speedup: medianMs.after ? medianMs.before / medianMs.after : null,
        examinedPerExecution: { before: examined(before), after: examined(variant) } };
    });
    return { id: run.experiment.id, table, reads,
      totalLoadMs: difference(base.elapsedMs, run.elapsedMs),
      insertMs: difference(base.loads[table].elapsedMs, run.loads[table].elapsedMs),
      updateMedianMs: difference(base.updates[table].statisticsMs.median, run.updates[table].statisticsMs.median),
      dataBytes: difference(base.storage[table].dataBytes, run.storage[table].dataBytes),
      indexBytes: difference(base.storage[table].indexBytes, run.storage[table].indexBytes) };
  });
}

const shape = ({ id, sql, params }) => ({ id, sql, params });
const fingerprint = ({ resultRows, resultSHA256 }) => ({ resultRows, resultSHA256 });

export function indexPilot() {
  let original, t01;
  return {
    ids, updates, compare,
    async verifyReference(report) {
      const url = new URL('../../docs/db102/feature4/evidence/' + reference, import.meta.url);
      t01 = JSON.parse(await readFile(url, 'utf8'));
      assert.equal(report.migrationSHA256, t01.migrationSHA256);
      assert.deepEqual(report.config, t01.config);
      assert.deepEqual(report.dataset.files, t01.dataset.files);
      assert.deepEqual(t01.baseline.variants.map(shape), workloads);
      report.t01Reference = reference;
    },
    async prepare(conn, id, settings) {
      const ddl = candidateSql(id);
      assert.equal(settings.db, schema);
      assert.equal(Number(settings.isolated), 1);
      assert.equal(Number(settings.localInfile), 0);
      assert(settings.importDir === null || settings.importDir === 'NULL');
      const normalize = value => ({ ...value, importDir: value.importDir ?? 'NULL' });
      assert.deepEqual(normalize(settings), normalize(t01.runs[0].settings), 'T01 settings changed');
      const before = await inventory(conn);
      // initializeSchema already verified every declared index. Include any
      // implicit InnoDB foreign-key support indexes in the B0 comparison.
      assert(before.length >= 50 && !before.some(row => row.idx.startsWith('ix_f4_')));
      if (id === 'B0') {
        assert.equal(original, undefined);
        original = before;
        return { id, ddl, creationMs: null, inventory: before };
      }
      assert.deepEqual(before, original, 'Fresh schema differs from B0');
      const started = performance.now();
      const [result] = await conn.query(ddl);
      const creationMs = performance.now() - started;
      assert.equal(result.warningStatus, 0);
      const after = await inventory(conn);
      const [tbl, idx, cols] = candidates[id];
      assert.deepEqual(after.filter(row => row.idx === idx), [{ tbl, idx, cols, nonUnique: 1 }]);
      assert.deepEqual(after.filter(row => row.idx !== idx), before);
      return { id, ddl, creationMs, inventory: after };
    },
    verifyResults(measured) {
      for (const field of ['workloadSHA256', 'warmups', 'samples']) {
        assert.equal(measured[field], t01.baseline[field]);
      }
      assert.deepEqual(measured.variants.map(shape), workloads);
      assert.deepEqual(measured.variants.map(fingerprint), t01.baseline.variants.map(fingerprint));
    }
  };
}
