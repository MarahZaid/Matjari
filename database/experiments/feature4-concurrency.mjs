// Only the disposable runner creates connections. All statements and targets are fixed.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const now = () => performance.now();
const limits = { statementMs: 5000, transactionMs: 15000, barrierMs: 2000, attempts: 3, workers: 8 };
const owners = [42, 44, 45, 46];
const identity = `SELECT CONNECTION_ID() AS connectionId, DATABASE() AS db, @@server_uuid AS uuid,
  @@socket AS socketPath, @@pid_file AS pidFile, @@datadir AS dataDir, @@skip_networking AS isolated,
  @@local_infile AS localFiles, @@secure_file_priv AS imports, @@foreign_key_checks AS fk,
  @@autocommit AS autoCommit, @@transaction_isolation AS isolationLevel,
  @@innodb_deadlock_detect AS detection, @@performance_schema AS instrumented`;
const snapshot = `SELECT c.id AS customerId, c.user_id AS userId, c.phone, c.created_at AS registered, a.*
  FROM customers c JOIN customer_addresses a ON a.customer_id = c.id
  WHERE c.user_id IN (42,43,44,45,46) ORDER BY a.id`;
const lock = `SELECT id, customer_id, label FROM customer_addresses FORCE INDEX (PRIMARY)
  WHERE id = ? AND customer_id = ? FOR UPDATE`;
const edit = 'UPDATE customer_addresses SET label = ? WHERE id = ? AND customer_id = ?';
const waits = `SELECT rt.PROCESSLIST_ID AS waiter, bt.PROCESSLIST_ID AS blocker,
  w.REQUESTING_ENGINE_TRANSACTION_ID AS waitingTrx, w.BLOCKING_ENGINE_TRANSACTION_ID AS blockingTrx,
  r.ENGINE_LOCK_ID AS requested, b.ENGINE_LOCK_ID AS held, r.INDEX_NAME AS indexName,
  r.LOCK_DATA AS rowKey, r.LOCK_MODE AS requestedMode, b.LOCK_MODE AS heldMode
  FROM performance_schema.data_lock_waits w
  JOIN performance_schema.threads rt ON rt.THREAD_ID = w.REQUESTING_THREAD_ID
  JOIN performance_schema.threads bt ON bt.THREAD_ID = w.BLOCKING_THREAD_ID
  JOIN performance_schema.data_locks r ON r.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID AND r.ENGINE = w.ENGINE
  JOIN performance_schema.data_locks b ON b.ENGINE_LOCK_ID = w.BLOCKING_ENGINE_LOCK_ID AND b.ENGINE = w.ENGINE
  WHERE w.ENGINE = 'INNODB' AND r.OBJECT_SCHEMA = DATABASE() AND r.OBJECT_NAME = 'customer_addresses'
    AND r.LOCK_TYPE = 'RECORD' AND r.LOCK_STATUS = 'WAITING' AND b.LOCK_STATUS = 'GRANTED'`;

function session(conn, name, paths, check) {
  const s = { name, until: Infinity, active: false, closed: false };
  s.close = () => {
    s.cancel?.(Error('T05 session cancelled'));
    if (!s.closed) conn.destroy();
    s.closed = true;
  };
  s.call = async (sql, params = [], deadline = Infinity) => {
    if (sql !== 'ROLLBACK') check();
    assert(!s.closed && !s.busy);
    const ms = Math.min(limits.statementMs, Math.min(s.until, deadline) - now());
    assert(ms > 0, 'T05 deadline exceeded');
    s.busy = true;
    let timer;
    try {
      const [result] = await Promise.race([
        params.length ? conn.execute(sql, params) : conn.query(sql),
        new Promise((_, reject) => {
          s.cancel = reject;
          timer = setTimeout(() => {
            reject(Error('T05 statement deadline exceeded'));
            s.close();
          }, ms);
        })
      ]);
      return result;
    } finally {
      clearTimeout(timer);
      s.cancel = undefined;
      s.busy = false;
    }
  };
  s.verify = async () => {
    const [info] = await s.call(identity);
    assert.equal(info.db, 'matjari_feature4_bench');
    assert.equal(info.socketPath, paths.socket);
    assert.equal(info.pidFile, paths.pid);
    assert.equal(resolve(info.dataDir), paths.data);
    assert(info.uuid && Number(info.connectionId) > 0);
    assert(info.imports === null || info.imports === 'NULL');
    assert.equal(Number(info.localFiles), 0);
    for (const key of ['isolated', 'fk', 'autoCommit', 'detection', 'instrumented']) assert.equal(Number(info[key]), 1);
    assert.equal(info.isolationLevel, 'REPEATABLE-READ');
    s.id = String(info.connectionId);
    await s.call('SET SESSION innodb_lock_wait_timeout = 3');
    return info;
  };
  s.begin = async () => {
    check();
    assert(!s.active);
    s.active = true;
    s.until = now() + limits.transactionMs;
    await s.call('START TRANSACTION');
  };
  s.end = async commit => {
    if (!commit) s.until = Infinity;
    await s.call(commit ? 'COMMIT' : 'ROLLBACK');
    s.active = false;
    s.until = Infinity;
  };
  return s;
}

