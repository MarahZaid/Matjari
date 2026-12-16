// T03 pilot. Only feature4-environment.mjs creates MySQL processes and connections.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, rmdir, statfs, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { batches } from '../generators/feature4-data.mjs';

export const pilotCounts = Object.freeze({
  tenants: 10, stores: 50, users: 1000, customers: 1000,
  customer_addresses: 2000, orders: 5000, events: 10000
});
const config = Object.freeze({ ...pilotCounts, seed: 42, batchSize: 500 });
const schema = 'matjari_feature4_bench';
const tables = Object.keys(pilotCounts);
const limits = { rows: 19060, bytes: 100 * 1024 ** 2, free: 2 * 1024 ** 3,
  generationMs: 60000, loadMs: 120000, totalMs: 600000 };
const sha = () => createHash('sha256');
const now = () => performance.now();

const escapes = { '\\': '\\', '\t': 't', '\n': 'n', '\r': 'r', '\0': '0', '\x1a': 'Z' };
const unescape = Object.fromEntries(Object.entries(escapes).map(([key, value]) => [value, key]));

export function encodeRow(values) {
  return values.map(value => {
    if (value === null) return '\\N';
    assert(['string', 'number'].includes(typeof value), 'Unsupported TSV value');
    return String(value).replace(/[\\\t\n\r\0\x1a]/g, char => '\\' + escapes[char]);
  }).join('\t') + '\n';
}

export function decodeRow(line, width) {
  const values = line.split('\t');
  assert.equal(values.length, width, 'Unexpected TSV width');
  return values.map(value => value === '\\N' ? null : value.replace(/\\(.|$)/g, (_, char) => {
    assert(Object.hasOwn(unescape, char), 'Invalid TSV escape');
    return unescape[char];
  }));
}

export function checkLimits(rows, bytes, freeBytes, elapsedMs) {
  assert(rows <= limits.rows, 'Pilot row limit exceeded');
  assert(bytes <= limits.bytes, 'Pilot file size limit exceeded');
  assert(freeBytes >= limits.free, 'Need at least 2 GiB free on the temporary filesystem');
  assert(elapsedMs < limits.totalMs, 'Pilot deadline reached');
}

async function freeSpace() {
  const disk = await statfs('/tmp');
  return disk.bavail * disk.bsize;
}

export function inputPath(directory, table) {
  assert(/^\/tmp\/matjari-f4-import-[A-Za-z0-9]{6}$/.test(directory), 'Unexpected import directory');
  assert(tables.includes(table), 'Unexpected pilot table');
  return join(directory, table + '.tsv');
}

export function* pilotChunks() {
  let total = 0;
  for (const batch of batches(config)) {
    assert(tables.includes(batch.table) && batch.rows.length <= config.batchSize);
    total += batch.rows.length;
    assert(total <= limits.rows, 'Pilot row limit exceeded');
    yield batch;
  }
  assert.equal(total, limits.rows);
}

async function generate(directory, tools, check, queries) {
  const expected = { statuses: new Map(), types: new Map(), sales: new Map() };
  const files = {};
  const start = now();
  let bytes = 0, total = 0;
  function deadline() {
    check();
    assert(now() - start < limits.generationMs, 'Generation deadline reached');
  }
  for (const { table, rows } of pilotChunks()) {
    deadline();
    const fields = tools.fixtureFields(table, rows);
    const chunk = rows.map(row => encodeRow(fields.map(field => row[field]))).join('');
    const size = Buffer.byteLength(chunk);
    bytes += size;
    total += rows.length;
    assert(bytes <= limits.bytes, 'Pilot file size limit exceeded');
    const file = files[table] ??= { fields, rows: 0, bytes: 0, hash: sha() };
    assert.deepEqual(fields, file.fields);
    assert(file.rows + rows.length <= pilotCounts[table]);
    const path = inputPath(directory, table);
    const flag = constants.O_WRONLY | constants.O_NOFOLLOW |
      (file.rows ? constants.O_APPEND : constants.O_CREAT | constants.O_EXCL);
    await writeFile(path, chunk, { flag, mode: 0o600 });
    file.hash.update(chunk);
    file.bytes += size;
    file.rows += rows.length;
    tools.recordAggregates(expected, table, rows);
    queries?.observe(table, rows);
  }
  for (const table of tables) {
    const file = files[table];
    assert.equal(file.rows, pilotCounts[table]);
    file.sha256 = file.hash.digest('hex');
    delete file.hash;
    await chmod(inputPath(directory, table), 0o400);
  }
  deadline();
  return { files, expected, bytes, total, generationMs: now() - start };
}

