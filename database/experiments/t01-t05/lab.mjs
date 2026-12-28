// Disposable MySQL lab for T01, T02, T04 and T05.
// Starts its own mysqld with networking disabled, on a private Unix socket, inside a
// directory this script created. It never reads .env and has no TCP code path, so it
// cannot reach the shared database.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { chmodSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(join(root, 'apps/api/package.json'));
export const mysql = require('mysql2/promise');
export const jwt = require('jsonwebtoken');
export const labDir = resolve(process.env.MATJARI_DB102_LAB ?? '/tmp/matjari-db102-lab');
export const evidenceDir = resolve(process.env.MATJARI_DB102_EVIDENCE ?? join(root, 'docs/db102/final/evidence'));
export const schema = 'matjari_db102_lab';
const marker = 'matjari-db102-disposable-lab\n';
const mysqld = process.env.MYSQLD ?? (existsSync('/usr/sbin/mysqld') ? '/usr/sbin/mysqld' : 'mysqld');
export const sleep = ms => new Promise(done => setTimeout(done, ms));

export function openLab() {
  if (!existsSync(labDir)) { mkdirSync(labDir, { mode: 0o700 }); writeFileSync(join(labDir, 'LAB'), marker); }
  assert.equal(readFileSync(join(labDir, 'LAB'), 'utf8'), marker, `${labDir} was not created by this lab`);
  chmodSync(labDir, 0o700);
  assert.equal(statSync(labDir).uid, process.getuid(), 'Lab directory must belong to the current user');
}

// name: golden (loaded dataset) or a working copy of it.
const dir = name => { assert.match(name, /^[a-z0-9-]+$/); return join(labDir, name); };
export function removeInstance(name) { openLab(); rmSync(dir(name), { recursive: true, force: true }); }
// Identical starting data for every arm: each one runs on a fresh copy of the same files.
export function copyInstance(from, to) {
  openLab(); assert(existsSync(join(dir(from), 'READY')), `Instance ${from} is not ready. Run load.mjs first.`);
  removeInstance(to); execFileSync('cp', ['-a', '--reflink=auto', dir(from), dir(to)]);
  execFileSync('sync', ['-f', dir(to)]); // otherwise the copy is still being written to disk and slows down every commit
}

export async function startServer(name, { fresh = false, options = [] } = {}) {
  openLab();
  const base = dir(name), data = join(base, 'data'), socket = join(base, 'mysql.sock');
  if (fresh) {
    removeInstance(name); mkdirSync(data, { recursive: true, mode: 0o700 });
    execFileSync(mysqld, ['--no-defaults', '--initialize-insecure', `--datadir=${data}`, `--log-error=${base}/mysql.log`]);
  }
  rmSync(socket, { force: true });
  const log = openSync(join(base, 'mysql.log'), 'a');
  const child = spawn(mysqld, ['--no-defaults', `--datadir=${data}`, `--socket=${socket}`, `--pid-file=${base}/mysql.pid`,
    `--log-error=${base}/mysql.log`, '--skip-networking', '--mysqlx=OFF', '--log-bin=binlog', '--server-id=1',
    '--innodb-flush-log-at-trx-commit=1', '--sync-binlog=1', '--innodb-buffer-pool-size=1G', '--innodb-redo-log-capacity=1G',
    '--max-connections=100', '--performance-schema-max-prepared-statements-instances=20000',
    '--performance-schema-max-digest-length=8192', '--max-digest-length=8192', '--performance-schema-max-sql-text-length=8192',
    ...options], { stdio: ['ignore', log, log] });
  let exited = false; const closed = new Promise(done => child.once('exit', () => { exited = true; done(); }));
  process.once('exit', () => { if (!exited) child.kill('SIGTERM'); });
  for (const signal of ['SIGINT', 'SIGTERM']) if (!process.listenerCount(signal)) process.once(signal, () => process.exit(1));
  const config = { socketPath: socket, user: 'root', supportBigNumbers: true, bigNumberStrings: true };
  for (let tries = 0; ; tries++) {
    assert(!exited, `Lab mysqld exited. See ${base}/mysql.log`); assert(tries < 600, 'Lab mysqld did not start');
    try { const c = await mysql.createConnection(config); await c.end(); break; } catch { await sleep(200); }
  }
  const admin = await mysql.createConnection(config);
  const [[id]] = await admin.query('SELECT @@datadir AS datadir, @@skip_networking AS isolated, VERSION() AS version');
  assert.equal(id.datadir, `${data}/`); assert.equal(Number(id.isolated), 1);
  await admin.end();
  return {
    name, base, socket, version: id.version, pid: child.pid,
    pool: (limit = 10, extra = {}) => mysql.createPool({ ...config, database: schema, waitForConnections: true, connectionLimit: limit, ...extra }),
    connect: (extra = {}) => mysql.createConnection({ ...config, database: schema, ...extra }),
    async stop() { if (!exited) child.kill('SIGTERM'); await closed; },
    async crash() { child.kill('SIGKILL'); await closed; },
    ready() { writeFileSync(join(base, 'READY'), new Date().toISOString()); },
  };
}

