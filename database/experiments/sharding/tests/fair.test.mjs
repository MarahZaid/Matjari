// Offline. A fake MySQL peer on a private temporary socket and injected destinations only.
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Connection, binaryRow} from '../mysql-lite.mjs';
import {SQL, checkSession, lastStatement} from '../attest.mjs';
import {createFairReader} from '../fair-reader.mjs';
import {accumulator, manifest, routed} from '../fair-load.mjs';

const YEAR = {from: '2026-01-01', to: '2026-12-31'};
const LOCAL = {tenantId: '9007199254740993', userId: '7', storeId: '9'};

function destination(name, reply, log = []) {
  let last = 0;
  return {
    kernel() { log.push(name + ':kernel'); },
    async session() {
      log.push(name + ':session');
      return {identity: name, timing: rows => { assert.equal(rows, last); return {ns: 5, examined: rows}; }};
    },
    async execute(statement) {
      log.push(name + ':' + statement.key);
      const rows = reply(statement);
      last = rows.length;
      return rows;
    },
  };
}

test('both arms bracket every statement with full checks on each contacted server', async () => {
  const log = [];
  const two = createFairReader({arm: 'shards', destinations: [
    destination('a', () => [['pending', '2']], log), destination('b', () => [['pending', '3']], log)]});
  const {result, attestations, server} = await two('orderCounts', YEAR);
  assert.deepEqual(result, {total: '5', byStatus: [{status: 'pending', n: '5'}]});
  assert.equal(attestations, 4);
  assert.deepEqual(server, [5, 5]);
  assert.deepEqual(log, ['a:kernel', 'b:kernel', 'a:session', 'b:session', 'a:orderCounts', 'b:orderCounts',
    'a:kernel', 'b:kernel', 'a:session', 'b:session']);
  const one = createFairReader({arm: 'baseline', destinations: [destination('c', () => [['pending', '5']])]});
  const single = await one('orderCounts', YEAR);
  assert.deepEqual(single.result, result);
  assert.equal(single.attestations, 2);
});

test('a tenant read costs the same checks in both arms and reaches one shard', async () => {
  const answers = s => s.key === 'scope' ? [[LOCAL.tenantId, LOCAL.storeId]] : [];
  const sales = {...LOCAL, ...YEAR}, log = [];
  const shards = await createFairReader({arm: 'shards', destinations: [destination('a', answers, log),
    destination('b', answers, log)]})('merchantSales', sales);
  const baseline = await createFairReader({arm: 'baseline', destinations: [destination('c', answers)]})('merchantSales', sales);
  assert.equal(shards.attestations, baseline.attestations);
  assert.deepEqual(shards.result, baseline.result);
  assert.ok(log.every(x => x.startsWith('b:')));
});

test('spans add up to the call', async () => {
  let now = 0n;
  const read = createFairReader({arm: 'baseline', clock: () => now += 10n, destinations: [destination('c', () => [['pending', '5']])]});
  const {span, total} = await read('orderCounts', YEAR);
  assert.equal(Object.values(span).reduce((a, x) => a + x, 0), total);
});

test('failures, shared servers and foreign rows never produce an answer', async () => {
  const good = () => [['pending', '1']];
  const failing = {...destination('b', good), execute: async () => { throw new Error('down'); }};
  await assert.rejects(createFairReader({arm: 'shards', destinations: [destination('a', good), failing]})('orderCounts', YEAR), /down/);
  await assert.rejects(createFairReader({arm: 'shards', destinations: [destination('a', good), destination('a', good)]})('orderCounts', YEAR), /Shared server/);
  const moved = destination('a', good);
  let n = 0;
  moved.session = async () => ({identity: 'id' + n++, timing: () => ({ns: 1, examined: 1})});
  await assert.rejects(createFairReader({arm: 'baseline', destinations: [moved]})('orderCounts', YEAR), /Session changed/);
  for (const arm of ['baseline', 'shards']) {
    const foreign = () => destination(arm, s => s.key === 'scope' ? [['9007199254740995', LOCAL.storeId]] : []);
    const list = arm === 'baseline' ? [foreign()] : [destination('x', good), foreign()];
    await assert.rejects(createFairReader({arm, destinations: list})('merchantSales', {...LOCAL, ...YEAR}), /Foreign tenantId/);
    const empty = arm === 'baseline' ? [destination('e', () => [])] : [destination('x', good), destination('e', () => [])];
    await assert.rejects(createFairReader({arm, destinations: empty})('merchantSales', {...LOCAL, ...YEAR}), /Missing or foreign resource/);
  }
});

