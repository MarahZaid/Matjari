import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import mysql from '/opt/pi/node_modules/mysql2/promise.js';
import { withTransaction } from '/opt/pi/transaction.mjs';

const [mode, ...skip] = process.argv.slice(2);
const password = /^password=([a-f0-9]{48})$/m.exec(await readFile('/dev/shm/matjari-benchmark.cnf', 'utf8'))?.[1];
assert(password);
const pool = mysql.createPool({ socketPath: '/var/run/mysqld/mysqld.sock',
  user: 'bench_local', password, database: 'matjari_benchmark', connectionLimit: 20 });
let sequence = 0;
let scenario = 'preflight';
const start = performance.now();
function record(kind, payload = {}) {
  console.log(JSON.stringify({ seq: ++sequence, ms: performance.now() - start, id: scenario, kind, ...payload }));
}
let trace = true;
const ids = new WeakMap();
async function sql(conn, statement, params = []) {
  try {
    const [rows] = await conn.query({ sql: statement, timeout: 12000 }, params);
    if (trace) record('sql', { connection: ids.get(conn), statement, params,
      output: Array.isArray(rows) ? rows : { affectedRows: rows.affectedRows } });
    return rows;
  } catch (error) {
    record('sql-error', { connection: ids.get(conn), statement, params, errno: error.errno, message: error.message });
    throw error;
  }
}
async function acquire() {
  const conn = await pool.getConnection();
  const [[row]] = await conn.query('SELECT CONNECTION_ID() id');
  ids.set(conn, row.id);
  return conn;
}
const withSessions = async (count, fn) => {
  const sessions = await Promise.all(Array.from({ length: count }, acquire));
  try { return await fn(...sessions); }
  finally {
    await Promise.all(sessions.map(async conn => {
      try { await sql(conn, 'ROLLBACK'); } finally { conn.release(); }
    }));
  }
};
const defer = () => {
  let resolve;
  const promise = new Promise(ok => { resolve = ok; });
  return { resolve, promise };
};
async function barrier(gate) {
  const timer = new AbortController();
  try {
    await Promise.race([gate.promise, delay(8000, undefined, { signal: timer.signal }).then(() => {
      throw new Error('Synchronization deadline exceeded');
    })]);
  } finally { timer.abort(); }
}
const result = promise => promise.then(value => ({ value }), error => ({ error }));
async function weExpect(promise, errno) {
  const { error } = await result(promise);
  assert.equal(error?.errno, errno);
}
const begin = async (conn, isolation = 'REPEATABLE READ') => {
  await sql(conn, 'SET TRANSACTION ISOLATION LEVEL ' + isolation);
  await sql(conn, 'START TRANSACTION');
};
const scope = 'tenant_id=1 AND store_id=1 AND product_id=?';
const stock = async (conn, id, lock = false) => (await sql(conn,
  'SELECT quantity_on_hand AS units,reserved_quantity AS reserved FROM inventory WHERE '+scope+(lock ? ' FOR UPDATE' : ''), [id]))[0];
