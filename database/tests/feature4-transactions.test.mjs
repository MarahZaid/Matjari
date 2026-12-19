import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runTransactions } from '../experiments/feature4-transactions.mjs';

const paths = { socket: '/private/mysql.sock', data: '/private/data', pid: '/private/mysql.pid' };
const original = () => [42, 1042, 43, 1043].map(id => ({
  id: String(id), customer_id: String(id % 1000), userId: String(id % 1000),
  customerId: String(id % 1000), label: 'Address ' + id, phone: null, is_default: Number(id < 1000)
}));

// Model committed state, pending writes and repeatable snapshots independently
// from the experiment's expected observations. No driver or server is loaded.
function simulation(options = {}) {
  const db = { rows: original(), log: [], sessions: [] };
  function connect(name) {
    const session = { name, level: 'REPEATABLE-READ', active: false };
    db.sessions.push(session);
    function reset() {
      session.active = false;
      session.pending = session.snapshot = undefined;
    }
    session.destroy = () => { reset(); session.closed = true; };
    session.query = session.execute = async (sql, params = []) => {
      assert(!session.closed);
      db.log.push({ name, sql, params });
      options.before?.(db, name, sql, params);
      if (sql.startsWith('SELECT CONNECTION_ID')) {
        return [[{ connectionId: name === 'A' ? 11 : 12, db: 'matjari_feature4_bench',
          uuid: 'disposable', socketPath: paths.socket, dataDir: paths.data + '/', pidFile: paths.pid,
          isolated: 1, localFiles: 0, imports: 'NULL', fk: 1, autoCommit: 1,
          isolationLevel: session.level, ...(name === 'B' && options.peer) }]];
      }
      if (sql.startsWith('SET SESSION innodb_lock_wait_timeout')) return [{}];
      if (sql.startsWith('SET SESSION TRANSACTION')) {
        assert(!session.active);
        session.level = sql.endsWith('READ COMMITTED') ? 'READ-COMMITTED' : 'REPEATABLE-READ';
        return [{}];
      }
      if (sql.startsWith('SELECT @@transaction_isolation')) return [[{ isolationLevel: session.level }]];
      if (sql === 'START TRANSACTION') {
        assert(!session.active);
        session.active = true;
        return [{}];
      }
      if (sql === 'COMMIT' || sql === 'ROLLBACK') {
        if (sql === 'COMMIT' && session.pending) db.rows = session.pending;
        reset();
        options.afterEnd?.(db, name, sql);
        return [{}];
      }
      if (sql.startsWith('SELECT')) {
        assert(!sql.includes('FOR UPDATE'));
        if (session.active && session.level === 'REPEATABLE-READ' && !options.brokenSnapshot) {
          session.snapshot ??= structuredClone(db.rows);
        }
        const rows = structuredClone(session.pending ?? session.snapshot ?? db.rows);
        if (sql.includes('a.*')) {
          assert.deepEqual(params, [42, 43]);
          return [rows];
        }
        assert.deepEqual(params, [42]);
        assert.match(sql, /ORDER BY a.is_default DESC, a.id DESC/);
        return [rows.slice(0, 2).map(row => ({ ...row, isDefault: row.is_default }))];
      }
      assert(session.active);
      const rows = session.pending ??= structuredClone(db.rows);
      if (sql.startsWith('INSERT INTO customers')) {
        assert.equal(params[0], 42);
        assert.equal(params[1], params[2]);
        for (const row of rows.filter(row => row.userId === '42')) row.phone = params[1];
        return [{ affectedRows: 2, warningStatus: 0 }];
      }
      assert.match(sql, /SET label = \? WHERE a.id = \? AND c.user_id = \?/);
      const [label, address, user] = params;
      const match = rows.find(row => Number(row.id) === address && Number(row.userId) === user);
      if (match) match.label = label;
      return [{ affectedRows: Number(Boolean(match)), warningStatus: 0 }];
    };
    return session;
  }
  const a = connect('A'), b = connect('B');
  db.run = () => runTransactions(a, b, paths, () => {});
  return db;
}

function restored(db) {
  assert.deepEqual(db.rows, original());
  assert(db.sessions.every(s => !s.active));
}

test('atomic rollback rejects user 43 ownership and successful commit exposes both changes together', async () => {
  const db = simulation();
  const report = await db.run();
  const find = (scenario, action) => report.steps.find(s => s.scenario === scenario && s.action === action);
  assert.equal(find('atomic rollback', 'foreign address rejected').affectedRows, 0);
  assert.equal(find('atomic rollback', 'rollback').session, 'A');
  assert.equal(find('atomic rollback', 'after transaction').rows[0].phone, null);
  const pending = find('atomic commit', 'writer sees pending changes').rows;
  const hidden = find('atomic commit', 'no partial visibility').rows;
  assert.equal(hidden[0].phone, null);
  assert.equal(hidden[1].label, 'Address 1042');
  assert.notEqual(pending[0].phone, null);
  assert.notEqual(pending[1].label, hidden[1].label);
  assert.deepEqual(pending.slice(2), hidden.slice(2));
  assert.deepEqual(find('atomic commit', 'after transaction').rows, pending);
  assert.equal(find('atomic commit', 'after transaction').session, 'B');
  assert(db.log.some(({ sql, params }) => sql.startsWith('INSERT') && params[1] === null && params[2] === null));
  assert.equal(report.steps.filter(s => s.action === 'restoration verified').length, 8);
  assert.equal(report.scenarios.length, 4);
  restored(db);
});