export async function verifyDigest(chunks, expected, check) {
  const hash = sha();
  for await (const chunk of chunks) {
    check();
    hash.update(chunk);
  }
  assert.equal(hash.digest('hex'), expected, 'TSV checksum mismatch');
}

async function verifyFiles(directory, files, check) {
  assert.deepEqual((await readdir(directory)).sort(), tables.map(t => t + '.tsv').sort());
  for (const table of tables) {
    const path = inputPath(directory, table);
    const stat = await lstat(path);
    assert(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid() &&
      (stat.mode & 0o777) === 0o400 && stat.size === files[table].bytes && await realpath(path) === path,
    'Unsafe or modified pilot file');
    await verifyDigest(createReadStream(path), files[table].sha256, check);
  }
}

export async function* readBatches(stream, width) {
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    let rows = [];
    for await (const line of lines) {
      rows.push(decodeRow(line, width));
      if (rows.length === config.batchSize) {
        yield rows;
        rows = [];
      }
    }
    if (rows.length) yield rows;
  } finally {
    lines.close();
    stream.destroy();
  }
}

// Only fixed paths and the runner's reviewed column lists reach these SQL templates.
export function loadSql(method, directory, table, fields, size) {
  const path = inputPath(directory, table);
  assert(fields.length && fields.every(name => /^[a-z_][a-z_0-9]*$/.test(name)));
  const target = schema + '.' + table;
  const columns = '(' + fields.join(',') + ')';
  if (method === 'insert') {
    assert(Number.isInteger(size) && size > 0 && size <= config.batchSize);
    const tuple = '(' + fields.map(() => '?').join(',') + ')';
    return 'INSERT INTO ' + target + ' ' + columns + ' VALUES ' + Array(size).fill(tuple).join(',');
  }
  assert.equal(method, 'infile');
  return `LOAD DATA INFILE '${path}' INTO TABLE ${target}
    CHARACTER SET utf8mb4 FIELDS TERMINATED BY '\\t' ESCAPED BY '\\\\'
    LINES TERMINATED BY '\\n' ${columns}`;
}

async function loadTable(conn, method, directory, table, file, check) {
  const path = inputPath(directory, table);
  let rows = 0, warnings = 0, statements = 0;
  function record(result, expected) {
    warnings += result.warningStatus;
    assert.equal(warnings, 0, 'MySQL load warning in ' + table);
    assert.equal(result.affectedRows, expected, 'Unexpected affected rows in ' + table);
    rows += result.affectedRows;
    statements++;
  }
  const started = now();
  await conn.beginTransaction();
  try {
    if (method === 'insert') {
      const stream = createReadStream(path, { encoding: 'utf8' });
      for await (const batch of readBatches(stream, file.fields.length)) {
        check();
        const sql = loadSql(method, directory, table, file.fields, batch.length);
        const [result] = await conn.execute(sql, batch.flat());
        record(result, batch.length);
      }
    } else {
      const sql = loadSql(method, directory, table, file.fields);
      const [result] = await conn.query(sql);
      record(result, file.rows);
    }
    assert.equal(rows, file.rows);
    check();
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  }
  const elapsedMs = now() - started;
  return { rows, warnings, statements, elapsedMs, rowsPerSecond: rows * 1000 / elapsedMs };
}

export function verifyImportSetting(value, directory) {
  if (directory === null) {
    // MySQL 8.0.46 can report the disabled setting as literal text.
    assert(value === null || value === 'NULL', 'Server-side imports must be disabled');
  } else {
    assert.equal(resolve(value), directory);
  }
}

async function readSettings(conn, directory) {
  const [[settings]] = await conn.query(`
    SELECT DATABASE() AS db, VERSION() AS version, @@sql_mode AS sqlMode,
      @@secure_file_priv AS importDir, @@local_infile AS localInfile,
      @@foreign_key_checks AS fk, @@unique_checks AS uniqueChecks,
      @@transaction_isolation AS isolationLevel, @@innodb_buffer_pool_size AS bufferBytes,
      @@innodb_flush_log_at_trx_commit AS flushMode, @@sync_binlog AS syncBinlog,
      @@log_bin AS binaryLog, @@character_set_database AS charset, @@collation_database AS collationName,
      @@skip_networking AS isolated, @@performance_schema AS instrumented`);
  assert.equal(settings.db, schema);
  verifyImportSetting(settings.importDir, directory);
  assert.equal(Number(settings.localInfile), 0);
  for (const name of ['fk', 'uniqueChecks', 'isolated', 'instrumented']) assert.equal(Number(settings[name]), 1);
  assert(!settings.sqlMode.split(',').includes('NO_BACKSLASH_ESCAPES'), 'Unsupported TSV escape mode');
  assert(/\bSTRICT_(ALL|TRANS)_TABLES\b/.test(settings.sqlMode), 'Strict SQL mode required');
  return settings;
}

