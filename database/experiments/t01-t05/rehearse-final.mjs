// Rehearses the steps for the final dataset on a copy of the lab dataset, with accounts that have only the documented rights:
// migrations 016-019, then derived-data.mjs refresh and verify, then the read-only measure-final.mjs with eight clients.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { applyFile, copyInstance, root, schema, startServer } from './lab.mjs';

copyInstance('golden', 'rehearsal'); const server = await startServer('rehearsal'), admin = await server.connect();
const own = Object.fromEntries(['MATJARI_DB102_LAB', 'MATJARI_DB102_EVIDENCE', 'MYSQLD'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
const run = (file, args, env) => execFileSync(process.execPath, [join(root, file), ...args], { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...own, ...env }, stdio: ['ignore', 'inherit', 'inherit'] });
try {
  for (const f of ['016_proposed_t02_workload_indexes', '017_proposed_users_role_lock_index', '018_proposed_event_daily_counts', '019_proposed_product_search_words']) await applyFile(server, `database/migrations/${f}.sql`);
  await admin.query("CREATE USER 'reader'@'localhost' IDENTIFIED BY 'lab-only-reader'"); await admin.query(`GRANT SELECT ON ${schema}.* TO 'reader'@'localhost'`);
  await admin.query("CREATE USER 'derived'@'localhost' IDENTIFIED BY 'lab-only-derived'"); for (const t of ['events', 'products']) await admin.query(`GRANT SELECT ON ${t} TO 'derived'@'localhost'`);
  for (const t of ['event_daily_counts', 'event_rollup_state', 'search_words', 'search_word_products', 'search_word_state']) await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${t} TO 'derived'@'localhost'`);
  const derived = { DERIVED_DB_SOCKET: server.socket, DERIVED_DB_USER: 'derived', DERIVED_DB_PASSWORD: 'lab-only-derived', DERIVED_DB_NAME: schema };
  for (const command of ['refresh', 'verify']) run('apps/api/scripts/derived-data.mjs', [command, '--approved'], derived);
  const before = (await admin.query('CHECKSUM TABLE products, orders, users, event_daily_counts, search_words'))[0];
  run('database/experiments/t01-t05/measure-final.mjs', ['--approved', '--label=rehearsal', '--clients=8'], { FINAL_DB_SOCKET: server.socket, FINAL_DB_USER: 'reader', FINAL_DB_PASSWORD: 'lab-only-reader', FINAL_DB_NAME: schema });
  assert.deepEqual((await admin.query('CHECKSUM TABLE products, orders, users, event_daily_counts, search_words'))[0], before); console.log('The measurement changed nothing');
} finally { await admin.end(); await server.stop(); rmSync(server.base, { recursive: true, force: true }); }