// 11 is the schema the integrated application was delivered with; 19 adds the T02 and T05 proposals.
export async function applyMigrations(server, upTo = 11) {
  const c = await mysql.createConnection({ socketPath: server.socket, user: 'root', multipleStatements: true });
  const folder = join(root, 'database/migrations'), applied = [];
  for (const file of readdirSync(folder).filter(f => /^\d{3}_.*\.sql$/.test(f)).sort()) {
    if (Number(file.slice(0, 3)) > upTo) continue;
    if (applied.length) await c.query(`USE ${schema}`);
    await c.query(readFileSync(join(folder, file), 'utf8').replaceAll('matjari_shared', schema)); applied.push(file);
  }
  await c.end(); return applied;
}
// The API code of an earlier commit, for "before" measurements. Read from Git; the checkout is not touched.
export function sourceAt(commit) {
  if (!commit) return join(root, 'apps/api/src');
  assert.match(commit, /^[0-9a-f]{7,40}$/); openLab(); const base = join(labDir, `source-${commit}`);
  if (!existsSync(base)) {
    mkdirSync(base); execFileSync('tar', ['-x', '-C', base], { input: execFileSync('git', ['-C', root, 'archive', commit, 'apps/api/src', 'apps/api/package.json'], { maxBuffer: 1e8 }) });
    symlinkSync(join(root, 'apps/api/node_modules'), join(base, 'apps/api/node_modules'));
  }
  return join(base, 'apps/api/src');
}
export async function applyFile(server, file) {
  const c = await server.connect({ multipleStatements: true });
  try { await c.query(readFileSync(join(root, file), 'utf8')); } finally { await c.end(); }
}

