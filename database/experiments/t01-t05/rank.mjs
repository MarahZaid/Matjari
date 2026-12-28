// T01: rank the application's statements from Performance Schema after a real API workload.
// node rank.mjs <arm> [--migrations=<file>,<file>] [--commit=<API code of an earlier commit>] [--sessions=600] [--derived=yes]
// --derived=yes fills the tables of migrations 018 and 019 before the workload starts.
//
// The API uses prepared statements, so the counters come from prepared_statements_instances, read while
// the API's connections are still open and summed by SQL text. Rank = SUM_TIMER_EXECUTE (frequency x latency).
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { applyFile, copyInstance, evidenceDir, root, round, saveJson, saveText, sleep, sourceAt, rowsRead, startApp, startServer, stats, whole } from './lab.mjs';
import { mix, plan, replay } from './workload.mjs';
const { refreshEventRollup } = await import(join(root, 'apps/api/src/event-rollup.js')), { refreshSearchWords } = await import(join(root, 'apps/api/src/search-words.js'));

const arm = process.argv[2]; assert.match(arm ?? '', /^[a-z0-9-]+$/, 'Name the arm, for example: before');
const opt = Object.fromEntries(process.argv.slice(3).map(a => /^--([a-z]+)=(.+)$/.exec(a).slice(1)));
const size = JSON.parse(readFileSync(join(evidenceDir, 'dataset.json'))), clients = 8, sessionCount = Number(opt.sessions ?? 600);
copyInstance('golden', `rank-${arm}`);
const server = await startServer(`rank-${arm}`);
let app, pool, observer;
try {
  const migrations = (opt.migrations ?? '').split(',').filter(Boolean); for (const file of migrations) await applyFile(server, `database/migrations/${file}`);
  pool = server.pool(10); observer = await server.connect();
  if (opt.derived === 'yes') { await refreshEventRollup(observer); await refreshSearchWords(observer); await observer.query('ANALYZE TABLE search_words, search_word_products, event_daily_counts'); }
  // Remember one real set of parameters for every statement: the slowest call seen.
  const samples = new Map(), note = async (sql, params, run) => {
    const started = performance.now(); try { return await run(); } finally {
      const ms = performance.now() - started, seen = samples.get(sql); if (!seen || ms > seen.ms) samples.set(sql, { ms, params: params ?? [] }); } };
  const db = { execute: (s, p) => note(s, p, () => pool.execute(s, p)), query: (s, p) => pool.query(s, p),
    async getConnection() { const c = await pool.getConnection(); return { execute: (s, p) => note(s, p, () => c.execute(s, p)), query: (s, p) => c.query(s, p),
      beginTransaction: () => c.beginTransaction(), commit: () => c.commit(), rollback: () => c.rollback(), release: () => c.release() }; } };
  app = await startApp(db, { source: sourceAt(opt.commit) });
  // Index builds leave changed pages in memory; write them out first, so that this disk work is not measured.
  await observer.query('SET GLOBAL innodb_max_dirty_pages_pct = 0'); for (let i = 0; i < 300; i++) { const [[d]] = await observer.query("SHOW GLOBAL STATUS LIKE 'Innodb_buffer_pool_pages_dirty'"); if (Number(d.Value) < 100) break; await sleep(200); } await observer.query('SET GLOBAL innodb_max_dirty_pages_pct = DEFAULT');
  const errors = []; const warm = await replay(app.request, plan(200, { ...size.options, products: size.rows.products }, 7), clients);
  await observer.query('TRUNCATE performance_schema.prepared_statements_instances');
  await observer.query('TRUNCATE performance_schema.events_statements_summary_by_digest'); samples.clear();
  const { value: run, cpu } = await whole(() => replay(app.request, plan(sessionCount, { ...size.options, products: size.rows.products }), clients));
  errors.push(...warm.failures, ...run.failures);
  const rankingSql = `SELECT SQL_TEXT AS sqlText, SUM(COUNT_EXECUTE) AS calls, SUM(SUM_TIMER_EXECUTE)/1e9 AS totalMs,
    SUM(SUM_TIMER_EXECUTE)/SUM(COUNT_EXECUTE)/1e9 AS avgMs, MAX(MAX_TIMER_EXECUTE)/1e9 AS maxMs, SUM(SUM_ROWS_EXAMINED) AS examined, SUM(SUM_ROWS_SENT) AS sent,
    SUM(SUM_NO_INDEX_USED) AS noIndex, SUM(SUM_SORT_ROWS) AS sortRows, SUM(SUM_CREATED_TMP_TABLES) AS tmpTables, SUM(SUM_CREATED_TMP_DISK_TABLES) AS tmpDisk, SUM(SUM_ERRORS) AS errors
    FROM performance_schema.prepared_statements_instances WHERE COUNT_EXECUTE > 0 GROUP BY SQL_TEXT ORDER BY totalMs DESC`;
  const [raw] = await observer.query(rankingSql);
  const [[lost]] = await observer.query("SHOW GLOBAL STATUS LIKE 'Performance_schema_prepared_statements_lost'");
  const [digest] = await observer.query(`SELECT COUNT(*) AS statements, SUM(COUNT_STAR) AS calls FROM performance_schema.events_statements_summary_by_digest WHERE DIGEST_TEXT LIKE 'SELECT%' AND SCHEMA_NAME=DATABASE()`);
  // Index usage since the server started, for this workload only. Unused here does not prove unused in production.
  const [unused] = await observer.query('SELECT object_name AS tableName, index_name AS indexName FROM sys.schema_unused_indexes WHERE object_schema=DATABASE() ORDER BY 1,2');
  const [redundant] = await observer.query('SELECT table_name AS tableName, redundant_index_name AS redundant, redundant_index_columns AS columns, dominant_index_name AS coveredBy FROM sys.schema_redundant_indexes WHERE table_schema=DATABASE() ORDER BY 1,2');
  const all = raw.reduce((n, r) => n + Number(r.totalMs), 0);
  // Performance Schema keeps the first 1,024 characters of a prepared statement.
  const sampleOf = text => { const hit = [...samples].find(([sql]) => sql.startsWith(text)); return hit ? { sql: hit[0], sampleParams: hit[1].params } : {}; };
  const ranked = raw.map((r, i) => ({ rank: i + 1, totalMs: round(r.totalMs, 1), sharePct: round(100 * r.totalMs / all, 1), calls: Number(r.calls), avgMs: round(r.avgMs), maxMs: round(r.maxMs),
    rowsExamined: Number(r.examined), rowsSent: Number(r.sent), examinedPerCall: round(r.examined / r.calls, 1), sentPerCall: round(r.sent / r.calls, 1), noIndexCalls: Number(r.noIndex), sortRows: Number(r.sortRows),
    tmpTables: Number(r.tmpTables), tmpDiskTables: Number(r.tmpDisk), errors: Number(r.errors), sql: r.sqlText, ...sampleOf(r.sqlText) }));
  const byAverage = ranked.filter(r => r.calls >= 5).sort((a, b) => b.avgMs - a.avgMs).slice(0, 10).map(r => r.rank);
  const plans = [];
  for (const r of ranked.slice(0, 14)) {
    let text = '(not a SELECT)';
    if (/^\s*(SELECT|WITH)/i.test(r.sql) && r.sampleParams && !/FOR (UPDATE|SHARE)/.test(r.sql)) {
      r.rowsReadBySample = await rowsRead(observer, r.sql, r.sampleParams);
      const [tree] = await observer.query(`EXPLAIN ANALYZE ${r.sql}`, r.sampleParams.map(p => typeof p === 'bigint' ? String(p) : p)); text = Object.values(tree[0])[0];
    }
    plans.push(`#${r.rank}  total ${r.totalMs} ms (${r.sharePct}%)  calls ${r.calls}  avg ${r.avgMs} ms  max ${r.maxMs} ms  examined/call ${r.examinedPerCall}  sent/call ${r.sentPerCall}  rows read (sample) ${r.rowsReadBySample ?? '-'}\nparams: ${JSON.stringify(r.sampleParams)}\n${r.sql.trim()}\n\nEXPLAIN ANALYZE\n${text}\n`);
  }
  saveText(`t01-plans-${arm}.txt`, plans.join(`\n${'='.repeat(100)}\n`));
  saveJson(`t01-ranking-${arm}.json`, { arm, options: opt, mysql: server.version, datasetRows: size.totalRows, clients, sessions: sessionCount, seconds: round(run.seconds, 1), cpu, mix, rankingSql, preparedStatementsLost: Number(lost.Value),
    digestSelects: digest[0], unusedIndexes: unused.map(r => `${r.tableName}.${r.indexName}`), redundantIndexes: redundant, failures: errors, totalStatementMs: round(all, 1), statements: ranked.length, slowestByAverage: byAverage,
    actions: Object.fromEntries([...run.timings].map(([k, v]) => [k, stats(v)])), ranking: ranked.slice(0, 30) });
  console.log(`${arm}: ${sessionCount} sessions in ${round(run.seconds, 1)} s, ${ranked.length} statements, ${round(all / 1000, 1)} s statement time, failures ${errors.length}, lost ${lost.Value}`);
  console.table(ranked.slice(0, 16).map(r => ({ total: r.totalMs, pct: r.sharePct, calls: r.calls, avg: r.avgMs, max: r.maxMs, exam: r.examinedPerCall, read: r.rowsReadBySample, sent: r.sentPerCall, sql: r.sql.replace(/\s+/g, ' ').slice(0, 90) })));
  console.log('Slowest by average latency (rank numbers):', byAverage.join(', '));
  if (errors.length) console.log(errors.slice(0, 5));
} catch (e) { if (!e.throttled) throw e; } finally { await app?.close(); await observer?.end(); await pool?.end(); await server.stop(); if (!opt.keep) rmSync(server.base, { recursive: true, force: true }); }
