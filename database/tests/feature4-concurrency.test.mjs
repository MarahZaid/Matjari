import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeadlock, runConcurrency, verifyTokens } from '../experiments/feature4-concurrency.mjs';

const paths = { socket: '/private/s', data: '/private/d', pid: '/private/p' };
const deadlock = () => Object.assign(Error('deadlock'), {
  errno: 1213, code: 'ER_LOCK_DEADLOCK', sqlState: '40001'
});
const original = () => [42,43,44,45,46,1042,1043,1044,1045,1046].map(id => ({
  id, customer_id: id % 1000, customerId: id % 1000, userId: id % 1000,
  label: 'Address ' + id, phone: null, is_default: Number(id < 1000)
}));

// Offline lock manager with uncommitted labels, exclusive record ownership,
// queued grants and either participant as the cycle victim.
function simulate(options = {}) {
  const db = { rows: original(), sessions: [], victims: [], reads: 0, writes: 0 };
  const locks = new Map(), waiting = new Map();
  function release(s) {
    s.changes.clear();
    s.active = false;
    waiting.get(s)?.reject(Error('disconnected'));
    waiting.delete(s);
    for (const [key, holder] of locks) {
      if (holder !== s) continue;
      locks.delete(key);
      for (const [other, request] of waiting) {
        if (request.key !== key) continue;
        waiting.delete(other);
        locks.set(key, other);
        request.resolve();
        break;
      }
    }
  }
  function connect(id) {
    const s = { id, changes: new Map(), begins: 0 };
    db.sessions.push(s);
    s.destroy = () => { release(s); s.closed = true; };
    s.execute = s.query = async (sql, params = []) => {
      assert(!s.closed);
      options.before?.(db, s, sql, params);
      if (sql.startsWith('SELECT CONNECTION_ID')) return [[{
        connectionId: id, db: 'matjari_feature4_bench', uuid: 'private', socketPath: paths.socket,
        dataDir: paths.data, pidFile: paths.pid, isolated: 1, imports: 'NULL', localFiles: 0,
        fk: 1, autoCommit: 1, instrumented: 1, detection: 1, isolationLevel: 'REPEATABLE-READ',
        ...(id === 8 && options.identity)
      }]];
      if (sql === 'SHOW ENGINE INNODB STATUS') return [[{ Status: 'LATEST DETECTED DEADLOCK simulated' }]];
      if (sql.startsWith('SET SESSION')) return [{}];
      if (sql === 'START TRANSACTION') {
        assert(!s.active);
        s.active = true;
        s.begins++;
        return [{}];
      }
      if (sql === 'COMMIT' || sql === 'ROLLBACK') {
        if (sql === 'COMMIT') {
          for (const row of db.rows) if (s.changes.has(row.id)) row.label = s.changes.get(row.id);
        }
        release(s);
        if (sql === 'COMMIT') options.committed?.(db, s);
        return [{}];
      }
      if (sql.includes('FROM performance_schema.data_lock_waits')) {
        db.reads++;
        const edges = [...waiting].map(([worker, { key }]) => ({
          waiter: worker.id, blocker: locks.get(key).id, rowKey: String(key), indexName: 'PRIMARY'
        }));
        return [options.edges ? options.edges(edges) : edges];
      }
      if (sql.includes('a.*')) return [db.rows.map(row =>
        ({ ...row, label: s.changes.get(row.id) ?? row.label }))];
      assert(s.active);
      if (sql.endsWith('FOR UPDATE')) {
        const [key, owner] = params;
        const holder = locks.get(key);
        if (holder && holder !== s) {
          if (locks.get(waiting.get(holder)?.key) === s) {
            const victim = options.firstVictim ? holder : s;
            db.victims.push(victim.id);
            const error = options.error ?? deadlock();
            waiting.get(victim)?.reject(error);
            release(victim);
            if (victim === s) throw error;
          } else {
            await new Promise((resolve, reject) => waiting.set(s, { key, resolve, reject }));
          }
        }
        locks.set(key, s);
        const row = db.rows.find(r => r.id === key && r.customer_id === owner);
        return [[{ ...row }]];
      }
      assert.match(sql, /^UPDATE customer_addresses SET label = \? WHERE id = \? AND customer_id = \?$/);
      const [label, key, owner] = params;
      assert.equal(key % 1000, owner);
      assert.notEqual(owner, 43);
      if (id !== 1) assert.equal(locks.get(key), s);
      assert(label.length <= 60);
      s.changes.set(key, label);
      db.writes++;
      return [{ affectedRows: 1, warningStatus: 0 }];
    };
    return s;
  }
  const observer = connect(1);
  db.run = () => runConcurrency(observer, async () => ({
    peer: connect(db.sessions.length + 1), paths
  }), () => {});
  db.clean = () => {
    assert.deepEqual(db.rows, original());
    assert.equal(locks.size + waiting.size, 0);
    assert(db.sessions.every(s => !s.active));
  };
  return db;
}

