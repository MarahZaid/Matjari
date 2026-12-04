#!/usr/bin/env node
// This program starts its own socket-only, temporary MySQL server; it never
// reads .env, accepts a host, or connects to an existing server/database.
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
const root = resolve(import.meta.dirname, '../..');
const require = createRequire(join(root, 'apps/api/package.json'));
const mysql = require('mysql2/promise');
const jwt = require('jsonwebtoken');
const { createApp } = await import(join(root,'apps/api/src/app.js'));
const { withTransaction } = await import(join(root,'apps/api/src/transaction.js'));
const output = resolve(root, process.argv[2] || 'docs/db102/evidence/run.json');
const dir = await mkdtemp(join(tmpdir(),'matjari-db102-disposable-'));
const data = join(dir,'data'), socketPath = join(dir,'mysql.sock'), log = join(dir,'mysql.log');
const database = 'db102_disposable';
let server, pool, http;
const evidence = { started: new Date().toISOString(), scope: 'fresh socket-only disposable MySQL; synthetic data', results: {}, plans: {}, notes: [] };
const sleep = ms => new Promise(r => setTimeout(r,ms));
const run = (cmd,args) => { const p=spawnSync(cmd,args,{encoding:'utf8'}); if(p.status!==0) throw Error(`${cmd} failed: ${p.stderr}`); };
const config = {socketPath,user:'root',database,multipleStatements:true,supportBigNumbers:true,bigNumberStrings:true,connectionLimit:20};
async function start() {
  server=spawn('mysqld',['--no-defaults',`--datadir=${data}`,`--socket=${socketPath}`,`--pid-file=${dir}/mysql.pid`,`--log-error=${log}`,'--skip-networking','--mysqlx=OFF','--innodb-buffer-pool-size=32M','--innodb-buffer-pool-load-at-startup=OFF','--innodb-buffer-pool-dump-at-shutdown=OFF','--performance-schema=ON']);
  for(let i=0;i<150;i++) { if(server.exitCode!==null) throw Error(`mysqld exited: ${await readFile(log,'utf8')}`); try { const c=await mysql.createConnection({socketPath,user:'root'}); await c.end(); return; } catch { await sleep(100); } }
  throw Error(`MySQL startup timeout: ${await readFile(log,'utf8')}`);
}
async function stop() {
  if(pool) { await pool.end(); pool=null; }
  if(server && server.exitCode===null) { run('mysqladmin',['--no-defaults',`--socket=${socketPath}`,'-uroot','shutdown']); await new Promise(r=>server.once('exit',r)); }
}
async function sql(q,p=[]) { const [r]=await pool.query(q,p); return r; }
async function batch(table,columns,rows) { for(let i=0;i<rows.length;i+=500) await pool.query(`INSERT INTO ${table} (${columns}) VALUES ?`,[rows.slice(i,i+500)]); }
async function plan(label,q,p=[]) {
 const times=[]; let rows; for(let i=0;i<5;i++){ const t=performance.now(); rows=await sql(q,p); times.push(+(performance.now()-t).toFixed(3)); }
 const explain=await sql('EXPLAIN ANALYZE '+q,p);
 evidence.plans[label]={sql:q,params:p,elapsed_ms:times,rows_returned:rows.length,explain:explain.map(r=>Object.values(r)[0]).join('\n')};
}
try {
 await mkdir(data); run('mysqld',['--no-defaults','--initialize-insecure',`--datadir=${data}`,`--log-error=${dir}/init.log`]); await start();
 let c=await mysql.createConnection({socketPath,user:'root',multipleStatements:true});
 await c.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`); await c.changeUser({database});
 let migration=await readFile(join(root,'database/migrations/001_create_matjari.sql'),'utf8');
 migration=migration.replace(/^CREATE DATABASE IF NOT EXISTS matjari_shared[^\n]*\n/m,'').replace(/^USE matjari_shared;\s*$/m,'').replace(/-- Initial validation[\s\S]*$/,'');
 assert(!/\b(?:USE|CREATE DATABASE)\s+matjari_shared\b/i.test(migration));
 await c.query(migration); for(const name of ['002_proposed_store_media.sql','003_proposed_store_categories.sql']) await c.query(await readFile(join(root,'database/migrations',name),'utf8')); await c.end();
 pool=mysql.createPool(config);
 await sql('SET GLOBAL information_schema_stats_expiry=0');
 evidence.results.settings=(await sql('SELECT VERSION() version, @@skip_networking skip_networking, @@transaction_isolation isolation_level, @@innodb_flush_log_at_trx_commit flush_log, @@sync_binlog sync_binlog, @@log_bin log_bin, @@innodb_buffer_pool_size buffer_pool_bytes'))[0];
 const begin=performance.now();
 await batch('tenants','id,name,slug',Array.from({length:200},(_,i)=>[i+1,`Tenant ${i+1}`,`tenant-${i+1}`]));
 await batch('users','id,full_name,email,password_hash,platform_role',Array.from({length:10000},(_,i)=>[i+1,`User ${i+1}`,`u${i+1}@example.test`,'synthetic',i===0?'platform_admin':'customer']));
 await batch('tenant_memberships','tenant_id,user_id,role',Array.from({length:10000},(_,i)=>[i<5000?1:(i%199)+2,i+1,i<2?'owner':'seller']));
 await batch('stores','id,tenant_id,name,slug,description,store_category_id,created_at',Array.from({length:30000},(_,i)=>[i+1,i<15000?1:(i%199)+2,`Store ${String(i+1).padStart(6,'0')}`,`store-${i+1}`,i%13===0?'special goods':'general goods',(i%9)+1,new Date(Date.UTC(2025,0,1,0,0,i))]));
 await batch('audit_logs','actor_user_id,tenant_id,entity_type,entity_id,action,details,created_at',Array.from({length:50000},(_,i)=>[1,(i%200)+1,'store',(i%30000)+1,i%5?'store_updated':'status_changed','{}',new Date(Date.UTC(2025,0,1,0,0,i))]));
 const elapsed=(performance.now()-begin)/1000; evidence.results.load={rows:100200,elapsed_seconds:+elapsed.toFixed(3),rows_per_second:+(100200/elapsed).toFixed(1),method:'mysql2 multi-row INSERT batches of 500, autocommit; indexes and FKs enabled; excludes schema setup and category seeds'};
 await sql('ANALYZE TABLE tenants,users,tenant_memberships,stores,audit_logs,store_media,store_categories');
 evidence.results.sizes=await sql("SELECT table_name,table_rows,data_length,index_length FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('tenants','users','tenant_memberships','stores','audit_logs','store_media','store_categories') ORDER BY table_name");
 evidence.results.indexes=await sql("SELECT table_name,index_name,non_unique,seq_in_index,column_name,cardinality FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name IN ('tenants','users','tenant_memberships','stores','audit_logs','store_media','store_categories') ORDER BY table_name,index_name,seq_in_index");
 const audit="SELECT a.id,a.actor_user_id AS actorId,u.full_name AS actorName,a.tenant_id AS tenantId,t.name AS tenantName,a.entity_type AS entityType,a.entity_id AS entityId,a.action,a.details,a.created_at AS createdAt FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id LEFT JOIN tenants t ON t.id=a.tenant_id WHERE 1=1 ORDER BY a.created_at DESC,a.id DESC LIMIT 20 OFFSET 0";
 const directory="SELECT s.id,s.tenant_id AS tenantId,s.name,s.slug,s.description,s.currency,s.status,s.created_at AS createdAt,s.store_category_id AS categoryId,sc.name AS category,sc.slug AS categorySlug FROM stores s JOIN tenants t ON t.id=s.tenant_id LEFT JOIN store_categories sc ON sc.id=s.store_category_id WHERE s.status='active' AND t.status='active' AND (s.name LIKE ? OR s.description LIKE ?) ORDER BY s.name ASC,s.id ASC LIMIT 12 OFFSET 0";
 const directoryCount="SELECT COUNT(*) AS total FROM stores s JOIN tenants t ON t.id=s.tenant_id WHERE s.status='active' AND t.status='active' AND (s.name LIKE ? OR s.description LIKE ?)";
 const auditTenant="SELECT a.id,a.actor_user_id AS actorId,u.full_name AS actorName,a.tenant_id AS tenantId,t.name AS tenantName,a.entity_type AS entityType,a.entity_id AS entityId,a.action,a.details,a.created_at AS createdAt FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id LEFT JOIN tenants t ON t.id=a.tenant_id WHERE a.tenant_id=? ORDER BY a.created_at DESC,a.id DESC LIMIT 20 OFFSET 0";
 const users="SELECT u.id,u.full_name AS fullName,u.email,u.platform_role AS platformRole,u.status,u.created_at AS createdAt FROM users u WHERE (u.full_name LIKE ? OR u.email LIKE ?) ORDER BY u.id DESC LIMIT 20 OFFSET 0";
 for(const [name,q,p] of [['audit',audit,[]],['directory',directory,['%%','%%']],['users',users,['%999%','%999%']],['audit_tenant',auditTenant,[1]],['directory_count',directoryCount,['%special%','%special%']],['directory_search',directory,['%special%','%special%']]]) await plan(`before_${name}`,q,p);
 await sql('CREATE INDEX ix_db102_audit_time ON audit_logs (created_at,id)'); await sql('CREATE INDEX ix_db102_stores_status_name ON stores (status,name,id)');
 for(const [name,q,p] of [['audit',audit,[]],['directory',directory,['%%','%%']],['users',users,['%999%','%999%']],['audit_tenant',auditTenant,[1]],['directory_count',directoryCount,['%special%','%special%']],['directory_search',directory,['%special%','%special%']]]) await plan(`after_${name}`,q,p);
 await sql('ANALYZE TABLE stores,audit_logs');
 evidence.results.index_pages=await sql("SELECT table_name,index_name,stat_value AS pages FROM mysql.innodb_index_stats WHERE database_name=DATABASE() AND table_name IN ('stores','audit_logs') AND stat_name='size' ORDER BY table_name,index_name");
 evidence.results.post_index_sizes=await sql("SELECT table_name,table_rows,data_length,index_length FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('stores','audit_logs')");
 // Cold buffer pool: clean restart before each; this does not flush the OS cache.
 for(const [name,tenant] of [['small',2],['large',1]]) {
   await stop(); await start(); pool=mysql.createPool(config);
   const conn=await pool.getConnection(); const [[before]]=await conn.query("SHOW GLOBAL STATUS LIKE 'Innodb_buffer_pool_reads'");
   const q='SELECT s.id,s.tenant_id AS tenantId,s.name,s.slug,s.description,s.currency,s.status,s.created_at AS createdAt,s.store_category_id AS categoryId,sc.name AS category,sc.slug AS categorySlug FROM stores s LEFT JOIN store_categories sc ON sc.id=s.store_category_id WHERE s.tenant_id=? ORDER BY s.name,s.id';
   const t=performance.now(); const [rows]=await conn.query(q,[tenant]); const ms=performance.now()-t;
   const [[after]]=await conn.query("SHOW GLOBAL STATUS LIKE 'Innodb_buffer_pool_reads'");
   const [explain]=await conn.query('EXPLAIN ANALYZE '+q,[tenant]); conn.release();
   evidence.results[`cold_${name}`]={tenant,rows:rows.length,elapsed_ms:+ms.toFixed(3),innodb_pages_read:Number(after.Value)-Number(before.Value),explain:explain.map(r=>Object.values(r)[0]).join('\n'),caveat:'cold InnoDB buffer pool after clean restart; OS page cache not cleared; EXPLAIN runs after measured query'};
 }
 // Deliberately reversed order for pairs of membership rows, coordinated after
 // the first lock; models unsafe multi-membership administration, not an API route.
 let arrivals=0, release; const gate=new Promise(r=>release=r);

 // Four independent pairs prevent first-lock contention at the barrier.
 await batch('tenant_memberships','tenant_id,user_id,role',Array.from({length:8},(_,i)=>[200,9001+i,'seller']));
 async function unsafePair(i) { const conn=await pool.getConnection(), base=9001+Math.floor(i/2)*2, ids=i%2?[base+1,base]:[base,base+1]; try { await conn.beginTransaction(); await conn.query('SELECT role FROM tenant_memberships WHERE tenant_id=200 AND user_id=? FOR UPDATE',[ids[0]]); if(++arrivals===8) release(); await Promise.race([gate,sleep(3000).then(()=>{throw Error('barrier timeout')})]); await conn.query('SELECT role FROM tenant_memberships WHERE tenant_id=200 AND user_id=? FOR UPDATE',[ids[1]]); await conn.query('UPDATE tenant_memberships SET role=role WHERE tenant_id=200 AND user_id IN (?,?)',ids); await conn.commit(); return 'commit'; } catch(e) { await conn.rollback(); return String(e.errno||e.message); } finally {conn.release();} }
 const before=await Promise.all(Array.from({length:8},(_,i)=>unsafePair(i)));
 const [status]=await sql('SHOW ENGINE INNODB STATUS'); evidence.results.innodb_status=status.Status;
 let retries=0; const after=await Promise.all(Array.from({length:8},async(_,i)=>{const base=9001+Math.floor(i/2)*2; try {await withTransaction(pool,async conn=>{for(const id of [base,base+1]) await conn.query('SELECT role FROM tenant_memberships WHERE tenant_id=200 AND user_id=? FOR UPDATE',[id]); await conn.query('UPDATE tenant_memberships SET role=role WHERE tenant_id=200 AND user_id IN (?,?)',[base,base+1]);},{onDeadlock:()=>retries++}); return 'commit';}catch(e){return String(e.errno||e.message)}}));
 let retryArrivals=0, retryRelease; const retryGate=new Promise(r=>retryRelease=r); let realRetries=0;
 const withRetries=await Promise.all(Array.from({length:8},async(_,i)=>{const base=9001+Math.floor(i/2)*2, ids=i%2?[base+1,base]:[base,base+1]; let attempt=0;
   try {await withTransaction(pool,async conn=>{attempt++; await conn.query('SELECT role FROM tenant_memberships WHERE tenant_id=200 AND user_id=? FOR UPDATE',[ids[0]]); if(attempt===1) {if(++retryArrivals===8) retryRelease(); await Promise.race([retryGate,sleep(3000).then(()=>{throw Error('retry barrier timeout')})]);} await conn.query('SELECT role FROM tenant_memberships WHERE tenant_id=200 AND user_id=? FOR UPDATE',[ids[1]]); await conn.query('UPDATE tenant_memberships SET role=role WHERE tenant_id=200 AND user_id IN (?,?)',ids);},{onDeadlock:()=>realRetries++}); return 'commit';}catch(e){return String(e.errno||e.message)} }));
 const count=a=>({commits:a.filter(x=>x==='commit').length,deadlocks_1213:a.filter(x=>x==='1213').length,timeouts_1205:a.filter(x=>x==='1205').length,other:a.filter(x=>!['commit','1213','1205'].includes(x))});
 evidence.results.concurrency={scenario:'8 simultaneous workers, four disjoint pairs of existing memberships, reverse first lock with barrier versus ascending user_id',before:count(before),after:count(after),after_retries_1213:retries,forced_deadlock_with_retry:count(withRetries),forced_deadlock_retries_1213:realRetries,invariant_violations:Number((await sql("SELECT COUNT(*) n FROM tenant_memberships WHERE tenant_id=200 AND user_id BETWEEN 9001 AND 9008 AND role<>'seller'"))[0].n)};
 // Exercise actual endpoints with real DB and forced server-side audit failure.
 const secret='db102-disposable-test-secret-only-123456'; http=createApp({db:pool,jwtSecret:secret}).listen(0,'127.0.0.1'); await new Promise(r=>http.once('listening',r)); const url=`http://127.0.0.1:${http.address().port}/api`;
 const token=jwt.sign({},secret,{subject:'1',algorithm:'HS256'}); const request=(path,method,body)=>fetch(url+path,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify(body)});
 await sql("UPDATE users SET platform_role='customer' WHERE id=2"); await sql("UPDATE tenant_memberships SET role='owner' WHERE tenant_id=1 AND user_id IN (1,2)");
 const concurrent=await Promise.all([request('/admin/users/1/memberships/1','PUT',{role:'seller'}),request('/admin/users/2/memberships/1','PUT',{role:'seller'})]);
 const selfDisable=await request('/admin/users/1/status','PATCH',{status:'disabled'}); assert.equal(selfDisable.status,409);
 const ownerCount=Number((await sql("SELECT COUNT(*) n FROM tenant_memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=1 AND m.role='owner' AND u.status='active'"))[0].n);
 assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,409]); assert.equal(ownerCount,1);
 await sql("UPDATE tenant_memberships SET role=IF(user_id=2,'owner','seller') WHERE tenant_id=1 AND user_id IN (1,2)");
 const ownerDisable=await request('/admin/users/2/status','PATCH',{status:'disabled'}); assert.equal(ownerDisable.status,409);
 await sql("INSERT INTO store_media (tenant_id,store_id,content_type,image_data) VALUES (1,1,'image/webp',?)",[Buffer.from('disposable')]);
 await sql("CREATE TRIGGER db102_fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='db102 injected audit failure'");
 const previous=(await sql('SELECT name FROM stores WHERE id=1'))[0].name;
 const patch=await request('/tenants/1/stores/1','PATCH',{name:'Changed',slug:'store-1',description:'special goods',currency:'USD'});
 const create=await request('/tenants/1/stores','POST',{name:'New store',slug:'db102-failure',description:'',currency:'USD'});
 const membership=await request('/admin/users/3/memberships/1','PUT',{role:'owner'});
 const statusChange=await request('/admin/tenants/1/status','PATCH',{status:'suspended'});
 const coverDelete=await request('/tenants/1/stores/1/cover','DELETE',{});
 const storeAfter=(await sql('SELECT name FROM stores WHERE id=1'))[0].name;
 const newCount=Number((await sql("SELECT COUNT(*) n FROM stores WHERE slug='db102-failure'"))[0].n);
 const memberAfter=(await sql('SELECT role FROM tenant_memberships WHERE tenant_id=1 AND user_id=3'))[0].role;
 const tenantStatus=(await sql('SELECT status FROM tenants WHERE id=1'))[0].status;
 const coverCount=Number((await sql('SELECT COUNT(*) n FROM store_media WHERE tenant_id=1 AND store_id=1'))[0].n);
 assert.equal(statusChange.status,500); assert.equal(coverDelete.status,500); assert.equal(tenantStatus,'active'); assert.equal(coverCount,1);
 assert.equal(patch.status,500); assert.equal(create.status,500); assert.equal(membership.status,500); assert.equal(previous,storeAfter); assert.equal(newCount,0); assert.equal(memberAfter,'seller');
 await sql('DROP TRIGGER db102_fail_audit');
 const membershipAudits=Number((await sql("SELECT COUNT(*) n FROM audit_logs WHERE entity_type='membership' AND tenant_id=1 AND action='membership_changed'"))[0].n); assert.equal(membershipAudits,1);
 const countStoreAudits=async()=>Number((await sql("SELECT COUNT(*) n FROM audit_logs WHERE tenant_id=1 AND entity_type='store' AND entity_id=1 AND action='store_updated'"))[0].n);
 const auditsBefore=await countStoreAudits();
 const editBody={name:'Verified Store',slug:'store-1',description:'special goods',currency:'USD'};
 const edit=await request('/tenants/1/stores/1','PATCH',editBody); const auditsAfter=await countStoreAudits();
 const noop=await request('/tenants/1/stores/1','PATCH',editBody); const auditsAfterNoop=await countStoreAudits();
 const crossTenant=await request('/tenants/2/stores/1','PATCH',editBody);
 assert.equal(edit.status,200); assert.equal(noop.status,200); assert.equal(crossTenant.status,403); assert.equal(auditsAfter-auditsBefore,1); assert.equal(auditsAfterNoop,auditsAfter);
 evidence.results.api={concurrent_owner_demotion_http:concurrent.map(r=>r.status),active_owners_after:ownerCount,self_disable_http:selfDisable.status,last_owner_disable_http:ownerDisable.status,successful_membership_audits:membershipAudits,successful_store_edit_http:edit.status,store_edit_audits:auditsAfter-auditsBefore,noop_extra_audits:auditsAfterNoop-auditsAfter,cross_tenant_http:crossTenant.status,forced_audit_failure_http:{store_patch:patch.status,store_create:create.status,membership:membership.status,tenant_status:statusChange.status,cover_delete:coverDelete.status},rollback:{store_unchanged:previous===storeAfter,new_store_absent:newCount===0,membership_unchanged:memberAfter==='seller',tenant_status_unchanged:tenantStatus==='active',cover_preserved:coverCount===1}};
 evidence.results.index_usage=await sql("SELECT object_name,index_name,count_read,count_write FROM performance_schema.table_io_waits_summary_by_index_usage WHERE object_schema=DATABASE() AND object_name IN ('tenants','stores','users','tenant_memberships','audit_logs','store_media','store_categories') ORDER BY object_name,index_name");
 // Kill only the child server created above. This tests process crash recovery,
 // not power failure, storage-controller behavior, or production durability.
 await sql("INSERT INTO audit_logs (entity_type,action) VALUES ('db102','committed_before_crash')");
 const pending=await pool.getConnection(); await pending.beginTransaction();
 await pending.query("INSERT INTO audit_logs (entity_type,action) VALUES ('db102','uncommitted_before_crash')");
 const exited=new Promise(r=>server.once('exit',r)); server.kill('SIGKILL'); await exited;
 pending.release(); await pool.end(); pool=null; await start(); pool=mysql.createPool(config);
 const recovery=await sql("SELECT action,COUNT(*) n FROM audit_logs WHERE entity_type='db102' GROUP BY action");
 const persisted=Object.fromEntries(recovery.map(row=>[row.action,Number(row.n)]));
 assert.equal(persisted.committed_before_crash,1); assert.equal(persisted.uncommitted_before_crash||0,0);
 evidence.results.crash_recovery={method:'SIGKILL of script-owned socket-only server with one committed and one uncommitted audit insert; restart same temporary datadir',committed_rows:persisted.committed_before_crash,uncommitted_rows:persisted.uncommitted_before_crash||0,caveat:'process crash only; not a power loss test'};
 evidence.finished=new Date().toISOString(); await mkdir(resolve(output,'..'),{recursive:true}); await writeFile(output,JSON.stringify(evidence,null,2)+'\n'); console.log(`Evidence written to ${output}`);
} finally { if(http) await new Promise(r=>http.close(r)); await stop(); await rm(dir,{recursive:true,force:true}); }
