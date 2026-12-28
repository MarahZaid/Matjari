// Read only: compares today's indexes and tables with before/server-state.json.
import { createRequire } from 'node:module'; import { readFileSync, writeFileSync } from 'node:fs';
const root = process.cwd(), mysql = createRequire(root + '/apps/api/package.json')('mysql2/promise'), { dbTarget } = await import(root + '/apps/api/src/db-target.js');
const E = 'docs/db102/final/evidence/final-50m', e = process.env, b = JSON.parse(readFileSync(`${E}/before/server-state.json`));
const c = await mysql.createConnection({ ...dbTarget(e, 'FINAL_DB'), user: e.FINAL_DB_USER, password: e.FINAL_DB_PASSWORD, database: e.FINAL_DB_NAME, dateStrings: true, supportBigNumbers: true });
await c.query('SET SESSION TRANSACTION READ ONLY'); await c.query('SET SESSION information_schema_stats_expiry=0');
const q = async s => (await c.query(s))[0], key = r => `${r.tableName}.${r.indexName}(${r.columnList})`;
const idx = (await q("SELECT table_name AS tableName, index_name AS indexName, GROUP_CONCAT(column_name ORDER BY seq_in_index) AS columnList FROM information_schema.statistics WHERE table_schema=DATABASE() GROUP BY table_name,index_name")).map(key).sort(), old = b.indexes.map(key).sort();
const tables = await q("SELECT table_name AS name, table_rows AS estimatedRows, data_length AS dataBytes, index_length AS indexBytes FROM information_schema.tables WHERE table_schema=DATABASE() ORDER BY 1");
const names = tables.map(t => t.name), oldNames = b.tables.map(t => t.name);
const vars = Object.fromEntries((await q('SHOW GLOBAL VARIABLES')).map(r => [r.Variable_name, r.Value]));
const out = { recordedAt: new Date().toISOString(), addedIndexes: idx.filter(x => !old.includes(x)), removedIndexes: old.filter(x => !idx.includes(x)), addedTables: names.filter(x => !oldNames.includes(x)), removedTables: oldNames.filter(x => !names.includes(x)),
  changedSettings: b.settings.filter(s => vars[s.Variable_name] !== s.Value).map(s => ({ name: s.Variable_name, before: s.Value, after: vars[s.Variable_name] })),
  coverage: (await q("SELECT (SELECT sealed_through FROM event_rollup_state) AS sealedThrough, COUNT(DISTINCT event_date) AS days, MIN(event_date) AS first, MAX(event_date) AS last, DATEDIFF(MAX(event_date),MIN(event_date))+1 AS calendarDays, CAST(SUM(event_count) AS CHAR) AS events FROM event_daily_counts"))[0],
  maxIds: (await q('SELECT (SELECT MAX(id) FROM orders) AS orders, (SELECT MAX(id) FROM events) AS events'))[0],
  counters: await q("SHOW GLOBAL STATUS WHERE Variable_name IN ('Uptime','Com_insert','Com_update','Com_delete','Com_alter_table','Com_create_table','Com_analyze')"), tables, indexes: idx };
for (const t of ['orders', 'users', 'event_daily_counts', 'event_rollup_state']) (out.create ??= {})[t] = (await q(`SHOW CREATE TABLE ${t}`))[0]['Create Table'];
await c.end(); writeFileSync(`${E}/release/${process.argv[2]}`, JSON.stringify(out, null, 1) + '\n');
const { tables: _, indexes, create, ...show } = out; console.log(JSON.stringify(show, null, 1));
const want = ['event_daily_counts.PRIMARY(event_date,event_type)', 'event_rollup_state.PRIMARY(id)', 'orders.ix_orders_placed_report(placed_at,status,currency,total_amount)', 'orders.ix_orders_store_report(tenant_id,store_id,placed_at,status,payment_status,currency,total_amount)', 'users.ix_users_platform_role(platform_role,id)'];
const ok = JSON.stringify(out.addedIndexes) === JSON.stringify(want) && JSON.stringify(out.removedIndexes) === '["orders.ix_orders_store_time(tenant_id,store_id,placed_at)"]' && out.addedTables.join() === 'event_daily_counts,event_rollup_state' && !out.removedTables.length && !out.changedSettings.length && out.coverage.days === out.coverage.calendarDays && out.coverage.sealedThrough >= '2026-12-27' && Number(out.coverage.events) === 40000000;
console.log(ok ? 'SCHEMA OK' : 'SCHEMA UNEXPECTED'); process.exitCode = ok ? 0 : 1;
