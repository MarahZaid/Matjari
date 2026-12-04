#!/usr/bin/env node
// Starts its own temporary socket-only MySQL server. No .env, host, or existing
// database is accepted. Gates delay the real API's SQL, never replace its SQL.
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const root = resolve(import.meta.dirname, '../..');
const require = createRequire(join(root, 'apps/api/package.json'));
const mysql = require('mysql2/promise'), jwt = require('jsonwebtoken');
const { createApp } = await import(join(root, 'apps/api/src/app.js'));
const dir = await mkdtemp(join(tmpdir(), 'matjari-db102-review-'));
const data = join(dir, 'data'), socketPath = join(dir, 'mysql.sock'), log = join(dir, 'mysql.log');
const database = 'db102_review_disposable';
const evidence = { started: new Date().toISOString(), scope: 'actual API against newly initialized socket-only disposable MySQL; synthetic fixtures; external lock reversal only in the retry test', cases: {} };
let server, pool, http, hook;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const deadline = (promise, label) => Promise.race([promise, sleep(10000).then(() => { throw Error(`Timeout: ${label}`); })]);
const cmd = (program, args) => { const p = spawnSync(program, args, { encoding: 'utf8' }); if (p.status !== 0) throw Error(`${program}: ${p.stderr}`); };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const connectionOptions = { socketPath, user: 'root', database, multipleStatements: true, supportBigNumbers: true, bigNumberStrings: true, connectionLimit: 15 };
async function start() {
  server = spawn('mysqld', ['--no-defaults', `--datadir=${data}`, `--socket=${socketPath}`, `--pid-file=${dir}/mysql.pid`, `--log-error=${log}`, '--skip-networking', '--mysqlx=OFF', '--performance-schema=ON']);
  for (let i=0; i<150; i++) {
    if (server.exitCode !== null || server.signalCode !== null) throw Error(await readFile(log, 'utf8'));
    try { const c = await mysql.createConnection({ socketPath, user: 'root' }); await c.end(); return; } catch { await sleep(100); }
  }
  throw Error('MySQL startup timeout');
}
const query = async (sql, params=[]) => (await pool.query(sql, params))[0];
const gate = phase => { const reached = deferred(), proceed = deferred(); hook = { phase, reached, proceed }; return hook; };
let deadlocks = 0;
const instrumented = {
  execute: (...args) => pool.execute(...args),
  async getConnection() {
    const c = await pool.getConnection();
    return {
      beginTransaction: () => c.beginTransaction(), commit: () => c.commit(), rollback: () => c.rollback(), release: () => c.release(),
      async execute(sql, params) {
        const selected = sql === 'SELECT status FROM users WHERE id = ? FOR UPDATE' && hook;
        if (selected && selected.phase === 'before') { hook = undefined; selected.reached.resolve(); await deadline(selected.proceed.promise, 'release before user lock'); }
        try {
          const result = await c.execute(sql, params);
          if (selected && selected.phase === 'after') { hook = undefined; selected.reached.resolve(); await deadline(selected.proceed.promise, 'release after user lock'); }
          return result;
        } catch (e) { if (e.errno === 1213) deadlocks++; throw e; }
      }
    };
  }
};
async function waitForLock(table) {
  for (let i=0; i<200; i++) {
    const rows = await query(`SELECT req.OBJECT_NAME object_name, req.INDEX_NAME index_name, req.LOCK_MODE waiting_mode, blk.LOCK_MODE blocking_mode
      FROM performance_schema.data_lock_waits w JOIN performance_schema.data_locks req ON req.ENGINE_LOCK_ID=w.REQUESTING_ENGINE_LOCK_ID
      JOIN performance_schema.data_locks blk ON blk.ENGINE_LOCK_ID=w.BLOCKING_ENGINE_LOCK_ID
      WHERE req.OBJECT_SCHEMA=DATABASE() AND req.OBJECT_NAME=?`, [table]);
    if (rows.length) return rows;
    await sleep(25);
  }
  throw Error(`No InnoDB lock wait observed on ${table}`);
}
const secret='disposable-db102-review-jwt-secret-123456789';
let base;
const token = id => jwt.sign({}, secret, { subject: String(id), algorithm: 'HS256' });
async function request(id, path, method, body) {
  const response=await fetch(base+path, { method, headers: { authorization: `Bearer ${token(id)}`, 'content-type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() };
}
const patch = (name='Updated') => request(2, '/tenants/1/stores/1', 'PATCH', { name, slug:'store-one',description:'',currency:'USD' });
const create = slug => request(2, '/tenants/1/stores', 'POST', { name:'New store',slug,description:'',currency:'USD' });
const disable = () => request(1, '/admin/users/2/status', 'PATCH', {status:'disabled'});
const revoke = () => request(1, '/admin/users/2/memberships/1', 'DELETE');
const reset = async () => {
  await query("UPDATE users SET status='active' WHERE id=2");
  await query("INSERT INTO tenant_memberships (tenant_id,user_id,role) VALUES (1,2,'seller') ON DUPLICATE KEY UPDATE role='seller'");
  await query("UPDATE stores SET name='Original',status='active' WHERE id=1");
  await query("UPDATE tenant_memberships SET role='owner' WHERE tenant_id=1 AND user_id IN (3,4)");
  await query("DELETE FROM audit_logs");
};
const state = async () => ({ user:(await query('SELECT status FROM users WHERE id=2'))[0].status, membership:(await query('SELECT role FROM tenant_memberships WHERE tenant_id=1 AND user_id=2'))[0]?.role ?? null, store:(await query('SELECT name FROM stores WHERE id=1'))[0].name, audit:await query('SELECT entity_type,entity_id,action FROM audit_logs ORDER BY id') });
try {
  await mkdir(data); cmd('mysqld',['--no-defaults','--initialize-insecure',`--datadir=${data}`,`--log-error=${dir}/init.log`]); await start();
  let c=await mysql.createConnection({ socketPath, user:'root', multipleStatements:true });
  await c.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`); await c.changeUser({database});
  let migration=await readFile(join(root,'database/migrations/001_create_matjari.sql'),'utf8');
  migration=migration.replace(/^CREATE DATABASE IF NOT EXISTS matjari_shared[^\n]*\n/m,'').replace(/^USE matjari_shared;\s*$/m,'').replace(/-- Initial validation[\s\S]*$/,'');
  assert(!/\b(?:USE|CREATE DATABASE)\s+matjari_shared\b/i.test(migration));
  await c.query(migration); await c.query(await readFile(join(root,'database/migrations/002_proposed_store_media.sql'),'utf8')); await c.end();
  pool=mysql.createPool(connectionOptions);
  evidence.server=(await query('SELECT VERSION() version, @@skip_networking skip_networking, @@transaction_isolation isolation_level'))[0];
  await query("INSERT INTO tenants (id,name,slug) VALUES (1,'One','one'),(2,'Two','two')");
  await query("INSERT INTO users (id,full_name,email,password_hash,platform_role) VALUES (1,'Admin','admin@example.test','x','platform_admin'),(2,'Seller','seller@example.test','x','customer'),(3,'Owner A','owner-a@example.test','x','customer'),(4,'Owner B','owner-b@example.test','x','customer')");
  await pool.query('INSERT INTO users (id,full_name,email,password_hash) VALUES ?', [Array.from({length:40},(_,i)=>[100+i,`Other ${i}`,`other-${i}@example.test`,'x'])]);
  await query("INSERT INTO tenant_memberships (tenant_id,user_id,role) VALUES (1,2,'seller'),(1,3,'owner'),(1,4,'owner'),(2,4,'owner')");
  await query("INSERT INTO stores (id,tenant_id,name,slug,description) VALUES (1,1,'Original','store-one',''),(2,2,'Other','store-two','')");
  http=createApp({db:instrumented,jwtSecret:secret}).listen(0,'127.0.0.1'); await new Promise(r=>http.once('listening',r)); base=`http://127.0.0.1:${http.address().port}/api`;

  // The API authenticated and checked membership, but has not taken user lock.
  await reset(); let g=gate('before'); const pendingCreate=create('disabled-race'); await deadline(g.reached.promise,'create before user lock');
  const disableFirst=await disable(); g.proceed.resolve(); const rejectedCreate=await deadline(pendingCreate,'disabled create'); let snapshot=await state();
  assert.equal(disableFirst.status,200); assert.equal(rejectedCreate.status,403); assert.equal(Number((await query("SELECT COUNT(*) n FROM stores WHERE slug='disabled-race'"))[0].n),0); assert.deepEqual(snapshot.audit.map(x=>x.action),['status_changed']);
  evidence.cases.disable_commits_before_create_recheck={disable_http:disableFirst.status,create_http:rejectedCreate.status,state:snapshot};

  // The write owns the user row; disable must actually wait and commit afterward.
  await reset(); g=gate('after'); const pendingPatch=patch('Before disable'); await deadline(g.reached.promise,'patch owns user lock');
  const pendingDisable=disable(); const disableWait=await waitForLock('users'); g.proceed.resolve(); const [patchFirst,disableSecond]=await deadline(Promise.all([pendingPatch,pendingDisable]),'write then disable'); snapshot=await state();
  assert.equal(patchFirst.status,200); assert.equal(disableSecond.status,200); assert.equal(snapshot.store,'Before disable'); assert.equal(snapshot.user,'disabled'); assert.deepEqual(snapshot.audit.map(x=>x.action),['store_updated','status_changed']);
  evidence.cases.write_commits_before_disable={write_http:patchFirst.status,disable_http:disableSecond.status,lock_wait: disableWait,state:snapshot};

  await reset(); g=gate('before'); const pendingRevokedPatch=patch('Must not persist'); await deadline(g.reached.promise,'patch before user lock');
  const revokeFirst=await revoke(); g.proceed.resolve(); const rejectedPatch=await deadline(pendingRevokedPatch,'revoked patch'); snapshot=await state();
  assert.equal(revokeFirst.status,200); assert.equal(rejectedPatch.status,404); assert.equal(snapshot.store,'Original'); assert.equal(snapshot.membership,null); assert.deepEqual(snapshot.audit.map(x=>x.action),['membership_changed']);
  evidence.cases.membership_revocation_before_write_recheck={revoke_http:revokeFirst.status,write_http:rejectedPatch.status,state:snapshot};

  await reset(); await query("INSERT INTO store_media (tenant_id,store_id,content_type,image_data) VALUES (1,1,'image/webp',?) ON DUPLICATE KEY UPDATE image_data=VALUES(image_data)",[Buffer.from('fixture')]);
  g=gate('after'); const pendingCover=request(2,'/tenants/1/stores/1/cover','DELETE'); await deadline(g.reached.promise,'cover owns user lock');
  const pendingRevoke=revoke(); const revokeWait=await waitForLock('users'); g.proceed.resolve(); const [coverFirst,revokeSecond]=await deadline(Promise.all([pendingCover,pendingRevoke]),'cover then revoke'); snapshot=await state();
  assert.equal(coverFirst.status,200); assert.equal(revokeSecond.status,200); assert.equal(snapshot.membership,null); assert.equal(Number((await query('SELECT COUNT(*) n FROM store_media WHERE tenant_id=1 AND store_id=1'))[0].n),0); assert.deepEqual(snapshot.audit.map(x=>x.action),['cover_removed','membership_changed']);
  evidence.cases.cover_commits_before_membership_revocation={cover_http:coverFirst.status,revoke_http:revokeSecond.status,lock_wait:revokeWait,state:snapshot};

  // Store status follows tenant-before-store; it serializes with a store write.
  await reset(); g=gate('after'); const pendingStatusPatch=patch('Before suspension'); await deadline(g.reached.promise,'store write before suspension');
  const pendingSuspension=request(1,'/admin/stores/1/status','PATCH',{status:'suspended'}); const statusWait=await waitForLock('users');
  g.proceed.resolve(); const [beforeSuspension,suspension]=await deadline(Promise.all([pendingStatusPatch,pendingSuspension]),'write then suspension'); snapshot=await state();
  assert.equal(beforeSuspension.status,200); assert.equal(suspension.status,200); assert.equal((await query('SELECT status FROM stores WHERE id=1'))[0].status,'suspended'); assert.deepEqual(snapshot.audit.map(x=>x.action),['store_updated','status_changed']);
  evidence.cases.store_write_before_store_suspension={write_http:beforeSuspension.status,suspend_http:suspension.status,lock_wait:statusWait,state:snapshot};

  // Both currently supported membership roles retain store-write permission.
  await reset(); const demote=await request(1,'/admin/users/3/memberships/1','PUT',{role:'seller'});
  const sellerEdit=await request(3,'/tenants/1/stores/1','PATCH',{name:'Seller remains authorized',slug:'store-one',description:'',currency:'USD'});
  assert.equal(demote.status,200); assert.equal(sellerEdit.status,200); assert.deepEqual((await state()).audit.map(x=>x.action),['membership_changed','store_updated']);
  evidence.cases.owner_to_seller_remains_authorized={demote_http:demote.status,store_write_http:sellerEdit.status};

  await reset(); const wrongStore=await request(2,'/tenants/1/stores/2','PATCH',{name:'Wrong',slug:'store-two',description:'',currency:'USD'}); const wrongTenant=await request(2,'/tenants/2/stores/2','PATCH',{name:'Wrong',slug:'store-two',description:'',currency:'USD'});
  assert.equal(wrongStore.status,404); assert.equal(wrongTenant.status,403); assert.equal((await query('SELECT name FROM stores WHERE id=2'))[0].name,'Other'); assert.equal((await state()).audit.length,0);
  evidence.cases.tenant_isolation={wrong_store_http:wrongStore.status,wrong_tenant_http:wrongTenant.status,other_store_unchanged:true,audits:0};

  const owners=await Promise.all([request(1,'/admin/users/3/memberships/1','PUT',{role:'seller'}),request(1,'/admin/users/4/memberships/1','PUT',{role:'seller'})]); const ownerCount=Number((await query("SELECT COUNT(*) n FROM tenant_memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=1 AND m.role='owner' AND u.status='active'"))[0].n);
  assert.deepEqual(owners.map(x=>x.status).sort(),[200,409]); assert.equal(ownerCount,1); evidence.cases.concurrent_last_owner={http:owners.map(x=>x.status),remaining_active_owners:ownerCount};

  await reset(); await query("CREATE TRIGGER db102_review_fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='injected review failure'");
  const failed=await patch('Must roll back'); snapshot=await state(); await query('DROP TRIGGER db102_review_fail_audit');
  assert.equal(failed.status,500); assert.equal(snapshot.store,'Original'); assert.equal(snapshot.audit.length,0); evidence.cases.audit_failure_rollback={http:failed.status,state:snapshot};

  // External reverse lock order is intentionally out of protocol to force a
  // genuine InnoDB deadlock in the actual API, whose whole transaction retries.
  await reset(); const outsider=await pool.getConnection(); await outsider.beginTransaction(); await outsider.query('SELECT id FROM tenants WHERE id=1 FOR UPDATE'); await outsider.query("UPDATE users SET full_name=CONCAT(full_name,'x') WHERE id BETWEEN 100 AND 139");
  g=gate('after'); const prior=deadlocks; const retryPatch=patch('After retry'); await deadline(g.reached.promise,'retry test API owns user'); g.proceed.resolve(); const tenantWait=await waitForLock('tenants');
  await deadline(outsider.query('SELECT id FROM users WHERE id=2 FOR UPDATE'),'external conflicting user lock'); await outsider.commit(); outsider.release();
  const retried=await deadline(retryPatch,'retry result'); snapshot=await state();
  assert.equal(retried.status,200); assert.equal(deadlocks-prior,1); assert.equal(snapshot.store,'After retry'); assert.deepEqual(snapshot.audit.map(x=>x.action),['store_updated']);
  evidence.cases.real_mysql_deadlock_retry={description:'test-only external writer deliberately takes tenant then user, opposite to API; actual API is deadlock victim',http:retried.status,deadlocks_observed:deadlocks-prior,lock_wait:tenantWait,state:snapshot};
  evidence.finished=new Date().toISOString(); const out=join(root,'docs/db102/evidence/review-concurrency.json'); await writeFile(out,JSON.stringify(evidence,null,2)+'\n'); console.log(`Evidence written to ${out}`);
} finally {
  if (http) await new Promise(r=>http.close(r));
  if (pool) await pool.end();
  if (server && server.exitCode===null && server.signalCode===null) { cmd('mysqladmin',['--no-defaults',`--socket=${socketPath}`,'-uroot','shutdown']); if (server.exitCode===null && server.signalCode===null) await new Promise(r=>server.once('exit',r)); }
  await rm(dir,{recursive:true,force:true});
}
