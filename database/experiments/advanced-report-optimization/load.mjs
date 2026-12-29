// Loads the last days of the final 50M dataset into the "golden" instance, at the full number of orders per day.
//   node database/experiments/advanced-report-optimization/load.mjs [--since=2026-08-30]
// Schema: 001-011, the schema before the reporting optimizations. Needs about 4 GB in MATJARI_DB102_LAB.
import { here, sharedSettings } from './env.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { rmSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { applyMigrations, labDir, openLab, round, saveJson, startServer } from '../t01-t05/lab.mjs';

const since = /^--since=(\d{4}-\d\d-\d\d)$/.exec(process.argv[2] ?? '--since=2026-08-30')?.[1]; assert(since);
openLab(); const free = () => { const s = statfsSync(labDir); return s.bavail * s.bsize; };
assert(free() > 8e9, 'Less than 8 GB free for the lab');
const python = async (...args) => JSON.parse((await promisify(execFile)('python3', [join(here, 'generate_slice.py'), ...args])).stdout);
const { columns, dimensions, facts, firstOrder, lastOrder, seed } = await python('columns', `--since=${since}`);
const started = performance.now(), tsv = join(labDir, 'tsv'); rmSync(tsv, { recursive: true, force: true });
const server = await startServer('golden', { fresh: true, options: [...sharedSettings, '--innodb-buffer-pool-size=2G', '--innodb-redo-log-capacity=1G', '--innodb-doublewrite=OFF', '--skip-log-bin', `--secure-file-priv=${labDir}`] });
const pool = server.pool(4);
const run = async sql => { const c = await pool.getConnection(); try { await c.query('SET SESSION foreign_key_checks=0, unique_checks=0'); return (await c.query(sql))[0]; } finally { c.release(); } };
try {
  const migrations = await applyMigrations(server, 11);
  const load = (folder, table) => run(`LOAD DATA INFILE '${join(tsv, folder, `${table}.tsv`)}' INTO TABLE ${table} CHARACTER SET utf8mb4 (${columns[table].split(' ').join(',')})`);
  await run('DELETE FROM store_categories').catch(() => {});
  await run("INSERT INTO store_categories (id,name,slug) VALUES " + Array.from({ length: 9 }, (_, i) => `(${i + 1},'Category ${i + 1}','category-${i + 1}')`).join(','));
  await python('dimensions', `--out=${join(tsv, 'dimensions')}`); for (const t of dimensions) await load('dimensions', t);
  await run("INSERT INTO users (id,full_name,email,password_hash,platform_role) VALUES (60001,'Lab admin','admin@lab.invalid','login-disabled','platform_admin')");
  // Six processes generate; the files are loaded in order of the IDs, so that the clustered indexes are packed as after a sequential load.
  const size = 100000, parts = []; for (let a = firstOrder; a <= lastOrder; a += size) parts.push([a, Math.min(lastOrder, a + size - 1)]);
  const made = new Map(); let next = 0, loaded = 0;
  const generator = async () => { while (next < parts.length) { const i = next++; while (i > loaded + 8) await new Promise(r => setTimeout(r, 100)); made.set(i, python('facts', `--start=${parts[i][0]}`, `--stop=${parts[i][1]}`, `--out=${join(tsv, `p${i}`)}`)); await made.get(i); } };
  const generators = Array.from({ length: 6 }, generator);
  for (let i = 0; i < parts.length; i++) {
    while (!made.has(i)) await new Promise(r => setTimeout(r, 100)); await made.get(i);
    await Promise.all(facts.map(t => load(`p${i}`, t))); rmSync(join(tsv, `p${i}`), { recursive: true }); loaded = i;
    if (i % 5 === 0) console.log(`${i + 1} of ${parts.length} parts, ${round(free() / 1e9, 1)} GB free`);
  }
  await Promise.all(generators); rmSync(tsv, { recursive: true, force: true });
  const names = (await run('SHOW TABLES')).map(r => Object.values(r)[0]); for (const t of names) await run(`ANALYZE TABLE ${t}`);
  const count = async sql => Number((await run(sql))[0].n);
  const integrity = {
    itemsWithoutOrder: await count('SELECT COUNT(*) n FROM order_items i LEFT JOIN orders o ON o.tenant_id=i.tenant_id AND o.store_id=i.store_id AND o.id=i.order_id WHERE o.id IS NULL'),
    itemsWithoutProduct: await count('SELECT COUNT(*) n FROM order_items i LEFT JOIN products p ON p.tenant_id=i.tenant_id AND p.store_id=i.store_id AND p.id=i.product_id WHERE p.id IS NULL'),
    ordersWithoutStoreOrCustomer: await count('SELECT COUNT(*) n FROM orders o LEFT JOIN stores s ON s.tenant_id=o.tenant_id AND s.id=o.store_id LEFT JOIN customers c ON c.id=o.customer_id WHERE s.id IS NULL OR c.id IS NULL'),
    ordersWithoutPayment: await count('SELECT COUNT(*) n FROM orders o LEFT JOIN payments p ON p.order_id=o.id WHERE p.id IS NULL OR p.amount<>o.total_amount') };
  assert(Object.values(integrity).every(n => n === 0), JSON.stringify(integrity));
  const rows = {}; for (const t of names) rows[t] = await count(`SELECT COUNT(*) n FROM ${t}`);
  const perStore = await run('SELECT tenant_id AS tenant, store_id AS store, COUNT(*) AS orders FROM orders GROUP BY tenant_id, store_id ORDER BY orders DESC, store_id');
  const status = await run('SELECT status, payment_status AS paymentStatus, COUNT(*) AS orders FROM orders GROUP BY status, payment_status ORDER BY status');
  const [window] = await run('SELECT CAST(MIN(placed_at) AS CHAR) AS first, CAST(MAX(placed_at) AS CHAR) AS last FROM orders');
  const sizes = await run("SELECT table_name AS name, data_length AS dataBytes, index_length AS indexBytes FROM information_schema.tables WHERE table_schema=DATABASE() AND table_rows>1000 ORDER BY data_length DESC");
  saveJson('dataset.json', { purpose: 'The last days of the final dataset at full density. NOT the 50M dataset: older orders and all events are missing.', mysql: server.version, generator: 'database/completion/generate.py, unchanged', seed, totalOrdersOfGenerator: lastOrder, orderIds: [firstOrder, lastOrder], since, window, migrations, loadSeconds: round((performance.now() - started) / 1000, 1), rows, integrity, status, largestStore: perStore[0], smallestStore: perStore.at(-1), storesWithOrders: perStore.length, sizes });
  await pool.end(); await server.stop(); server.ready(); console.log(`Loaded in ${round((performance.now() - started) / 1000)} s, ${round(free() / 1e9, 1)} GB free`);
} finally { await server.stop(); }
