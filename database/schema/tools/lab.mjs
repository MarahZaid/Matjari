// Disposable MySQL servers. Both run without any network and are removed afterwards.
// Nothing here reads .env or accepts a host name, so the shared database cannot be reached.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

const wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const flags = ['--batch', '--raw', '--skip-column-names', '--default-character-set=utf8mb4', '--user=root', '--protocol=SOCKET'];
const cleanups = new Set();
process.on('exit', () => { for (const clean of cleanups) clean(); });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));

function engine(name, command, prefix, stop, extra = {}) {
  const attempt = (sql, database, options = []) => {
    const result = spawnSync(command, [...prefix, ...flags, ...options, ...(database ? [database] : [])],
      { input: sql, encoding: 'utf8', maxBuffer: 1 << 28 });
    if (result.error) throw result.error;
    return { ok: result.status === 0, out: result.stdout, error: result.stderr.trim() };
  };
  const run = (sql, database) => {
    const result = attempt(sql, database);
    if (!result.ok) throw new Error(`${name}: ${result.error}`);
    return result.out;
  };
  let stopped = false;
  const once = () => { if (!stopped) { stopped = true; cleanups.delete(once); stop(); } };
  cleanups.add(once);
  return { name, run, attempt, stop: once, ...extra,
    rows: (sql, database) => run(sql, database).split('\n').filter(Boolean).map(line => JSON.parse(line)) };
}

function ready(server, alive) {
  for (let tries = 0; tries < 600; tries++) {
    assert(alive(), `${server.name}: the server stopped during start`);
    if (server.attempt('SELECT 1').ok) return server;
    wait(200);
  }
  throw new Error(`${server.name}: the server did not start`);
}

// The MySQL server installed on this computer, started as a second, private process.
export function startLocal() {
  const lab = mkdtempSync('/tmp/matjari-final.'); // name expected by verify-final-backend.mjs (--api)
  chmodSync(lab, 0o700);
  const data = join(lab, 'data'), socket = join(lab, 'mysql.sock'), log = join(lab, 'mysql.log');
  mkdirSync(data, { mode: 0o700 });
  const mysqld = process.env.MYSQLD ?? (existsSync('/usr/sbin/mysqld') ? '/usr/sbin/mysqld' : 'mysqld');
  execFileSync(mysqld, ['--no-defaults', '--initialize-insecure', `--datadir=${data}`, `--log-error=${log}`]);
  const out = openSync(log, 'a');
  const child = spawn(mysqld, ['--no-defaults', `--datadir=${data}`, `--socket=${socket}`, `--pid-file=${join(lab, 'mysql.pid')}`,
    `--log-error=${log}`, '--skip-networking', '--mysqlx=OFF', '--innodb-buffer-pool-size=128M'], { stdio: ['ignore', out, out] });
  const alive = () => { try { process.kill(child.pid, 0); return !/Aborting|Shutdown complete/.test(readFileSync(log, 'utf8')); } catch { return false; } };
  const server = engine('local', 'mysql', ['--no-defaults', `--socket=${socket}`], () => {
    try { process.kill(child.pid, 'SIGTERM'); } catch { /* already gone */ }
    for (let i = 0; i < 150 && !/Shutdown complete/.test(readFileSync(log, 'utf8')); i++) wait(100);
    rmSync(lab, { recursive: true, force: true });
  }, { lab });
  ready(server, alive);
  assert.equal(server.run('SELECT CONCAT(@@skip_networking, @@datadir)').trim(), `1${data}/`, 'Unexpected server');
  server.version = server.run('SELECT VERSION()').trim();
  return server;
}

// A container of the version used by the shared server. The image is never downloaded by this script.
// Returns a function that waits for it, so that both servers can start at the same time.
export function startContainer(image) {
  const name = `matjari-schema-${randomBytes(4).toString('hex')}`;
  execFileSync('podman', ['run', '--detach', '--rm', '--pull=never', '--network=none', '--name', name,
    '--env', 'MYSQL_ALLOW_EMPTY_PASSWORD=yes', image, '--mysqlx=OFF'], { stdio: ['ignore', 'ignore', 'inherit'] });
  const server = engine('container', 'podman', ['exec', '--interactive', name, 'mysql', '--no-defaults', '--socket=/var/run/mysqld/mysqld.sock'],
    () => { spawnSync('podman', ['rm', '--force', '--volumes', name], { stdio: 'ignore' }); });
  return () => {
    // The image first runs a temporary server (port 0) to set itself up; wait for the real one.
    for (let tries = 0; ; tries++) {
      const logs = spawnSync('podman', ['logs', name], { encoding: 'utf8' });
      if (/ready for connections.*port: 3306/.test(logs.stdout + logs.stderr)) break;
      assert(logs.status === 0 && tries < 600, 'The container did not start');
      wait(300);
    }
    ready(server, () => true);
    server.version = server.run('SELECT VERSION()').trim();
    return server;
  };
}