// Read back only generated columns. The driver returns DATETIME(3) and DECIMAL as strings.
async function verifyContent(conn, files, check) {
  const hashes = {};
  for (const table of tables) {
    const { fields, rows, sha256 } = files[table];
    const hash = sha();
    let last = 0;
    while (last < rows) {
      check();
      const [page] = await conn.query(
        `SELECT ${fields.join(',')} FROM ${schema}.${table} WHERE id > ? ORDER BY id LIMIT 500`, [last]);
      assert(page.length > 0, 'Missing output rows');
      for (const row of page) {
        assert.equal(Number(row.id), ++last);
        hash.update(encodeRow(fields.map(field => row[field])));
      }
    }
    hashes[table] = hash.digest('hex');
    assert.equal(hashes[table], sha256, 'Loaded data mismatch: ' + table);
  }
  return hashes;
}

async function storage(conn, counts) {
  await conn.query('SET SESSION information_schema_stats_expiry = 0');
  const [analysis] = await conn.query('ANALYZE TABLE ' + tables.join(','));
  assert.equal(analysis.length, tables.length);
  assert(analysis.every(row => row.Msg_type === 'status' && row.Msg_text === 'OK'), 'Statistics refresh failed');
  const [sizes] = await conn.execute(
    'SELECT TABLE_NAME AS tbl, DATA_LENGTH AS dataBytes, INDEX_LENGTH AS indexBytes FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?',
    [schema]);
  return Object.fromEntries(tables.map(table => {
    const size = sizes.find(row => row.tbl === table);
    assert(size && size.dataBytes != null && size.indexBytes != null);
    const dataBytes = Number(size.dataBytes), indexBytes = Number(size.indexBytes);
    return [table, { dataBytes, indexBytes, bytesPerRow: (dataBytes + indexBytes) / counts[table] }];
  }));
}

async function measure(conn, method, directory, dataset, tools, settings, interrupt) {
  const { files, total, bytes, expected } = dataset;
  const loads = {};
  const freeBefore = await freeSpace();
  checkLimits(total, bytes, freeBefore, 0);
  interrupt();
  const started = now();
  const check = () => {
    interrupt();
    assert(now() - started < limits.loadMs, 'Loading deadline reached');
  };
  await timed(conn, limits.loadMs, async () => {
    for (const table of tables) {
      check();
      loads[table] = await loadTable(conn, method, directory, table, files[table], check);
    }
    check();
  });
  const elapsedMs = now() - started;
  const counts = await tools.verifyCounts(conn, pilotCounts);
  await tools.verifyData(conn, expected);
  const contentSHA256 = await verifyContent(conn, files, interrupt);
  const sizes = await storage(conn, counts);
  const warnings = Object.values(loads).reduce((sum, load) => sum + load.warnings, 0);
  return { method, settings, freeBefore, elapsedMs, rowsPerSecond: total * 1000 / elapsedMs,
    loads, warnings, counts, contentSHA256, storage: sizes, integrityVerified: true };
}