function validate(rows) {
  assert.deepEqual(rows.map(row => Number(row.id)), [42,43,44,45,46,1042,1043,1044,1045,1046]);
  for (const row of rows) {
    const owner = Number(row.id) % 1000;
    for (const key of ['customerId', 'customer_id', 'userId']) assert.equal(Number(row[key]), owner);
    assert.equal(Number(row.is_default), Number(row.id < 1000));
    assert.equal(row.phone, null);
    assert.equal(row.label, 'Address ' + row.id);
    assert(row.label.length + 6 * 3 <= 60, 'Label capacity exceeded');
  }
}

export function verifyTokens(original, rows, committed) {
  assert.equal(rows.length, original.length);
  for (const [i, row] of rows.entries()) {
    const [base, ...tokens] = row.label.split('|');
    assert.deepEqual({ ...row, label: base }, original[i], 'Fixture or ownership changed');
    const expected = committed.filter(t => t.owner === Number(row.customer_id)).map(t => t.token);
    assert.deepEqual(tokens.sort(), expected.sort(), 'Lost, partial, duplicated or uncommitted token');
  }
}

async function write(s, row, label) {
  assert(owners.includes(Number(row.customer_id)) && label.length <= 60);
  const result = await s.call(edit, [label, row.id, row.customer_id]);
  assert.equal(result.affectedRows, 1);
  assert.equal(result.warningStatus, 0);
}

// Dispatch only one locking statement per pending worker. A grant never
// triggers another write until the coordinator explicitly advances the phase.
async function acquire(job, key) {
  const request = { key, requestedMs: now() - job.start };
  job.attempt.locks.push(request);
  const [row] = await job.s.call(lock, [key, job.owner]);
  request.grantedMs = now() - job.start;
  request.waitMs = request.grantedMs - request.requestedMs;
  assert.equal(Number(row.id), key);
  assert.equal(Number(row.customer_id), job.owner);
  return row;
}

async function append(job, row) {
  assert(!row.label.split('|').includes(job.token));
  await write(job.s, row, row.label + '|' + job.token);
}

async function start(job, deferLock = false) {
  job.attempt = { number: job.attempts.length + 1, locks: [], startedMs: now() - job.start };
  job.attempts.push(job.attempt);
  await job.s.begin();
  if (!deferLock) await append(job, await acquire(job, job.keys[0]));
}

async function finish(job, row) {
  await append(job, row);
  job.committing = true;
  await job.s.end(true);
  job.attempt.outcome = 'commit';
  job.latencyMs = now() - job.start;
}

export function isDeadlock(error) {
  return error.errno === 1213 && error.code === 'ER_LOCK_DEADLOCK' && error.sqlState === '40001';
}

async function victim(job, error) {
  if (error.errno === 1205) throw new Error('Lock timeout 1205, transaction aborted', { cause: error });
  if (job.committing || !isDeadlock(error)) throw error;
  const { errno, code, sqlState } = error;
  Object.assign(job.attempt, { outcome: 'deadlock', errno, code, sqlState, elapsedMs: now() - job.start });
  await job.s.end(false);
}

// Only a confirmed deadlock can enter this loop. Never replay an uncertain COMMIT.
async function retry(job) {
  while (job.attempt.outcome === 'deadlock') {
    assert(job.attempts.length < limits.attempts, 'Deadlock retry budget exhausted');
    const backoffMs = 25 * job.attempts.length + (job.worker * 7 + job.round) % 11;
    job.attempt.backoffMs = backoffMs;
    await delay(backoffMs);
    try {
      await start(job);
      await finish(job, await acquire(job, job.keys[1]));
    } catch (error) {
      await victim(job, error);
    }
  }
}

