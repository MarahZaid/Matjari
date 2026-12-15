#!/usr/bin/env node
// Linux/WSL only. The runner owns one fresh, socket-only MySQL instance.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, rmdir, statfs, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '../..');
const schema = 'matjari_feature4_bench';
const tables = [
  'tenants', 'users', 'tenant_memberships', 'stores', 'categories', 'products',
  'inventory', 'inventory_movements', 'customers', 'customer_addresses', 'carts',
  'cart_items', 'orders', 'order_items', 'payments', 'events', 'audit_logs'
];
const digest = '15e4d86d70de9c5242f141298b4e654dc8c7e4d5a9951c3887bf858bc9c3941f';

async function definitions() {
  const source = await readFile(join(root, 'database/migrations/001_create_matjari.sql'));
  // Only this reviewed file can enter the narrow extractor. Never run the source.
  assert.equal(createHash('sha256').update(source).digest('hex'), digest,
    'Migration 001 changed. Review its contents before updating the fingerprint.');
  const matches = [...source.toString().matchAll(/^CREATE TABLE ([a-z_]+) \(\n[^;]+?^\) ENGINE=InnoDB;$/gm)];
  assert.deepEqual(matches.map(match => match[1]), tables);
  return matches.map(([statement, table]) => {
    const sql = statement.slice(0, -1);
    assert(!/[.;#]|--|\/\*|\b(?:USE|DATABASE|ALTER|DROP|INSERT|UPDATE|TRUNCATE)\b(?! CURRENT_TIMESTAMP)/i.test(sql));
    return { table, sql };
  });
}

function declaredIndexes(sql) {
  // Match only declaration boundaries, never the KEY inside FOREIGN KEY.
  const pattern = /(?:^|,)\s*(PRIMARY KEY|UNIQUE KEY|KEY)(?:\s+([a-z_]+))?\s*\(\s*([a-z_]+(?:\s*,\s*[a-z_]+)*)\s*\)/g;
  return Array.from(sql.matchAll(pattern), ([, type, name, columns]) => ({
    index: name ?? 'PRIMARY',
    cols: columns.split(',').map(column => column.trim()).join(','),
    nonUnique: Number(type === 'KEY')
  }));
}

async function testParser() {
  const ddl = await definitions();
  const membership = ddl.find(row => row.table === 'tenant_memberships');
  assert.deepEqual(declaredIndexes(membership.sql), [
    { index: 'PRIMARY', cols: 'tenant_id,user_id', nonUnique: 0 },
    { index: 'ix_memberships_user', cols: 'user_id', nonUnique: 1 }
  ]);
  assert.deepEqual(declaredIndexes('KEY ix_pair (user_id,  tenant_id), UNIQUE KEY uq_pair (tenant_id, user_id)'), [
    { index: 'ix_pair', cols: 'user_id,tenant_id', nonUnique: 1 },
    { index: 'uq_pair', cols: 'tenant_id,user_id', nonUnique: 0 }
  ]);
  assert.deepEqual(declaredIndexes('CONSTRAINT fk_user FOREIGN KEY (user_id) REFERENCES users(id)'), []);
  const indexes = ddl.flatMap(({ sql }) => declaredIndexes(sql));
  assert.equal(indexes.length, 50);
  assert.equal(indexes.filter(row => row.index === 'PRIMARY').length, tables.length);
  console.log('PASS: composite keys, column order, uniqueness, foreign key exclusion and 50 indexes across 17 tables.');
}

async function verifySchema(conn, ddl) {
  const metadata = async (sql) => (await conn.execute(sql, [schema]))[0];
  const actual = await metadata(
    'SELECT TABLE_NAME AS name, ENGINE AS engine FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?');
  assert.deepEqual(actual.map(row => row.name).sort(), [...tables].sort());
  assert(actual.every(row => row.engine === 'InnoDB'), 'Expected only InnoDB tables');

  // Compare each declared key including uniqueness and column order. InnoDB
  // can also supply implicit supporting indexes for foreign keys.
  const indexes = await metadata(`
    SELECT TABLE_NAME AS tbl, INDEX_NAME AS idx, NON_UNIQUE AS nonUnique,
           GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
    FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ?
    GROUP BY TABLE_NAME, INDEX_NAME, NON_UNIQUE`);
  const checks = await metadata(`
    SELECT TABLE_NAME AS tbl, CONSTRAINT_NAME AS name FROM information_schema.TABLE_CONSTRAINTS
    WHERE TABLE_SCHEMA = ? AND CONSTRAINT_TYPE = 'CHECK' AND ENFORCED = 'YES'`);
  const foreign = await metadata(`
    SELECT k.TABLE_NAME AS tbl, k.CONSTRAINT_NAME AS name, k.REFERENCED_TABLE_NAME AS parentTable,
           GROUP_CONCAT(k.COLUMN_NAME ORDER BY k.ORDINAL_POSITION) AS cols,
           GROUP_CONCAT(k.REFERENCED_COLUMN_NAME ORDER BY k.ORDINAL_POSITION) AS parentCols,
           r.DELETE_RULE AS onDelete
    FROM information_schema.KEY_COLUMN_USAGE k
    JOIN information_schema.REFERENTIAL_CONSTRAINTS r
      ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
     AND r.TABLE_NAME = k.TABLE_NAME
    WHERE k.TABLE_SCHEMA = ? AND k.REFERENCED_TABLE_SCHEMA = k.TABLE_SCHEMA
    GROUP BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.REFERENCED_TABLE_NAME, r.DELETE_RULE`);

  let keyCount = 0, fkCount = 0, checkCount = 0;
  for (const { table, sql } of ddl) {
    for (const { index, cols, nonUnique } of declaredIndexes(sql)) {
      assert(indexes.some(row => row.tbl === table && row.idx === index && row.cols === cols &&
        Number(row.nonUnique) === nonUnique), `Index mismatch: ${table}.${index}`);
      keyCount++;
    }
    for (const [, name] of sql.matchAll(/CONSTRAINT ([a-z_]+) CHECK /g)) {
      assert(checks.some(row => row.tbl === table && row.name === name), `Missing enforced check: ${name}`);
      checkCount++;
    }
    const pattern = /CONSTRAINT ([a-z_]+) FOREIGN KEY \(([a-z_,]+)\)\s+REFERENCES ([a-z_]+)\(([a-z_,]+)\) ON DELETE (RESTRICT|CASCADE|SET NULL)/g;
    for (const [, name, cols, parent, parentCols, rule] of sql.matchAll(pattern)) {
      assert(foreign.some(row => row.tbl === table && row.name === name && row.cols === cols &&
        row.parentTable === parent && row.parentCols === parentCols && row.onDelete === rule),
      `Foreign key mismatch: ${name}`);
      fkCount++;
    }
    const [rows] = await conn.query(`SELECT 1 FROM ${table} LIMIT 1`);
    assert.equal(rows.length, 0, `Unexpected data in ${table}`);
  }
  assert.equal(checkCount, checks.length);
  assert.equal(fkCount, foreign.length);
  assert.equal(keyCount, ddl.reduce((n, { sql }) => n + sql.match(/(?<!FOREIGN )\bKEY\b/g).length, 0));
  console.log(`Verified ${tables.length} empty InnoDB tables, ${keyCount} declared indexes, ${fkCount} foreign keys and ${checkCount} enforced checks.`);
}

async function initializeSchema(conn, paths, ddl, interrupt) {
  const [[server]] = await conn.query(`
    SELECT DATABASE() AS db, VERSION() AS version, @@datadir AS dataDir, @@socket AS socketPath,
      @@pid_file AS pidFile, @@skip_networking AS isolated, @@performance_schema AS instrumented,
      @@foreign_key_checks AS fk, @@innodb_buffer_pool_size AS bufferBytes,
      @@transaction_isolation AS isolationLevel, @@innodb_flush_log_at_trx_commit AS flushMode`);
  assert.equal(server.db, null);
  assert.equal(resolve(server.dataDir), paths.data);
  assert.equal(server.socketPath, paths.socket);
  assert.equal(server.pidFile, paths.pid);
  assert.equal(Number(server.isolated), 1);
  assert.equal(Number(server.instrumented), 1);
  assert.equal(Number(server.fk), 1);
  const [plugins] = await conn.query(
    "SELECT 1 FROM information_schema.PLUGINS WHERE PLUGIN_NAME = 'mysqlx' AND PLUGIN_STATUS = 'ACTIVE'");
  assert.equal(plugins.length, 0, 'MySQL X Protocol is active');
  const [instruments] = await conn.query('SELECT 1 FROM performance_schema.setup_instruments LIMIT 1');
  assert.equal(instruments.length, 1, 'Performance Schema instrumentation unavailable');
  console.log('Verified private socket, disabled networking and Performance Schema.', server);
  interrupt();
  assert.equal(schema, 'matjari_feature4_bench');
  await conn.query(`CREATE DATABASE ${schema} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
  await conn.query(`USE ${schema}`);
  const [[selected]] = await conn.query('SELECT DATABASE() AS db');
  assert.equal(selected.db, 'matjari_feature4_bench');
  for (const { sql } of ddl) {
    interrupt();
    await conn.query(sql);
  }
  await verifySchema(conn, ddl);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--test-parser') return testParser();
  assert(args.length === 1 && ['--check', '--hold'].includes(args[0]), 'Usage: --test-parser, --check or --hold');
  const mysql = createRequire(join(root, 'apps/api/package.json'))('mysql2/promise');
  const hold = args[0] === '--hold';
  assert(!hold || process.stdin.isTTY, '--hold requires an interactive terminal');
  assert(process.platform === 'linux' && process.getuid() !== 0, 'Run as a non-root Linux/WSL user');
  const ddl = await definitions();
  const disk = await statfs('/tmp');
  assert(disk.bavail * disk.bsize >= 1024 ** 3, 'Need at least 1 GiB free in /tmp');
  process.umask(0o077);
  const dir = await mkdtemp('/tmp/matjari-feature4-');
  const paths = { data: join(dir, 'data'), socket: join(dir, 'mysql.sock'), pid: join(dir, 'mysql.pid') };
  const original = await lstat(dir);
  console.log('Private workspace:', dir);
  async function verifyDirectory() {
    const current = await lstat(dir);
    assert(current.isDirectory() && current.uid === process.getuid() && (current.mode & 0o077) === 0 &&
      current.dev === original.dev && current.ino === original.ino && await realpath(dir) === dir,
    'Private directory identity changed');
  }

  let stopping = false;
  const stop = () => { stopping = true; };
  function interrupt() {
    if (stopping) throw new Error('Startup interrupted');
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, stop);
  let child, exited, conn, dataIdentity;
  const launch = (initializing) => {
    const options = [
      '--no-defaults', '--skip-networking', '--mysqlx=OFF', '--performance-schema=ON',
      '--innodb-buffer-pool-size=128M', '--innodb-buffer-pool-load-at-startup=OFF',
      '--innodb-buffer-pool-dump-at-shutdown=OFF', '--secure-file-priv=NULL', '--local-infile=OFF',
      `--datadir=${paths.data}`, `--socket=${paths.socket}`, `--pid-file=${paths.pid}`,
      `--tmpdir=${dir}`, `--log-error=${dir}/${initializing ? 'init' : 'server'}.log`
    ];
    if (initializing) options.push('--initialize-insecure');
    child = spawn('/usr/sbin/mysqld', options, {
      cwd: dir, detached: true, stdio: ['ignore', 'ignore', 'inherit'],
      env: { HOME: dir, PATH: '/usr/bin:/bin', LANG: 'C' }
    });
    exited = new Promise(resolveExit => {
      child.once('error', error => { if (!child.pid) resolveExit({ error }); });
      child.once('exit', (code, signal) => resolveExit({ code, signal }));
    });
  };
  const alive = () => child?.pid && child.exitCode === null && child.signalCode === null;
  async function waitForExit(ms) {
    let timer;
    try {
      return await Promise.race([exited, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out waiting for private mysqld')), ms);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  let success = false;
  try {
    await verifyDirectory();
    await mkdir(paths.data, { mode: 0o700 });
    dataIdentity = await lstat(paths.data);
    interrupt();
    launch(true);
    const init = await waitForExit(90000);
    if (init.error) throw init.error;
    assert.equal(init.code, 0, 'Private data initialization failed');
    interrupt();
    await verifyDirectory();
    launch(false);
    for (let attempt = 0; attempt < 300; attempt++) {
      interrupt();
      assert(alive(), 'Private mysqld failed to start');
      try {
        const socket = await lstat(paths.socket);
        assert(socket.isSocket() && socket.uid === process.getuid(), 'Unexpected socket');
        assert((await lstat(paths.pid)).isFile(), 'Unexpected PID file');
        const pid = (await readFile(paths.pid, 'utf8')).trim();
        if (!pid) { await delay(100); continue; }
        assert.equal(pid, String(child.pid), 'Unexpected mysqld PID');
        await verifyDirectory();
        assert(alive(), 'Private mysqld exited');
        conn = await mysql.createConnection({
          socketPath: paths.socket, user: 'root', multipleStatements: false, connectTimeout: 2000
        });
        break;
      } catch (error) {
        if (!['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error;
        await delay(100);
      }
    }
    assert(conn, 'Private socket startup timeout');
    await initializeSchema(conn, paths, ddl, interrupt);
    interrupt();
    if (hold) {
      console.log(`Holding ${schema} on ${paths.socket}. Press Enter or Ctrl+C to finish.`);
      process.stdin.once('data', stop);
      process.stdin.once('end', stop);
      process.stdin.resume();
      while (!stopping && alive()) await delay(150);
      process.stdin.pause();
      assert(alive(), 'Private server exited during hold');
    }
    success = true;
  } finally {
    try {
      conn?.destroy();
      if (alive()) {
        // Signal only our live child handle. Never use a PID read from disk.
        assert(child.kill('SIGTERM'), 'Could not signal private server');
        const result = await waitForExit(30000);
        assert.equal(result.code, 0, 'Private mysqld did not shut down cleanly');
      } else if (success) {
        throw new Error('Unexpected server exit before shutdown');
      }
      await verifyDirectory();
      const logs = ['init.log', 'server.log'];
      const contents = await readdir(dir);
      assert(contents.every(name => name === 'data' || logs.includes(name)),
        'Unexpected workspace files after shutdown. Leaving the directory intact.');
      if (dataIdentity) {
        const current = await lstat(paths.data);
        assert(current.isDirectory() && current.dev === dataIdentity.dev && current.ino === dataIdentity.ino &&
          current.uid === process.getuid(), 'Data directory identity changed');
        await rm(paths.data, { recursive: true });
      }
      if (success) {
        // Keep the small startup logs recoverable through the final rmdir.
        const saved = new Map();
        for (const name of logs.filter(name => contents.includes(name))) {
          const file = join(dir, name);
          assert((await lstat(file)).isFile(), 'Unexpected log type');
          saved.set(file, await readFile(file));
        }
        try {
          for (const file of saved.keys()) await rm(file);
          await rmdir(dir);
        } catch (error) {
          await verifyDirectory();
          for (const [file, bytes] of saved) {
            await writeFile(file, bytes, { flag: 'wx' }).catch(err => {
              if (err.code !== 'EEXIST') throw err;
            });
          }
          throw error;
        }
        console.log('Private instance stopped and workspace removed.');
      } else {
        console.error('Setup failed. Diagnostic directory retained:', dir);
      }
    } catch (error) {
      console.error('Cleanup incomplete. Inspect the private workspace:', dir);
      child?.unref();
      throw error;
    } finally {
      for (const signal of signals) process.off(signal, stop);
    }
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
