// T04 receives the two connections owned by the disposable environment.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { workloads } from './feature4-queries.mjs';

const identity = `SELECT CONNECTION_ID() AS connectionId, DATABASE() AS db,
  @@server_uuid AS uuid, @@socket AS socketPath, @@datadir AS dataDir, @@pid_file AS pidFile,
  @@skip_networking AS isolated, @@local_infile AS localFiles, @@secure_file_priv AS imports,
  @@foreign_key_checks AS fk, @@autocommit AS autoCommit, @@transaction_isolation AS isolationLevel`;
const snapshot = `SELECT c.id AS customerId, c.user_id AS userId, c.phone, c.created_at AS registered, a.*
  FROM customers c JOIN customer_addresses a ON c.id = a.customer_id
  WHERE c.user_id IN (?, ?) ORDER BY c.user_id, a.is_default DESC, a.id DESC`;
const addressList = workloads.find(row => row.id === 'Q7').sql;
const upsert = `INSERT INTO customers (user_id, phone) VALUES (?, ?)
  ON DUPLICATE KEY UPDATE phone = ?`;
const edit = `UPDATE customer_addresses a JOIN customers c ON c.id = a.customer_id
  SET label = ? WHERE a.id = ? AND c.user_id = ?`;
const phone = '+15550100042';
const label = 'T04 alternate';
const statementMs = 5000;
const transactionMs = 15000;

function verifyIdentity(info, paths) {
  assert.equal(info.db, 'matjari_feature4_bench');
  assert.equal(info.socketPath, paths.socket);
  assert.equal(info.pidFile, paths.pid);
  assert.equal(resolve(info.dataDir), paths.data);
  assert(info.uuid && Number(info.connectionId) > 0);
  assert.equal(Number(info.isolated), 1);
  assert.equal(Number(info.localFiles), 0);
  assert(info.imports === null || info.imports === 'NULL');
  assert.equal(Number(info.fk), 1);
  assert.equal(Number(info.autoCommit), 1);
  assert.equal(info.isolationLevel, 'REPEATABLE-READ');
}

function validate(rows) {
  assert.equal(rows.length, 4);
  for (const [i, id] of [42, 1042, 43, 1043].entries()) {
    const row = rows[i];
    const owner = id % 1000;
    assert.equal(Number(row.id), id);
    assert.equal(Number(row.customerId), owner);
    assert.equal(Number(row.customer_id), owner);
    assert.equal(Number(row.userId), owner);
    assert.equal(Number(row.is_default), Number(id < 1000));
    assert.equal(row.label, 'Address ' + id);
    assert.equal(row.phone, null);
  }
}

function changed(original, withPhone) {
  const rows = structuredClone(original);
  rows[1].label = label;
  if (withPhone) rows[0].phone = rows[1].phone = phone;
  return rows;
}