const setStock = (conn, id, units) => sql(conn, 'UPDATE inventory SET quantity_on_hand=? WHERE '+scope, [units,id]);
const move = (conn, id, delta, note) => sql(conn, "INSERT INTO inventory_movements(tenant_id,store_id,product_id,movement_type,quantity_delta,note) VALUES (1,1,?,'adjustment',?,?)", [id,delta,note]);
const reset = async (conn, units = 120) => {
  await sql(conn, 'DELETE FROM inventory_movements');
  await sql(conn, 'UPDATE inventory SET quantity_on_hand=?,reserved_quantity=20', [units]);
};
async function observe(c, waiter, blocker, table) {
  const w = ids.get(waiter), b = ids.get(blocker);
  for (let attempt=1; attempt<=60; attempt++) {
    const [raw] = await c.query('SELECT * FROM performance_schema.data_lock_waits');
    const waits = await sql(c, `SELECT wt.PROCESSLIST_ID waiter,bt.PROCESSLIST_ID blocker,
       wl.OBJECT_NAME table_name,wl.INDEX_NAME index_name,wl.LOCK_MODE waiting_mode,bl.LOCK_MODE blocking_mode
       FROM performance_schema.data_lock_waits dw
       JOIN performance_schema.threads wt ON wt.THREAD_ID=dw.REQUESTING_THREAD_ID
       JOIN performance_schema.threads bt ON bt.THREAD_ID=dw.BLOCKING_THREAD_ID
       JOIN performance_schema.data_locks wl ON wl.ENGINE_LOCK_ID=dw.REQUESTING_ENGINE_LOCK_ID
       JOIN performance_schema.data_locks bl ON bl.ENGINE_LOCK_ID=dw.BLOCKING_ENGINE_LOCK_ID
       WHERE wt.PROCESSLIST_ID=? AND bt.PROCESSLIST_ID=?`,[w,b]);
    if (!waits.some(wait => wait.table_name === table)) { await delay(25); continue; }
    record('observed-wait',{ attempt, waiter:w, blocker:b, raw, waits });
    await sql(c,`SELECT l.* FROM performance_schema.data_locks l JOIN performance_schema.threads t
      ON t.THREAD_ID=l.THREAD_ID WHERE t.PROCESSLIST_ID IN (?,?)`,[w,b]);
    await sql(c,`SELECT trx_id,trx_state,trx_mysql_thread_id,trx_rows_locked,trx_rows_modified
      FROM information_schema.innodb_trx WHERE trx_mysql_thread_id IN (?,?)`,[w,b]);
    await sql(c,`SELECT waiting_pid,blocking_pid,locked_table_name,locked_index,waiting_lock_mode,blocking_lock_mode
      FROM sys.innodb_lock_waits WHERE waiting_pid=? AND blocking_pid=?`,[w,b]);
    return;
  }
  throw new Error(`Expected wait ${w} -> ${b} at ${table}`);
}
async function seed(c) {
  await sql(c, 'CREATE TABLE IF NOT EXISTS tx_iso_probe (id INT PRIMARY KEY, units INT NOT NULL) ENGINE=InnoDB');
  await sql(c, "INSERT IGNORE INTO tenants(id,name,slug,status) VALUES (1,'Academic fixture','pi-fixture','active')");
  await sql(c, "INSERT IGNORE INTO stores(id,tenant_id,name,slug,currency,status) VALUES (1,1,'Academic store','pi-store','USD','active')");
  for (let id=1; id<=8; id++) {
    await sql(c, "INSERT IGNORE INTO products(id,tenant_id,store_id,sku,name,price,currency,active) VALUES (?,1,1,?,'Stock fixture',1,'USD',1)", [id,'PI-'+id]);
    await sql(c, 'INSERT IGNORE INTO inventory(product_id,tenant_id,store_id,quantity_on_hand,reserved_quantity) VALUES (?,1,1,120,20)',[id]);
  }
}
const read = async (a) => (await sql(a,'SELECT units FROM tx_iso_probe WHERE id=10'))[0].units;
async function resetProbe(c) {
  await sql(c,'DELETE FROM tx_iso_probe');
  await sql(c,'INSERT INTO tx_iso_probe VALUES (10,100),(20,100)');
}
const cases = {};
cases['PI-TX-01'] = () => withSessions(3, async (a,b,c) => {
  for (const level of ['READ UNCOMMITTED','READ COMMITTED']) {
    await resetProbe(c);
    await begin(b);
    await sql(b,'UPDATE tx_iso_probe SET units=70 WHERE id=10');
    await begin(a,level);
    const first = await read(a);
    await sql(b,'ROLLBACK');
    const second = await read(a);
    await sql(a,'COMMIT');
    assert.deepEqual([first,second,await read(c)],[level==='READ UNCOMMITTED'?70:100,100,100]);
  }
});
cases['PI-TX-02'] = () => withSessions(3, async (a,b,c) => {
  for (const level of ['READ COMMITTED','REPEATABLE READ']) {
    await resetProbe(c);
    await begin(a,level);
    assert.equal(await read(a),100);
    await begin(b);
    await sql(b,'UPDATE tx_iso_probe SET units=70 WHERE id=10');
    await sql(b,'COMMIT');
    assert.equal(await read(a),level==='READ COMMITTED'?70:100);
    await sql(a,'COMMIT');
    assert.equal(await read(c),70);
  }
});
cases['PI-TX-03'] = () => withSessions(3, async (a,b,c) => {
  const range = 'SELECT id FROM tx_iso_probe WHERE id BETWEEN 10 AND 20 ORDER BY id';
  for (const [level,lock] of [['READ COMMITTED',false],['REPEATABLE READ',false],
    ['REPEATABLE READ',true],['SERIALIZABLE',false]]) {
    await resetProbe(c);
    await begin(a,level);
    assert.deepEqual((await sql(a,range+(lock?' FOR UPDATE':''))).map(row=>row.id),[10,20]);
    await begin(b);
    const inserted = result(sql(b,'INSERT INTO tx_iso_probe VALUES (15,100)'));
    if (lock || level==='SERIALIZABLE') {
      try { await observe(c,b,a,'tx_iso_probe'); } finally { await sql(a,'COMMIT'); }
    } else {
      assert(!(await inserted).error);
      await sql(b,'COMMIT');
      assert.deepEqual((await sql(a,range)).map(row=>row.id),level==='READ COMMITTED'?[10,15,20]:[10,20]);
      await sql(a,'COMMIT');
      continue;
    }
    assert(!(await inserted).error);
    await sql(b,'COMMIT');
    assert.deepEqual((await sql(c,range)).map(row=>row.id),[10,15,20]);
  }
});
async function guarded(a,id,amount) {
  const written = await sql(a,'UPDATE inventory SET quantity_on_hand=quantity_on_hand-? WHERE '+scope+
    ' AND quantity_on_hand-reserved_quantity>=?',[amount,id,amount]);
  return written.affectedRows === 1;
}
cases['PI-TX-04'] = () => withSessions(3, async (a,b,c) => {
  for (const method of ['unsafe','locking','guarded']) {
    await reset(c);
    await begin(a); await begin(b);
    if (method==='unsafe') {
      const [x,y]=await Promise.all([stock(a,1),stock(b,1)]);
      assert.deepEqual([x.units,y.units],[120,120]);
      await setStock(a,1,x.units-60); await move(a,1,-60,'unsafe-A'); await sql(a,'COMMIT');
      await setStock(b,1,y.units-50); await move(b,1,-50,'unsafe-B'); await sql(b,'COMMIT');
    } else {
      const locking=method==='locking';
      if (locking) {
        assert.equal((await stock(a,1,true)).units,120);
        await setStock(a,1,60);
      } else assert(await guarded(a,1,60));
      await move(a,1,-60,'safe-A');
      const pending=result(locking?stock(b,1,true):guarded(b,1,50));
      try { await observe(c,b,a,'inventory'); } finally { await sql(a,'COMMIT'); }
      const settled=await pending;
      assert(!settled.error);
      assert.equal(locking?settled.value.units-settled.value.reserved>=50:settled.value,false);
      await sql(b,'ROLLBACK');
    }
    const final=await stock(c,1);
    const [{ quantity }]=await sql(c,'SELECT SUM(-quantity_delta) quantity FROM inventory_movements WHERE product_id=1');
    assert.deepEqual([final.units,final.reserved,Number(quantity)],method==='unsafe'?[70,20,110]:[60,20,60]);
    record('stock-reconciliation',{method,final,acceptedUnits:Number(quantity)});
  }
});
cases['PI-CC-01'] = () => withSessions(3, async (a,b,c) => {
  for (const timeout of [false,true]) {
    await reset(c);
    await sql(b,'SET SESSION innodb_lock_wait_timeout='+ (timeout?4:10));
    await begin(a); await begin(b);
    await stock(a,1,true);
    if (timeout) await setStock(b,2,110);
    const waiting=result(setStock(b,1,110));
    try {
      await observe(c,b,a,'inventory');
      await setStock(c,3,110);
      if (timeout) {
        assert.equal((await waiting).error?.errno,1205);
        assert.equal((await stock(b,2)).units,110);
        await sql(b,'ROLLBACK');
        assert.equal((await stock(c,2)).units,120);
      }
    } finally { await sql(a,'COMMIT'); }
    if (!timeout) {
      assert(!(await waiting).error);
      await sql(b,'COMMIT');
    }
    assert.equal((await stock(c,1)).units,timeout?120:110);
    await sql(b,'SET SESSION innodb_lock_wait_timeout=50');
  }
});
async function cycle(a,b,c) {
  await stock(a,1,true);
  await stock(b,2,true);
  const crossed=result(stock(a,2,true));
  await observe(c,a,b,'inventory');
  return [crossed,result(stock(b,1,true))];
}
cases['PI-CC-02'] = () => withSessions(3, async (a,b,c) => {
  await reset(c);
  await begin(a); await begin(b);
  const crossing=await cycle(a,b,c);
  const resolutions=await Promise.all(crossing.map(async (pending,i) => {
    const conn=[a,b][i];
    const settled=await pending;
    if (settled.error) await sql(conn,'ROLLBACK');
    else {
      await setStock(conn,1,119); await setStock(conn,2,119); await sql(conn,'COMMIT');
    }
    return settled.error?.errno ?? 0;
  }));
  assert.deepEqual(resolutions.sort((x,y)=>x-y),[0,1213]);
  const [status]=await sql(c,'SHOW ENGINE INNODB STATUS');
  assert.match(status.Status,/LATEST DETECTED DEADLOCK/);
  assert.equal((await stock(c,1)).units,119);
  assert.equal((await stock(c,2)).units,119);
  await reset(c);
  await begin(a); await begin(b);
  await stock(a,1,true);
  const ordered=result(stock(b,1,true));
  try {
    await observe(c,b,a,'inventory');
    await stock(a,2,true);
    await setStock(a,1,119); await setStock(a,2,119);
  } finally { await sql(a,'COMMIT'); }
  assert(!(await ordered).error);
  await stock(b,2,true);
  await setStock(b,1,118); await setStock(b,2,118); await sql(b,'COMMIT');
  assert.equal((await stock(c,1)).units,118);
  assert.equal((await stock(c,2)).units,118);
});
cases['PI-CC-03'] = () => withSessions(2, async (opponent,observer) => {
  for (const variant of ['recover','exhaust','timeout']) {
    await reset(observer);
    const counts={begins:0,rollbacks:0,releases:0,retries:0,commits:0};
    const tracked={getConnection:async () => {
      const conn=await acquire();
      return {
        conn,
        beginTransaction:()=>{
          assert.equal(counts.releases,counts.begins);
          counts.begins++;
          return sql(conn,'START TRANSACTION');
        },
        rollback:()=>{counts.rollbacks++;return sql(conn,'ROLLBACK');},
        commit:()=>{counts.commits++;return sql(conn,'COMMIT');},
        release:()=>{counts.releases++;record('connection-release',{connection:ids.get(conn)});conn.release();},
      };
    }};
    const outcome=await result(withTransaction(tracked,async ({conn})=>{
      await move(conn,7,-1,variant);
      if (variant==='timeout') {
        await sql(conn,'SET SESSION innodb_lock_wait_timeout=4');
        try {
          await begin(opponent);await stock(opponent,1,true);
          await setStock(conn,1,119);
        } finally {
          await sql(opponent,'ROLLBACK'); await sql(conn,'SET SESSION innodb_lock_wait_timeout=50');
        }
      } else if (variant==='exhaust' || counts.begins===1) {
        await begin(opponent);
        for (const id of [3,4,5,6,8]) await setStock(opponent,id,119);
        const crossing=await cycle(conn,opponent,observer);
        const settled=await crossing[0];
        if (!settled.error) {
          await sql(conn,'ROLLBACK');
          await crossing[1];
          await sql(opponent,'ROLLBACK');
          throw new Error('Unexpected deadlock victim; weighted schedule was inconclusive');
        }
        assert.equal(settled.error.errno,1213);
        assert(!(await crossing[1]).error);
        await sql(opponent,'ROLLBACK');
        const [status]=await sql(observer,'SHOW ENGINE INNODB STATUS');
        assert.match(status.Status,/LATEST DETECTED DEADLOCK/);
        throw settled.error;
      }
      await setStock(conn,7,119);
    },{onDeadlock:(error,attempt)=>{
      counts.retries++;
      assert.equal(error.errno,1213);
      assert.equal(counts.rollbacks,attempt);
      // The helper invokes onDeadlock before finally releasing the connection.
      record('deadlock-retry-scheduled',{attempt});
    }}));
    const expected=variant==='recover'?[2,1,2,1,1]:variant==='exhaust'?[3,3,3,2,0]:[1,1,1,0,0];
    assert.deepEqual(Object.values(counts),expected);
    assert.equal(outcome.error?.errno,variant==='exhaust'?1213:variant==='timeout'?1205:undefined);
    if (variant==='recover') assert.equal((await stock(observer,7)).units,119);
    else assert.equal((await stock(observer,7)).units,120);
    assert.equal((await sql(observer,'SELECT COUNT(*) n FROM inventory_movements'))[0].n,counts.commits);
    record('retry-reconciliation',{variant,counts});
  }
});
function gateFor(n) {
  const gate=defer();
  let count=0;
  return async () => { if (++count===n) gate.resolve(); await barrier(gate); };
}
async function workload(workers,c,{method,layout,round,iterations,correctness}) {
  await reset(c,correctness?120:5000);
  const startGate=gateFor(workers.length);
  const staleGate=gateFor(workers.length);
  const results=[];
  const startTime=performance.now();
  await Promise.all(workers.map(async (conn,worker)=>{
    await startGate();
    for (let op=0; op<iterations; op++) {
      const mark=performance.now();
      const id=layout==='hot'?1:layout==='disjoint'?worker+1:1+2*Math.floor(worker/2);
      const pair=layout==='pair';
      const order=pair && method==='reverse' && worker%2?[id+1,id]:pair?[id,id+1]:[id];
      const amount=correctness?20:1;
      let outcome;
      await sql(conn,'START TRANSACTION');
      try {
        let success=true;
        if (method==='unsafe') {
          const before=await stock(conn,id);
          await staleGate();
          await setStock(conn,id,before.units-amount);
        } else if (method==='guarded') success=await guarded(conn,id,amount);
        else {
          const current=[];
          for (const key of order) current.push(await stock(conn,key,true));
          success=current.every(row=>row.units-row.reserved>=amount);
          if (success) for (const [i,key] of order.entries()) await setStock(conn,key,current[i].units-amount);
        }
        if (success) {
          for (const key of order) await move(conn,key,-amount,'academic-worker');
          await sql(conn,'COMMIT');
          outcome='commits';
        } else {
          await sql(conn,'ROLLBACK');
          outcome='rejections';
        }
      } catch (error) {
        await sql(conn,'ROLLBACK');
        if (![1205,1213].includes(error.errno)) throw error;
        outcome=error.errno===1213?'deadlocks':'timeouts';
      }
      results.push({worker,op,outcome,latencyMs:performance.now()-mark});
    }
  }));
  const elapsedMs=performance.now()-startTime;
  const counts={commits:0,rejections:0,deadlocks:0,timeouts:0,retries:0,rollbacks:0};
  for (const entry of results) counts[entry.outcome]++;
  counts.rollbacks=counts.rejections+counts.deadlocks+counts.timeouts;
  const state=await sql(c,'SELECT i.product_id,i.quantity_on_hand units,i.reserved_quantity reserved,COALESCE(SUM(-m.quantity_delta),0) accepted FROM inventory i LEFT JOIN inventory_movements m ON m.product_id=i.product_id GROUP BY i.product_id,i.quantity_on_hand,i.reserved_quantity ORDER BY i.product_id');
  for (const row of state) {
    assert.equal(row.reserved,20);
    assert(row.units>=row.reserved);
    if (method!=='unsafe') assert.equal(row.units,(correctness?120:5000)-Number(row.accepted));
  }
  assert.equal(state.reduce((total,row)=>total+Number(row.accepted),0),counts.commits*(layout==='pair'?2:1)*(correctness?20:1));
  if (correctness) {
    assert.equal(counts.commits,method==='unsafe'?8:5);
    assert.equal(state[0].units,method==='unsafe'?100:20);
    assert.equal(counts.rejections,method==='unsafe'?0:3);
  }
  record('worker-round',{method,layout,round,iterations,correctness,warmup:round===0,
    connections:workers.map(conn=>ids.get(conn)),elapsedMs,counts,stockAndMovementMatch:method!=='unsafe',
    commitsPerSecond:counts.commits*1000/elapsedMs,state,results});
}
cases['PI-CC-04'] = () => withSessions(9, async (...sessions) => {
  const c=sessions.pop();
  for (const method of ['unsafe','locking','guarded']) {
    await workload(sessions,c,{method,layout:'hot',round:1,iterations:1,correctness:true});
  }
  const arms=[['locking','hot'],['guarded','hot'],['locking','disjoint'],['guarded','disjoint'],
    ['reverse','pair'],['fixed','pair']];
  trace=false;
  try {
    for (let round=0;round<=5;round++) {
      for (const [method,layout] of round%2===0?arms:[...arms].reverse()) {
        await workload(sessions,c,{method,layout,round,iterations:20,correctness:false});
      }
    }
  } finally { trace=true; }
});