const PIN = {uuid: 'u', base: '/x', socket: '/x/run/mysql.sock', database: 't06_lab_even', pool: 1024};
const ROW = ['u', '/x/data/', '/x/run/mysql.sock', '/x/run/mysql.pid', '8.0.46', '1', '0', '0', '0', '0', 't06_lab_even',
  '1', '1', '1', '1', 't06_lab_even', '1024', '12', '1', 'REPEATABLE-READ', 'statement/com/Execute 2000000 1 40'];

test('session attestation is at least as strict as the S7 checks', () => {
  assert.equal(checkSession(ROW, PIN, '12'), '12');
  for (let i = 0; i < 20; i++) {
    const row = [...ROW];
    row[i] = 'other';
    assert.throws(() => checkSession(row, PIN, '12'), undefined, 'column ' + i);
  }
  const source = readFileSync(new URL('../smoke.py', import.meta.url), 'utf8') + readFileSync(new URL('../shards.py', import.meta.url), 'utf8');
  for (const name of source.match(/IDENTITY = b"""[\s\S]*?"""/)[0].match(/@@[\w.]+/g)) assert.ok(SQL.includes(name), name);
  assert.deepEqual(lastStatement(ROW, 1), {ns: 2000, examined: 40});
  assert.throws(() => lastStatement(ROW, 2), /not attributable/);
});

test('binary rows keep full BIGINT, DECIMAL and millisecond precision', () => {
  const big = Buffer.alloc(8);
  big.writeBigUInt64LE(18446744073709551615n);
  const time = Buffer.from([11, 0xea, 7, 1, 2, 3, 4, 5, 0x40, 0xe2, 1, 0]);
  const row = Buffer.concat([Buffer.from([0, 0b01000000]), big, Buffer.from([4]), Buffer.from('1.10'), time, Buffer.from([1])]);
  const columns = [{type: 8, unsigned: true}, {type: 246}, {type: 12, decimals: 3}, {type: 1, unsigned: false}, {type: 253}];
  assert.deepEqual(binaryRow(row, columns), ['18446744073709551615', '1.10', '2026-01-02 03:04:05.123', '1', null]);
  assert.throws(() => binaryRow(row, [{type: 255}]), /Unsupported column/);
});

test('the client is socket only, rejects unknown authentication and never reconnects', async t => {
  assert.throws(() => Connection.open('localhost:3306', 'x'), /Private Unix socket/);
  const dir = mkdtempSync(join(tmpdir(), 's8-test-')), path = join(dir, 's');
  let connections = 0;
  const server = createServer(socket => {
    connections++;
    socket.write(Buffer.from([1, 0, 0, 0, 10]));
    socket.once('data', () => socket.write(connections === 1 ? Buffer.from([1, 0, 0, 2, 0xfe]) : Buffer.from([7, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0])));
  });
  t.after(() => { server.close(); rmSync(dir, {recursive: true}); });
  await new Promise(resolve => server.listen(path, resolve));
  await assert.rejects(Connection.open(path, 'x'), /authentication/);
  const open = await Connection.open(path, 'x', 50);
  await assert.rejects(open.query('SELECT 1'), /timeout/);
  await assert.rejects(open.query('SELECT 1'), /timeout/);
  assert.equal(connections, 2);
});

test('scaled placement reconciles with the smoke evidence and ignores read order', () => {
  const pinned = JSON.parse(readFileSync(new URL('../../../../docs/db102/sharding/evidence/s3b.json', import.meta.url)));
  const all = manifest(1000);
  for (const role of ['baseline', 'shard0', 'shard1']) {
    for (const [table, {rows}] of Object.entries(all[role])) assert.equal(rows, pinned[role].tables[table].rows, role + table);
  }
  const rows = [...routed(1000, 'shard1')], reversed = accumulator();
  for (const [table, row] of rows.toReversed()) reversed.add(table, row);
  assert.deepEqual(reversed.finish(), all.shard1);
  rows[0][1] = {...rows[0][1], name: 'changed'};
  const changed = accumulator();
  for (const [table, row] of rows) changed.add(table, row);
  assert.notDeepEqual(changed.finish(), all.shard1);
});