// Bound in-flight SQL as well as checking time between batches. The environment
// owns this socket and will stop the child even if a request stops responding.
async function timed(conn, remaining, operation) {
  assert(remaining > 0, 'Pilot deadline reached');
  let timer;
  try {
    return await Promise.race([operation(), new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('Pilot operation exceeded its time limit'));
        conn.destroy();
      }, remaining);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function saveEvidence(report, kind) {
  const base = resolve(import.meta.dirname, '../../docs/db102/feature4');
  assert.equal(await realpath(base), base);
  const output = join(base, 'evidence');
  await mkdir(output, { recursive: true, mode: 0o700 });
  assert.equal(await realpath(output), output);
  const file = join(output, kind + '-pilot-' + randomUUID() + '.json');
  await writeFile(file, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log('Verified ' + kind + ' pilot evidence:', file);
}

// The instance promise includes shutdown and directory removal. A cleanup
// rejection must stop the sequence before another server can start.
export async function runSequentially(jobs, run) {
  for (const job of jobs) await run(job);
}

export async function runPilot(tools, queries, indexes) {
  const { transactions, concurrency } = tools;
  assert(!concurrency || (queries && !indexes && !transactions));
  assert(!transactions || (queries && !indexes), 'Transactions require the isolated INSERT path');
  assert(!indexes || queries, 'Index measurements require the T01 workload');
  const start = now();
  let interrupted = false;
  const stop = () => { interrupted = true; };
  const check = () => {
    assert(!interrupted, 'Pilot interrupted');
    assert(now() - start < limits.totalMs, 'Pilot deadline reached');
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const report = { started: new Date().toISOString(), node: process.version, schema,
    migrationSHA256: tools.digest, config, limits, runs: [] };
  checkLimits(0, 0, await freeSpace(), 0);
  process.umask(0o077);
  const directory = await mkdtemp('/tmp/matjari-f4-import-');
  const original = await lstat(directory);
  console.log('Private pilot input:', directory);
  async function verifyDirectory() {
    const stat = await lstat(directory);
    assert(stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0 &&
      stat.dev === original.dev && stat.ino === original.ino && await realpath(directory) === directory,
    'Pilot directory identity changed');
  }
  for (const signal of signals) process.on(signal, stop);
  try {
    await verifyDirectory();
    const dataset = await generate(directory, tools, check, queries);
    const { expected, ...manifest } = dataset;
    report.dataset = manifest;
    report.aggregates = {
      statuses: Object.fromEntries(expected.statuses), eventTypes: Object.fromEntries(expected.types),
      salesCents: Object.fromEntries([...expected.sales].map(([currency, value]) => [currency, String(value)]))
    };
    if (queries) await queries.verifyDataset(report);
    if (indexes) await indexes.verifyReference(report);
    const jobs = indexes ? indexes.ids : queries ? ['insert'] : ['insert', 'infile'];
    await runSequentially(jobs, async job => {
      const method = indexes ? 'insert' : job;
      checkLimits(dataset.total, dataset.bytes, await freeSpace(), now() - start);
      check();
      let result;
      await tools.runInstance({
        directory, verifyDirectory, check,
        guard: (conn, work) => timed(conn, limits.totalMs - (now() - start), work),
        async measure(conn, interrupt, openPeer) {
          const settings = await readSettings(conn, queries ? null : directory);
          if (report.runs.length) assert.deepEqual(settings, report.runs[0].settings, 'Different server settings');
          await verifyDirectory();
          await verifyFiles(directory, dataset.files, interrupt);
          const experiment = indexes && await indexes.prepare(conn, job, settings);
          result = await measure(conn, method, directory, dataset, tools, settings, interrupt);
          if (transactions || concurrency) {
            if (concurrency) {
              result.concurrency = await concurrency(conn, openPeer, interrupt);
            } else {
              const { peer, paths } = await openPeer();
              result.transactions = await transactions(conn, peer, paths, interrupt);
            }
            await tools.verifyCounts(conn, pilotCounts);
            await tools.verifyData(conn, expected);
            result.restoredSHA256 = await verifyContent(conn, dataset.files, interrupt);
          } else if (indexes) {
            result.experiment = experiment;
            result.queries = await queries.measure(conn, interrupt);
            indexes.verifyResults(result.queries);
            result.updates = await indexes.updates(conn, interrupt);
            await tools.verifyCounts(conn, pilotCounts);
            result.restoredSHA256 = await verifyContent(conn, dataset.files, interrupt);
          } else if (queries) report.baseline = await queries.measure(conn, interrupt);
          await verifyDirectory();
          await verifyFiles(directory, dataset.files, interrupt);
        }
      });
      assert(result?.integrityVerified);
      report.runs.push({ ...result, serverCleanedUp: true });
      console.log(job, result.elapsedMs.toFixed(2), 'ms,', result.rowsPerSecond.toFixed(1), 'rows/s');
    });
    if (indexes) report.comparisons = indexes.compare(report.runs);
    if (!queries) report.speedup = report.runs[0].elapsedMs / report.runs[1].elapsedMs;
  } finally {
    try {
      await verifyDirectory();
      const names = await readdir(directory);
      assert(names.every(name => tables.some(table => name === table + '.tsv')), 'Unexpected file in pilot directory');
      for (const name of names) {
        const file = join(directory, name);
        const stat = await lstat(file);
        assert(stat.isFile() && stat.uid === process.getuid() && stat.nlink === 1, 'Unexpected pilot file');
        await unlink(file);
      }
      await rmdir(directory);
    } finally {
      for (const signal of signals) process.off(signal, stop);
    }
  }
  check();
  report.inputCleanedUp = true;
  report.finished = new Date().toISOString();
  await saveEvidence(report, concurrency ? 'concurrency' : transactions ? 'transaction' : indexes ? 'index' : queries ? 'query' : 'bulk');
}