export async function runTransactions(first, second, paths, interrupt) {
  const started = performance.now();
  const evidence = { statementMs, transactionMs, connections: {}, steps: [], scenarios: [] };
  let scenario = 'verification', cleaning = false;
  const sessions = [];
  function session(name, conn) {
    const state = { name, deadline: Infinity, closed: false };
    sessions.push(state);
    function record(action, details = {}) {
      evidence.steps.push({ step: evidence.steps.length + 1, elapsedMs: performance.now() - started,
        session: name, scenario, action, ...details });
    }
    async function call(sql, params = []) {
      if (!cleaning) interrupt();
      // Bound a reader transaction even while the other session is executing.
      const remaining = Math.min(statementMs, ...sessions.map(s => s.deadline - performance.now()));
      assert(remaining > 0, 'Transaction deadline reached');
      let timer;
      try {
        const [result] = await Promise.race([
          params.length ? conn.execute(sql, params) : conn.query(sql),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              state.closed = true;
              conn.destroy();
              reject(new Error('Transaction pilot statement deadline reached'));
            }, remaining);
          })
        ]);
        return result;
      } finally {
        clearTimeout(timer);
      }
    }
    state.begin = async () => {
      assert.equal(state.deadline, Infinity);
      state.deadline = performance.now() + transactionMs;
      await call('START TRANSACTION');
      record('begin');
    };
    state.end = async commit => {
      await call(commit ? 'COMMIT' : 'ROLLBACK');
      state.deadline = Infinity;
      record(commit ? 'commit' : 'rollback');
    };
    state.read = async (action, expected) => {
      const rows = await call(snapshot, [42, 43]);
      if (expected) assert.deepEqual(rows, expected, action);
      record(action, { rows: rows.map(({ userId, id, label, phone, is_default }) =>
        ({ userId, id, label, phone, is_default })) });
      return rows;
    };
    state.list = async (action, expected) => {
      const rows = await call(addressList, [42]);
      const observed = rows.map(row => [Number(row.id), row.label, Number(row.isDefault)]);
      record(action, { observed });
      assert.deepEqual(observed, [[42, 'Address 42', 1], [1042, expected, 0]], action);
    };
    state.write = async (action, sql, params, count) => {
      const result = await call(sql, params);
      record(action, { affectedRows: result.affectedRows, warnings: result.warningStatus });
      assert.equal(result.warningStatus, 0);
      assert.equal(result.affectedRows, count, action);
    };
    state.isolation = async repeatable => {
      await call(repeatable ? 'SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ'
        : 'SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED');
      const [info] = await call('SELECT @@transaction_isolation AS isolationLevel');
      assert.equal(info.isolationLevel, repeatable ? 'REPEATABLE-READ' : 'READ-COMMITTED');
      record('isolation', info);
    };
    state.verify = async () => {
      const [info] = await call(identity);
      verifyIdentity(info, paths);
      evidence.connections[name] = info;
      await call('SET SESSION innodb_lock_wait_timeout = 3');
      return info;
    };
    return state;
  }

  const a = session('A', first), b = session('B', second);
  const left = await a.verify(), right = await b.verify();
  assert.equal(left.uuid, right.uuid);
  assert.notEqual(String(left.connectionId), String(right.connectionId));

  async function atomic(original, commit) {
    await a.begin();
    await a.write('phone upsert', upsert, [42, phone, phone], 2);
    await b.read('phone still private', original);
    await a.write(commit ? 'owned address' : 'foreign address rejected', edit,
      [label, commit ? 1042 : 1043, 42], commit ? 1 : 0);
    const pending = changed(original, true);
    if (!commit) pending[1].label = original[1].label;
    await a.read('writer sees pending changes', pending);
    await b.read('no partial visibility', original);
    await a.end(commit);
    await b.read('after transaction', commit ? pending : original);
  }

  async function isolation(original, repeatable) {
    await a.isolation(repeatable);
    await a.begin();
    await a.list('first read', original[1].label);
    await b.begin();
    await b.write('owned address', edit, [label, 1042, 42], 1);
    await b.end(true);
    await a.list('second read', repeatable ? original[1].label : label);
    await a.end(true);
    await a.begin();
    await a.list('fresh transaction', label);
    await a.end(true);
    await b.read('only owned label changed', changed(original, false));
  }

  async function cleanup(original) {
    cleaning = true;
    const failures = [];
    // A failed statement or a lost COMMIT reply can leave the outcome unknown.
    // Roll back both live sessions before inspecting committed state.
    const open = sessions.filter(s => !s.closed && s.deadline !== Infinity);
    for (const s of sessions) s.deadline = Infinity;
    for (const s of open) {
      try {
        await s.end(false);
      } catch (error) {
        failures.push(error);
        s.closed = true;
        (s === a ? first : second).destroy();
      }
    }
    const live = sessions.filter(s => !s.closed);
    const writer = live[0];
    assert(writer, 'No live session to verify cleanup');
    const actual = await writer.read('cleanup inspection');
    if (actual[0].phone !== original[0].phone || actual[1].label !== original[1].label) {
      try {
        await writer.begin();
        if (actual[0].phone !== original[0].phone) {
          await writer.write('restore phone', upsert, [42, original[0].phone, original[0].phone], 2);
        }
        if (actual[1].label !== original[1].label) {
          await writer.write('restore label', edit, [original[1].label, 1042, 42], 1);
        }
        await writer.read('restoration before commit', original);
        await writer.end(true);
      } finally {
        if (!writer.closed && writer.deadline !== Infinity) {
          writer.deadline = Infinity;
          await writer.end(false);
        }
      }
    }
    for (const s of live) await s.read('restoration verified', original);
    if (failures.length) throw new AggregateError(failures, 'Rollback failed');
    cleaning = false;
  }

  let baseline;
  for (scenario of ['atomic rollback', 'atomic commit', 'READ COMMITTED', 'REPEATABLE READ']) {
    const original = await a.read('validate fixtures');
    validate(original);
    baseline ??= original;
    assert.deepEqual(original, baseline);
    await b.read('confirm fixtures', baseline);
    let failure;
    try {
      if (scenario.startsWith('atomic')) await atomic(original, scenario === 'atomic commit');
      else await isolation(original, scenario === 'REPEATABLE READ');
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      try {
        await cleanup(original);
      } catch (error) {
        if (failure) throw new AggregateError([failure, error], 'Scenario and cleanup failed');
        throw error;
      }
    }
    evidence.scenarios.push({ scenario, ownershipVerified: true, restored: true });
  }
  return evidence;
}