async function observe(observer, edges, report, round, signal) {
  const deadline = now() + limits.barrierMs;
  while (now() < deadline) {
    signal.throwIfAborted();
    const rows = await observer.call(waits, [], deadline);
    if (edges.every(({ waiter, blocker, key }) => rows.some(row =>
      String(row.waiter) === waiter && String(row.blocker) === blocker &&
      row.indexName === 'PRIMARY' && Number(row.rowKey) === key))) {
      report.observations.push({ round, edges, rows, elapsedMs: now() - report.start });
      return;
    }
    await delay(10, undefined, { signal }); // Polling cadence only. Elapsed time never establishes a wait.
  }
  throw Error('Required Performance Schema wait edges were not observed');
}

function pending(job, key) {
  return acquire(job, key).then(row => ({ job, row }), error => ({ job, error }));
}

async function round(observer, workers, report, number, original) {
  const opposite = ['B', 'D1'].includes(report.id);
  const roundStart = now();
  const jobs = workers.map((s, i) => {
    const owner = owners[Math.floor(i / 2)];
    const keys = [owner, owner + 1000];
    if (opposite && i % 2) keys.reverse();
    if (report.id === 'A') keys.reverse();
    return { s, owner, keys, worker: i + 1, round: number, token: String(i + 1) + number,
      start: roundStart, attempts: [] };
  });
  const leaders = jobs.filter((_, i) => i % 2 === 0);
  const followers = jobs.filter((_, i) => i % 2 === 1);
  await Promise.all(jobs.map((job, i) => start(job, !opposite && i % 2 === 1)));
  const waiting = opposite ? leaders : followers;
  const blockers = opposite ? followers : leaders;
  const edges = waiting.map((job, i) => ({ waiter: job.s.id, blocker: blockers[i].s.id,
    key: job.keys[opposite ? 1 : 0] }));
  const requests = waiting.map((job, i) => pending(job, edges[i].key));
  const barrier = new AbortController();
  try {
    await Promise.race([
      observe(observer, edges, report, number, barrier.signal),
      ...requests.map(request => request.then(({ error }) => {
        throw error ?? Error('Lock granted before confirmed wait');
      }))
    ]);
  } finally {
    barrier.abort();
  }
  if (opposite) {
    const results = await Promise.all([...requests, ...followers.map(job => pending(job, job.keys[1]))]);
    for (const { job, error } of results) if (error) await victim(job, error);
    for (const owner of leaders.map(job => job.owner)) {
      assert.equal(results.filter(r => r.job.owner === owner && r.error).length, 1, 'Expected one 1213 per pair');
    }
    await Promise.all(results.filter(r => !r.error).map(({ job, row }) => finish(job, row)));
    const victims = jobs.filter(job => job.attempt.outcome === 'deadlock');
    verifyTokens(original, await observer.call(snapshot), [...report.committed, ...jobs.filter(j => !victims.includes(j))]);
    if (report.id === 'D1') {
      await Promise.all(victims.map(retry));
    } else {
      for (const job of victims) job.latencyMs = job.attempt.elapsedMs;
      try {
        const [status] = await observer.call('SHOW ENGINE INNODB STATUS');
        const section = status.Status?.split('LATEST DETECTED DEADLOCK')[1]?.split('TRANSACTIONS')[0];
        report.latestDeadlock = section?.slice(0, 16384) || 'Unavailable';
      } catch (error) {
        if (error.code !== 'ER_SPECIFIC_ACCESS_DENIED_ERROR') throw error;
        report.latestDeadlock = 'Unavailable: ' + error.code;
      }
    }
  } else {
    await Promise.all(leaders.map(async job => finish(job, await acquire(job, job.keys[1]))));
    const grants = await Promise.all(requests);
    await Promise.all(grants.map(async ({ job, row, error }) => {
      if (error) throw error;
      if (report.id === 'A') {
        assert.equal(row.label, 'Address 1042|11');
        await job.s.end(false);
        job.attempt.outcome = 'rollback';
        job.latencyMs = now() - job.start;
      } else {
        await append(job, row);
        await finish(job, await acquire(job, job.keys[1]));
      }
    }));
  }
  for (const { worker, round, token, owner, attempts, latencyMs, s } of jobs) {
    const outcome = attempts.at(-1).outcome;
    const entry = { worker, connectionId: s.id, round, token, owner, attempts, latencyMs, outcome,
      roundStartMs: roundStart - report.start };
    report.transactions.push(entry);
    if (outcome === 'commit') report.committed.push({ token, owner });
  }
  const final = await observer.call(snapshot);
  verifyTokens(original, final, report.committed);
  report.rounds.push({ number, labels: final.map(({ id, label }) => ({ id, label })) });
  assert.deepEqual(await observer.call(waits), []);
}

