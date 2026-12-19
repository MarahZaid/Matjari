import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { candidateSql, difference, indexPilot } from '../experiments/feature4-indexes.mjs';
import { runSequentially } from '../experiments/feature4-bulk.mjs';

const url = new URL('../../docs/db102/feature4/evidence/query-pilot-13cd4073-029d-45e7-827b-558bf84c926a.json', import.meta.url);
const history = JSON.parse(await readFile(url, 'utf8'));
const settings = history.runs[0].settings;
const definitions = [
  ['events', 'ix_f4_events_time_type', 'event_time,event_type'],
  ['orders', 'ix_f4_orders_time_status_sales', 'placed_at,status,currency,total_amount'],
  ['customers', 'ix_f4_customers_created', 'created_at'],
  ['events', 'ix_f4_events_type_time', 'event_type,event_time']
];
async function setup() {
  const pilot = indexPilot();
  await pilot.verifyReference(structuredClone(history));
  return pilot;
}

function instance() {
  const keys = Array.from({ length: 50 }, (_, i) => ({ idx: 'original_' + i, nonUnique: 1 }));
  return {
    keys,
    async execute(sql, params) {
      assert.match(sql, /information_schema.STATISTICS/);
      assert.deepEqual(params, ['matjari_feature4_bench']);
      return [keys];
    },
    async query(sql) {
      const [tbl, idx, cols] = definitions.find(([table, name, fields]) =>
        sql === `CREATE INDEX ${name} ON matjari_feature4_bench.${table} (${fields})`);
      keys.push({ tbl, idx, cols, nonUnique: 1 });
      return [{ warningStatus: 0 }];
    }
  };
}

test('B0 leaves all original indexes intact and each fresh candidate adds exactly one approved index', async () => {
  const pilot = await setup();
  assert.deepEqual(pilot.ids, ['B0', 'B1', 'B2', 'B3', 'B4']);
  const base = await pilot.prepare(instance(), 'B0', settings);
  assert.equal(base.ddl, null);
  assert.equal(base.creationMs, null);
  for (const [i, id] of pilot.ids.slice(1).entries()) {
    const conn = instance();
    const result = await pilot.prepare(conn, id, settings);
    assert.equal(result.inventory.length, 51);
    assert.deepEqual(result.inventory.slice(0, 50), base.inventory);
    assert.equal(result.inventory[50].idx, definitions[i][1]);
    assert(result.creationMs >= 0);
    await assert.rejects(pilot.prepare(conn, id, settings));
  }
});

test('reject unknown identifiers, path overrides, unsafe settings and altered original indexes before DDL', async () => {
  const pilot = await setup();
  for (const id of ['B5', 'B1; SELECT 1', '/tmp/test', '__proto__', ['B1'], null]) {
    assert.throws(() => candidateSql(id), /Unknown/);
  }
  await pilot.prepare(instance(), 'B0', settings);
  const conn = instance();
  for (const change of [{ db: 'other' }, { localInfile: 1 }, { importDir: '' },
    { importDir: '/tmp' }, { isolated: 0 }, { fk: 0 }]) {
    await assert.rejects(pilot.prepare(conn, 'B1', { ...settings, ...change }));
  }
  conn.keys[0].idx = 'drift';
  await assert.rejects(pilot.prepare(conn, 'B1', settings), /Fresh schema/);
  assert.equal(conn.keys.length, 50);
});

test('T01 input, query parameters and result hashes must match', async () => {
  const pilot = await setup();
  const changed = structuredClone(history);
  changed.dataset.files.events.sha256 = 'changed';
  await assert.rejects(indexPilot().verifyReference(changed));
  pilot.verifyResults(history.baseline);
  const measured = structuredClone(history.baseline);
  measured.variants[0].params[0] = '2025-01-01';
  assert.throws(() => pilot.verifyResults(measured));
  const wrong = structuredClone(history.baseline);
  wrong.variants[11].resultSHA256 = 'changed';
  assert.throws(() => pilot.verifyResults(wrong));
});

test('all 33 update transactions use fixed ranges and roll back, with one warm-up per table', async () => {
  let active = false, restored = 0;
  const results = await indexPilot().updates({
    async beginTransaction() { assert(!active); active = true; },
    async execute(sql, params) {
      assert(active);
      assert.match(sql, /^UPDATE matjari_feature4_bench\.(events|orders|customers) SET [^;]+ WHERE id BETWEEN \? AND \?$/);
      const rows = sql.includes('.customers') ? 100 : 500;
      assert.deepEqual(params, [1, rows]);
      return [{ affectedRows: rows, changedRows: rows, warningStatus: 0 }];
    },
    async rollback() { active = false; restored++; }
  }, () => {});
  assert.equal(restored, 33);
  for (const table of ['events', 'orders', 'customers']) assert.equal(results[table].latencyMs.length, 10);
});

test('failed or incomplete updates roll back and rollback errors propagate', async () => {
  for (const reason of ['execute', 'short', 'rollback']) {
    let attempts = 0;
    await assert.rejects(indexPilot().updates({
      async beginTransaction() {},
      async execute() {
        if (reason === 'execute') throw Error(reason);
        return [{ affectedRows: 500, changedRows: reason === 'short' ? 499 : 500, warningStatus: 0 }];
      },
      async rollback() {
        attempts++;
        if (reason === 'rollback') throw Error(reason);
      }
    }, () => {}), reason === 'short' ? /499/ : new RegExp(reason));
    assert.equal(attempts, 1);
  }
});

test('await complete shutdown before the next instance and stop on cleanup failure', async () => {
  const sequence = [];
  await assert.rejects(runSequentially(indexPilot().ids, async id => {
    sequence.push(id);
    await Promise.resolve();
    sequence.push('stop ' + id);
    if (id === 'B1') throw Error('cleanup failed');
  }), /cleanup failed/);
  assert.deepEqual(sequence, ['B0', 'stop B0', 'B1', 'stop B1']);
});

test('compare fresh B0 with independent candidates, preserving missing metrics and signed overhead', () => {
  assert.equal(difference(0, 10).changePct, null);
  assert.throws(() => difference(NaN, 1));
  const pilot = indexPilot();
  const runs = pilot.ids.map(id => ({ ...structuredClone(history.runs[0]), experiment: { id },
    queries: structuredClone(history.baseline),
    updates: Object.fromEntries(['events', 'orders', 'customers'].map(table =>
      [table, { statisticsMs: { median: id === 'B0' ? 4 : 5 } }])) }));
  runs[1].queries.variants[0].statisticsMs.median /= 2;
  runs[1].queries.variants[0].performanceSchema.statement = { available: false };
  runs[1].loads.events.elapsedMs *= 2;
  runs[1].storage.events.indexBytes += 16384;
  const comparisons = pilot.compare(runs);
  assert.equal(comparisons.length, 4);
  const first = comparisons[0];
  assert.equal(first.reads.length, 12);
  assert.equal(first.reads[0].speedup, 2);
  assert.equal(first.reads[0].improvementPct, 50);
  assert.deepEqual(first.reads[0].examinedPerExecution, { before: 489, after: null });
  assert.equal(first.updateMedianMs.changePct, 25);
  assert.equal(first.insertMs.changePct, 100);
  assert.equal(first.indexBytes.delta, 16384);
  runs[3].serverCleanedUp = false;
  assert.throws(() => pilot.compare(runs));
});