try {
  await withSessions(1,async c=>{
    const [identity]=await sql(c,`SELECT DATABASE() db,@@hostname hostname,VERSION() version,
      @@skip_networking isolated,@@foreign_key_checks checks_enabled,CURRENT_USER() account,
      @@innodb_rollback_on_timeout rollback_on_timeout,@@innodb_deadlock_detect detect,
      @@innodb_flush_log_at_trx_commit flush_at_commit,@@log_bin binlog,@@sync_binlog sync_binlog,
      @@transaction_isolation isolation,@@innodb_buffer_pool_size buffer_pool`);
    assert.equal(identity.db,'matjari_benchmark');
    assert.equal(identity.hostname,process.env.HOSTNAME);
    assert.match(identity.hostname,/^matjari-bench-pi-.*-8-(lab|crash)$/);
    assert.match(identity.version, /^8\.4\.13(?:[.-].*)?$/);
    assert.equal(Number(identity.isolated),1);
    assert.equal(Number(identity.checks_enabled),1);
    assert.equal(identity.account,'bench_local@localhost');
    assert.equal(Number(identity.detect),1);
    assert.equal(Number(identity.rollback_on_timeout),0);
    assert.equal(Number(identity.flush_at_commit),1);
    for (const table of ['performance_schema.data_locks','performance_schema.data_lock_waits',
      'information_schema.innodb_trx','sys.innodb_lock_waits']) await sql(c,'SELECT * FROM '+table+' LIMIT 0');
    await sql(c,'SHOW ENGINE INNODB STATUS');
    if (mode!=='recovery') await seed(c);
  });
  if (mode==='lab') {
    for (const [id,experiment] of Object.entries(cases)) {
      if (skip.includes(id)) continue;
      scenario=id;
      record('scenario-start');
      await experiment();
      record('scenario-end',{status:'passed'});
    }
  } else if (mode==='crash') {
    scenario='PI-TX-05';
    await withSessions(3,async (a,b,c)=>{
      await reset(c);
      await begin(a);
      await setStock(a,1,110);await move(a,1,-10,'acknowledged');
      await sql(a,'COMMIT');
      assert.equal((await stock(c,1)).units,110);
      assert.equal((await sql(c,"SELECT COUNT(*) n FROM inventory_movements WHERE product_id=1 AND quantity_delta=-10"))[0].n,1);
      await begin(b);
      await setStock(b,2,105);await move(b,2,-15,'uncommitted');
      assert.equal((await stock(b,2)).units,105);
      assert.equal((await stock(c,2)).units,120);
      assert.equal((await sql(b,"SELECT COUNT(*) n FROM inventory_movements WHERE product_id=2 AND quantity_delta=-15"))[0].n,1);
      assert.equal((await sql(c,"SELECT COUNT(*) n FROM inventory_movements WHERE product_id=2"))[0].n,0);
      record('ready-to-kill',{committed:ids.get(a),uncommitted:ids.get(b),observer:ids.get(c)});
      await delay(45000);
      throw new Error('Crash signal not delivered before deadline');
    });
  } else {
    assert.equal(mode,'recovery');
    scenario='PI-TX-05';
    await withSessions(1,async c=>{
      assert.deepEqual([await stock(c,1),await stock(c,2)],[{units:110,reserved:20},{units:120,reserved:20}]);
      assert.deepEqual(await sql(c,'SELECT product_id,quantity_delta,note FROM inventory_movements ORDER BY id'),
        [{product_id:1,quantity_delta:-10,note:'acknowledged'}]);
      record('scenario-end',{status:'passed'});
    });
  }
} catch(error) {
  record('scenario-error',{status:'failed',message:error.message, stack:error.stack});
  process.exitCode=1;
} finally {
  await pool.end();
}
