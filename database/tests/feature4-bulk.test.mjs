import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  pilotCounts, pilotChunks, encodeRow, decodeRow, readBatches, verifyDigest,
  loadSql, inputPath, checkLimits, verifyImportSetting
} from '../experiments/feature4-bulk.mjs';

const directory = '/tmp/matjari-f4-import-Ab123z';

test('query pilot accepts only SQL NULL or the exact disabled NULL string', () => {
  verifyImportSetting(null, null);
  verifyImportSetting('NULL', null);
  for (const value of ['', ' ', 'null', ' NULL', 'NULL ', undefined, false, 0, directory, '/var/lib/mysql-files/']) {
    assert.throws(() => verifyImportSetting(value, null), /Server-side imports must be disabled/);
  }
});

test('bulk pilot still requires the designated private import directory', () => {
  verifyImportSetting(directory, directory);
  verifyImportSetting(directory + '/', directory);
  for (const value of [null, 'NULL', '', '/var/lib/mysql-files/', directory + '-other']) {
    assert.throws(() => verifyImportSetting(value, directory));
  }
});

test('lossless UTF-8 TSV with a distinct null sentinel and one physical row', () => {
  const row = ['a\tb', 'one\ntwo', '\r', '\0', '\x1a', 'a\\b', '\\N', null, '', 'متجري', '9007199254740993.01'];
  const line = encodeRow(row);
  assert.equal(line.split('\n').length, 2);
  assert.equal(line.split('\t').length, row.length);
  assert.deepEqual(decodeRow(line.slice(0, -1), row.length), row);
  assert.equal(encodeRow([null, '\\N']), '\\N\t\\\\N\n');
});

test('invalid escapes, undefined data and broken column counts fail closed', () => {
  assert.throws(() => decodeRow('x\\q', 1));
  assert.throws(() => decodeRow('x\\', 1));
  assert.throws(() => decodeRow('a\tb', 1));
  assert.throws(() => encodeRow([undefined]));
});

test('TSV reader handles fragmented rows, 500-row batches and the final remainder', async () => {
  const line = encodeRow(['x\ty', '17.50', null]);
  const stream = Readable.from([line.slice(0, 2), line.slice(2), line.repeat(1000)]);
  const sizes = [];
  for await (const batch of readBatches(stream, 3)) {
    sizes.push(batch.length);
    assert.deepEqual(batch.at(-1), ['x\ty', '17.50', null]);
  }
  assert.deepEqual(sizes, [500, 500, 1]);
});

test('canonical pilot counts, dependency order and deterministic row checksums', () => {
  function manifest() {
    const totals = {};
    const hash = createHash('sha256');
    for (const { table, rows } of pilotChunks()) {
      assert.ok(rows.length > 0 && rows.length <= 500);
      totals[table] ??= 0;
      for (const row of rows) {
        assert.equal(row.id, ++totals[table]);
        const values = Object.values(row);
        const line = encodeRow(values);
        assert.equal(encodeRow(decodeRow(line.slice(0, -1), values.length)), line);
        hash.update(line);
      }
    }
    assert.deepEqual(Object.keys(totals), ['tenants', 'stores', 'users', 'customers', 'customer_addresses', 'orders', 'events']);
    assert.deepEqual(Object.values(totals), [10, 50, 1000, 1000, 2000, 5000, 10000]);
    assert.deepEqual(totals, pilotCounts);
    assert.equal(Object.values(totals).reduce((a, b) => a + b), 19060);
    return hash.digest('hex');
  }
  assert.equal(manifest(), manifest());
});

test('digest verification rejects changed bytes and respects cancellation', async () => {
  const hash = createHash('sha256').update('hello\n').digest('hex');
  await verifyDigest(['hel', 'lo\n'], hash, () => {});
  await assert.rejects(verifyDigest(['Hello\n'], hash, () => {}), /checksum mismatch/);
  await assert.rejects(verifyDigest(['hello\n'], hash, () => { throw Error('cancelled'); }), /cancelled/);
});

test('only generated private paths and pilot tables are allowed', () => {
  assert.equal(inputPath(directory, 'events'), directory + '/events.tsv');
  for (const invalid of ['/tmp', directory + '/..', directory + '/other', "/tmp/invalid'path"]) {
    assert.throws(() => inputPath(invalid, 'events'));
  }
  for (const table of ['audit_logs', '../events', 'events; SELECT 1']) assert.throws(() => inputPath(directory, table));
});

test('SQL templates use bound insert parameters and server-side imports with matching field order', () => {
  const fields = ['id', 'event_type', 'event_time'];
  const sql = loadSql('insert', directory, 'events', fields, 500);
  assert.ok(sql.startsWith('INSERT INTO matjari_feature4_bench.events (id,event_type,event_time) VALUES '));
  assert.equal(sql.match(/\?/g).length, 1500);
  const infile = loadSql('infile', directory, 'events', fields);
  assert.ok(infile.startsWith("LOAD DATA INFILE '" + directory + "/events.tsv' INTO TABLE matjari_feature4_bench.events"));
  assert.ok(infile.includes("FIELDS TERMINATED BY '\\t' ESCAPED BY '\\\\'"));
  assert.ok(infile.endsWith("LINES TERMINATED BY '\\n' (id,event_type,event_time)"));
  assert.doesNotMatch(infile, /LOCAL|IGNORE|REPLACE/);
  assert.throws(() => loadSql('insert', directory, 'events', fields, 501));
  assert.throws(() => loadSql('infile', directory, 'events', ['id) VALUES (1)']));
  assert.throws(() => loadSql('local', directory, 'events', fields));
});

test('disk, row, file size and elapsed-time limits reject unsafe runs', () => {
  const free = 2 * 1024 ** 3;
  const bytes = 100 * 1024 ** 2;
  checkLimits(19060, bytes, free, 599999);
  assert.throws(() => checkLimits(19061, bytes, free, 0), /row limit/);
  assert.throws(() => checkLimits(19060, bytes + 1, free, 0), /file size/);
  assert.throws(() => checkLimits(19060, bytes, free - 1, 0), /2 GiB/);
  assert.throws(() => checkLimits(19060, bytes, free, 600000), /deadline/);
});