async function restore(observer, original) {
  await observer.begin();
  try {
    // Resolve any pending disconnect/commit before inspecting labels.
    const current = await observer.call(snapshot + ' FOR UPDATE');
    assert.equal(current.length, original.length);
    for (const [i, row] of current.entries()) {
      const before = original[i];
      assert.deepEqual({ ...row, label: before.label }, before);
      if (row.label !== before.label) await write(observer, before, before.label);
    }
    assert.deepEqual(await observer.call(snapshot), original);
    await observer.end(true);
  } finally {
    if (observer.active && !observer.closed) await observer.end(false);
  }
  assert.deepEqual(await observer.call(snapshot), original);
  assert.deepEqual(await observer.call(waits), []);
}

function summarize(report) {
  const logical = report.transactions.length;
  const attempts = report.transactions.flatMap(t => t.attempts);
  const times = report.transactions.map(t => t.latencyMs).sort((a, b) => a - b);
  const elapsedMs = now() - report.start;
  const commits = report.committed.length;
  assert.equal(commits, ['A', 'B'].includes(report.id) ? 1 : logical);
  report.summary = { logical, commits, attempts: attempts.length, retries: attempts.length - logical,
    deadlocks: attempts.filter(a => a.outcome === 'deadlock').length,
    elapsedMs, commitsPerSecond: commits * 1000 / elapsedMs,
    medianMs: (times[logical / 2 - 1] + times[logical / 2]) / 2,
    p95Ms: times[Math.ceil(logical * 0.95) - 1] };
  delete report.start;
}

export async function runConcurrency(conn, openPeer, interrupt) {
  const evidence = { limits, connections: {}, scenarios: [] };
  const workers = [];
  const ids = new Set();
  const recovery = [];
  let observer, cancelled = false, cleaning = false;
  for (let i = 0; i < limits.workers; i++) {
    interrupt();
    const { peer, paths } = await openPeer();
    if (!observer) {
      observer = session(conn, 'observer', paths, () => { if (!cleaning) interrupt(); });
      evidence.connections.observer = await observer.verify();
      ids.add(observer.id);
    }
    const worker = session(peer, 'W' + (i + 1), paths, () => {
      assert(!cancelled, 'T05 cancelled');
      interrupt();
    });
    const info = await worker.verify();
    assert.equal(info.uuid, evidence.connections.observer.uuid);
    assert(!ids.has(worker.id), 'Duplicate session');
    ids.add(worker.id);
    evidence.connections[worker.name] = info;
    workers.push(worker);
    // Reuse the same verified socket only after all worker activity stops.
    recovery.push(() => session(peer, 'cleanup', paths, () => {}));
  }
  const original = await observer.call(snapshot);
  validate(original);
  assert.deepEqual(await observer.call(waits), []);
  for (const id of ['A', 'B', 'C', 'D1', 'D2']) {
    const group = id.startsWith('D') ? workers : workers.slice(0, 2);
    const report = { id, start: now(), transactions: [], observations: [], committed: [], rounds: [] };
    assert.deepEqual(await observer.call(snapshot), original);
    let failure;
    try {
      for (let n = 1; n <= (group.length === 8 ? 3 : 1); n++) {
        await round(observer, group, report, n, original);
      }
      summarize(report);
    } catch (error) {
      cancelled = true;
      failure = error;
    }
    cleaning = true;
    const errors = failure ? [failure] : [];
    // Stop in-flight work before inspecting committed state. Never queue a
    // rollback behind a blocked locking read on the same connection.
    for (const worker of group) if (worker.busy) worker.close();
    for (const worker of group) {
      if (!worker.closed && worker.active) {
        try {
          await worker.end(false);
        } catch (error) {
          worker.close();
          errors.push(error);
        }
      }
    }
    try {
      const available = workers.findIndex(s => !s.closed && !s.active && !s.busy);
      if (observer.busy) observer.close();
      if (observer.closed) assert(available >= 0, 'No verified session available for cleanup');
      await restore(observer.closed ? recovery[available]() : observer, original);
    } catch (error) {
      errors.push(error);
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, 'T05 scenario or restoration failed');
    cleaning = false;
    report.invariants = { tokensVerified: true, controlUnchanged: true, restored: true, noWaits: true };
    evidence.scenarios.push(report);
  }
  return evidence;
}