for (const firstVictim of [false, true]) {
  test('all schedules including ' + (firstVictim ? 'first' : 'second') + ' requester as victim', async () => {
    const db = simulate({ firstVictim });
    const report = await db.run();
    assert.equal(db.sessions.length, 9);
    const [a,b,c,d1,d2] = report.scenarios;
    assert.deepEqual(a.observations[0].edges, [{ waiter: '3', blocker: '2', key: 1042 }]);
    assert.equal(a.summary.commits, 1);
    assert.equal(b.transactions.find(t => t.outcome === 'deadlock').worker, firstVictim ? 1 : 2);
    assert.equal(b.summary.deadlocks, 1);
    assert.equal(c.summary.commits, 2);
    for (const run of [c, d2]) {
      assert.equal(run.summary.deadlocks, 0);
      for (const tx of run.transactions) assert.deepEqual(tx.attempts[0].locks.map(l => l.key), [tx.owner, tx.owner + 1000]);
    }
    for (const run of [d1, d2]) {
      assert.equal(run.summary.commits, 24);
      assert.equal(run.observations.length, 3);
      assert(run.observations.every(o => o.rows.length === 4));
      assert.equal(new Set(run.committed.map(t => t.token)).size, 24);
      assert(run.invariants.restored);
    }
    assert.equal(d1.summary.retries, 12);
    assert.equal(d1.summary.deadlocks, 12);
    assert.equal(d2.summary.retries, 0);
    assert.equal(d1.summary.attempts, 36);
    for (const t of d1.transactions) assert(t.attempts.every(attempt => attempt.locks.length === 2));
    db.clean();
  });
}

test('reject unsafe or duplicate connection identities before acquiring locks', async () => {
  for (const identity of [{ uuid: 'other' }, { db: 'another' }, { isolated: 0 }, { detection: 0 },
    { localFiles: 1 }, { imports: '' }, { connectionId: 2 }, { socketPath: '/other' }]) {
    const db = simulate({ identity });
    await assert.rejects(db.run());
    assert.equal(db.writes, 0);
  }
});

test('fixture ownership and control customer cannot drift', async () => {
  const db = simulate();
  db.rows[1].customer_id = 42;
  await assert.rejects(db.run());
  assert.equal(db.writes, 0);
  const rows = original();
  rows[1].phone = 'changed';
  assert.throws(() => verifyTokens(original(), rows, []));
});

test('reject missing, duplicate, partial and victim tokens', () => {
  for (const [first, second] of [['',''], ['|11',''], ['|11|11','|11'], ['|11','|11|21']]) {
    const rows = original();
    rows[0].label += first;
    rows[5].label += second;
    assert.throws(() => verifyTokens(original(), rows, [{ owner: 42, token: '11' }]), /token/);
  }
});

test('1205 is never classified or retried as a deadlock', async () => {
  const error = Object.assign(Error('lock timeout'), { errno: 1205, code: 'ER_LOCK_WAIT_TIMEOUT', sqlState: 'HY000' });
  assert(!isDeadlock(error));
  assert(!isDeadlock({ errno: 1213 }));
  const db = simulate({ error });
  await assert.rejects(db.run(), /Lock timeout 1205/);
  assert.equal(db.victims.length, 1);
  db.clean();
});

test('lost COMMIT acknowledgement aborts and restores without replay', async () => {
  const db = simulate({ committed(db, s) {
    if (s.id === 2) throw Error('unknown commit');
  } });
  await assert.rejects(db.run(), /unknown commit/);
  assert.equal(db.sessions[1].begins, 1);
  db.clean();
});

test('failed observation cancels waiting requests and rolls back reachable workers', async () => {
  const db = simulate({ edges(rows) {
    if (rows.length) throw Error('instrumentation unavailable');
    return rows;
  } });
  await assert.rejects(db.run(), /instrumentation unavailable/);
  assert(db.sessions[2].closed);
  db.clean();
});

test('deadlock retries stop after the third total attempt', async () => {
  let extra = 0;
  const db = simulate({ before(db, s, sql) {
    if (db.victims.length === 5 && s.id === 3 && s.begins >= 5 && sql.endsWith('FOR UPDATE')) {
      extra++;
      throw deadlock();
    }
  } });
  await assert.rejects(db.run(), /retry budget exhausted/);
  assert.equal(extra, 2);
  db.clean();
});

test('reject a wait on a different primary key even with correct session IDs', async () => {
  let polls = 0;
  const db = simulate({ edges(rows) {
    if (rows.length && ++polls === 2) throw Error('wrong row still waiting');
    return rows.map(row => ({ ...row, rowKey: '999' }));
  } });
  await assert.rejects(db.run(), /wrong row still waiting/);
  assert.equal(polls, 2);
  db.clean();
});

test('observer deadline cancels the waiter and permits cleanup on a verified worker', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const db = simulate();
  const observer = db.sessions[0];
  const query = observer.query;
  const stalled = Promise.withResolvers();
  observer.query = async sql => {
    if (sql.includes('data_lock_waits') && db.reads === 1) {
      stalled.resolve();
      return new Promise(() => {});
    }
    return query(sql);
  };
  const run = db.run();
  await stalled.promise;
  t.mock.timers.tick(2001);
  await assert.rejects(run, /deadline/);
  assert(observer.closed);
  assert.equal(db.sessions[1].begins, 2);
  db.clean();
});

test('a commit error during D1 retry is never replayed even with 1213 metadata', async () => {
  let uncertain = 0;
  const db = simulate({ committed(db, s) {
    if (db.victims.length === 5 && s.id === 3) {
      uncertain++;
      throw deadlock();
    }
  } });
  await assert.rejects(db.run(), /deadlock/);
  assert.equal(uncertain, 1);
  db.clean();
});