test('T04 preserves the historical phone upsert, owner-scoped label PATCH and Q7 bindings', async () => {
  // Frozen from apps/api/src/customers.js at 26e9dbb. The integrated API uses
  // locked profile writes and full address PUTs, outside this historical workload.
  const upsert = 'INSERT INTO customers (user_id, phone) VALUES (?, ?) ON DUPLICATE KEY UPDATE phone = ?';
  const edit = 'UPDATE customer_addresses a JOIN customers c ON c.id = a.customer_id SET label = ? WHERE a.id = ? AND c.user_id = ?';
  const { baseline } = JSON.parse(await readFile(new URL(
    '../../docs/db102/feature4/evidence/query-pilot-13cd4073-029d-45e7-827b-558bf84c926a.json',
    import.meta.url), 'utf8'));
  const list = baseline.variants.find(row => row.id === 'Q7').sql;
  const db = simulation();
  await db.run();
  const statements = db.log.filter(({ sql }) =>
    /^(INSERT|UPDATE)/.test(sql) || sql.includes('a.is_default AS isDefault'));
  const bindings = new Map();
  for (const { sql, params } of statements) {
    const query = sql.replace(/\s+/g, ' ').trim();
    assert.equal(query.split('?').length - 1, params.length);
    if (!bindings.has(query)) bindings.set(query, new Set());
    bindings.get(query).add(JSON.stringify(params));
  }
  // T04 uses numeric fixture IDs, including a deliberately foreign address.
  const tuples = rows => new Set(rows.map(row => JSON.stringify(row)));
  assert.deepEqual(bindings, new Map([
    [upsert, tuples([[42, '+15550100042', '+15550100042'], [42, null, null]])],
    [edit, tuples([['T04 alternate', 1043, 42], ['T04 alternate', 1042, 42], ['Address 1042', 1042, 42]])],
    [list, tuples([[42]])]
  ]));
});

test('reader observes a non-repeatable read only at READ COMMITTED and sees both fresh commits', async () => {
  const report = await simulation().run();
  for (const level of ['READ COMMITTED', 'REPEATABLE READ']) {
    const steps = report.steps.filter(s => s.scenario === level);
    const reads = steps.filter(s => s.observed);
    const commit = steps.find(s => s.session === 'B' && s.action === 'commit');
    assert(reads[0].step < commit.step && commit.step < reads[1].step);
    assert.deepEqual(reads.map(s => s.observed[1][1]), ['Address 1042',
      level === 'READ COMMITTED' ? 'T04 alternate' : 'Address 1042', 'T04 alternate']);
  }
});

test('reject shared connection identity, mismatched servers, paths, schema and unsafe settings before reads', async () => {
  for (const peer of [{ connectionId: '11' }, { uuid: 'another' }, { db: 'other' },
    { isolated: 0 }, { socketPath: '/other' }, { imports: '' }, { localFiles: 1 }, { fk: 0 }]) {
    const db = simulation({ peer });
    await assert.rejects(db.run());
    assert(!db.log.some(s => s.sql.includes('FROM customers')));
  }
});

test('incorrect fixture ownership or non-NULL initial phone aborts before starting a transaction', async () => {
  for (const patch of [{ customer_id: '43' }, { phone: '' }, { is_default: 1 }, { id: '999' }]) {
    const db = simulation();
    Object.assign(db.rows[1], patch);
    await assert.rejects(db.run());
    assert(!db.log.some(s => s.sql === 'START TRANSACTION'));
  }
});

test('failed address update after the phone upsert rolls back pending writes', async () => {
  const db = simulation({ before(db, name, sql) {
    if (sql.startsWith('UPDATE')) throw Error('write failed');
  } });
  await assert.rejects(db.run(), /write failed/);
  assert(db.log.some(s => s.name === 'A' && s.sql === 'ROLLBACK'));
  restored(db);
});

test('lost commit reply triggers separately committed restoration including SQL NULL', async () => {
  let lost = false;
  const db = simulation({ afterEnd(db, name, sql) {
    if (sql === 'COMMIT' && !lost) {
      lost = true;
      throw Error('lost reply');
    }
  } });
  await assert.rejects(db.run(), /lost reply/);
  assert.equal(db.log.filter(s => s.sql === 'COMMIT').length, 2);
  restored(db);
});

test('unexpected repeatable read visibility fails and restores the committed writer change', async () => {
  const db = simulation({ brokenSnapshot: true });
  await assert.rejects(db.run(), /second read/);
  restored(db);
});

test('failure with two open transactions closes both transaction boundaries', async () => {
  const db = simulation({ before(db, name, sql) {
    if (name === 'B' && sql.startsWith('UPDATE')) {
      assert(db.sessions.every(s => s.active));
      throw Error('writer failed');
    }
  } });
  await assert.rejects(db.run(), /writer failed/);
  restored(db);
});

test('cleanup transaction failure rolls back, rejects the run and prevents subsequent scenarios', async () => {
  const db = simulation({ before(db, name, sql, params) {
    if (sql.startsWith('INSERT') && params[1] === null) throw Error('restore failed');
  } });
  await assert.rejects(db.run(), /restore failed/);
  assert(db.sessions.every(s => !s.active));
  assert(!db.log.some(s => s.sql.startsWith('SET SESSION TRANSACTION')));
});

test('a stalled writer is disconnected at the statement deadline and the reader rolls back', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const db = simulation();
  const [reader, writer] = db.sessions;
  const execute = writer.execute;
  const stalled = Promise.withResolvers();
  writer.execute = (sql, params) => {
    if (!sql.startsWith('UPDATE')) return execute(sql, params);
    stalled.resolve();
    return new Promise(() => {});
  };
  const run = db.run();
  await stalled.promise;
  assert(reader.active && writer.active);
  t.mock.timers.tick(5001);
  await assert.rejects(run, /statement deadline/);
  assert(writer.closed);
  restored(db);
});