// A fixed piece of work, timed on this computer now. A laptop on low power can run ten times slower, and
// then every latency is ten times higher, so each evidence file records this value (about 100 at full speed here).
export function cpuCheckMs() {
  const once = () => { const t = performance.now(); let x = 0; for (let i = 0; i < 1e8; i++) x = (x + i) | 0; return x === 0.5 ? 0 : performance.now() - t; };
  return round(Math.min(once(), once(), once()), 1);
}
const cpuAtStart = cpuCheckMs(); let fastest = cpuAtStart;
process.once('uncaughtException', e => { console.error(e); process.exit(e.throttled ? 75 : 1); });
// Watches the fastest core while something runs. When this laptop overheats it drops to 400 MHz for a while.
// An idle or lightly loaded core is slow too, to save power. So only samples with a busy core count, and the fixed piece
// of work above is repeated at the end: a healthy CPU speeds up for it, an overheated one cannot.
export function watchCpu() {
  const files = Array.from({ length: 256 }, (_, i) => `/sys/devices/system/cpu/cpu${i}/cpufreq/scaling_cur_freq`).filter(existsSync), seen = [];
  let last = cpus().map(c => c.times);
  const sample = () => {
    const now = cpus().map(c => c.times), busiest = Math.max(...now.map((t, i) => { const all = Object.keys(t).reduce((n, k) => n + t[k] - last[i][k], 0); return all ? 1 - (t.idle - last[i].idle) / all : 0; })); last = now;
    if (files.length && busiest > 0.7) seen.push(Math.max(...files.map(f => Number(readFileSync(f, 'utf8')) / 1000)));
  };
  const timer = setInterval(sample, 200); timer.unref();
  return () => {
    clearInterval(timer); const check = cpuCheckMs(); fastest = Math.min(fastest, check);
    const slowShare = seen.length ? round(seen.filter(m => m < 1500).length / seen.length, 2) : null;
    return { medianMHz: seen.length ? Math.round(stats(seen).median) : null, checkMs: check, slowShare, throttled: slowShare > 0.1 || check > fastest * 2.5 };
  };
}
// Repeats a measurement that was slowed down by an overheated CPU. The rejected attempts are counted in the result.
export async function steady(measure, attempts = 8) {
  for (let rejected = 0; ; rejected++) {
    const stop = watchCpu(), value = await measure(), cpu = stop();
    if (!cpu.throttled) return { ...value, cpu: { medianMHz: cpu.medianMHz, checkMs: cpu.checkMs, rejected } };
    if (rejected + 1 === attempts) throw Object.assign(new Error(`The CPU stayed throttled during ${attempts} attempts; let the computer cool down`), { throttled: true });
    await sleep(15000);
  }
}
// For runs that cannot be repeated in place: nothing is saved, and run-all.sh starts them again on code 75.
export async function whole(run) {
  const stop = watchCpu(), value = await run(), cpu = stop();
  if (cpu.throttled) { console.error(`CPU throttled (${Math.round((cpu.slowShare ?? 0) * 100)}% of the time, check ${cpu.checkMs} ms): result rejected`); process.exitCode = 75; throw Object.assign(new Error('CPU throttled'), { throttled: true }); }
  return { value, cpu: { medianMHz: cpu.medianMHz, checkMs: cpu.checkMs } };
}
export function saveJson(name, value) {
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(join(evidenceDir, name), JSON.stringify({ ...value, recorded: { at: new Date().toISOString(), cpuCheckMs: { start: cpuAtStart, end: cpuCheckMs() } } }, null, 1) + '\n'); console.log(`Evidence: ${join(evidenceDir, name)}`);
}
export function saveText(name, value) {
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(join(evidenceDir, name), value.endsWith('\n') ? value : value + '\n'); console.log(`Evidence: ${join(evidenceDir, name)}`);
}
export function round(n, digits = 3) { return Number(Number(n).toFixed(digits)); }
export function stats(values) {
  const s = [...values].sort((a, b) => a - b), at = q => s[Math.max(0, Math.ceil(q * s.length) - 1)];
  return { n: s.length, min: round(s[0]), median: round(at(.5)), p95: round(at(.95)), max: round(s.at(-1)) };
}

// The real Express application from apps/api, listening on loopback only.
export async function startApp(db, options = {}) {
  const { createApp } = await import(join(options.source ?? sourceAt(), 'app.js'));
  const secret = 'lab-only-'.repeat(5);
  const app = createApp({ db, jwtSecret: secret, logError: options.logError ?? (() => {}), publicEventsEnabled: options.publicEvents ?? true });
  const server = app.listen(0, '127.0.0.1'); await new Promise(done => server.once('listening', done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const tokens = new Map();
  const token = id => { if (!tokens.has(id)) tokens.set(id, jwt.sign({}, secret, { subject: String(id), expiresIn: '2h', algorithm: 'HS256' })); return tokens.get(id); };
  async function request(path, { user, method = 'GET', body, key } = {}) {
    const res = await fetch(base + path, { method, headers: { ...(user && { authorization: `Bearer ${token(user)}` }),
      ...(body && { 'content-type': 'application/json' }), ...(key && { 'idempotency-key': key }) }, ...(body && { body: JSON.stringify(body) }) });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  }
  return { request, close: () => new Promise(done => { server.closeAllConnections(); server.close(done); }) };
}

// Rows read by the storage engine for one statement. ROWS_EXAMINED misses rows read inside a CTE.
export async function rowsRead(conn, sql, params) {
  const read = async () => Object.fromEntries((await conn.query("SHOW SESSION STATUS LIKE 'Handler_read%'"))[0].map(r => [r.Variable_name, Number(r.Value)]));
  const total = o => Object.values(o).reduce((a, b) => a + b, 0), own = async () => { const a = total(await read()); return total(await read()) - a; };
  const idle = await own(), before = total(await read()); await conn.execute(sql, params).catch(e => { if (e.code !== 'ER_QUERY_TIMEOUT') throw e; }); return total(await read()) - before - idle;
}
