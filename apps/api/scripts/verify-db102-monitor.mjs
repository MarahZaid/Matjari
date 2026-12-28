// T09 real API/DB monitoring exercise. Only a private completion lab is accepted.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, realpathSync, statSync } from 'node:fs';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { createRedisServices } from '../src/redis.js';
import { createMonitoring, instrumentDatabase } from '../src/monitoring.js';
const lab=process.argv[2];
assert.match(lab ?? '',/^\/[A-Za-z0-9_./-]+$/);
assert.equal(realpathSync(lab),lab);
assert.equal(statSync(lab).mode & 0o077,0);
for(const s of ['mysql.sock','redis.sock']) assert(statSync(lab+'/'+s).isSocket());
const marker=JSON.parse(readFileSync(lab+'/identity.json','utf8'));
assert.equal(marker.data,lab+'/data');
const options={socketPath:lab+'/mysql.sock',database:'matjari_completion_lab',supportBigNumbers:true,bigNumberStrings:true};
const root=mysql.createPool({...options,user:'root',connectionLimit:6});
let appDb, monitorDb, redis, monitor, server, a, b, appUser, monUser, adminEmail;
const restoreUsers=[];
const evidence={samples:[],health:[],alerts:[],sql:{},checks:[]};
const save=()=>writeFileSync(lab+'/evidence/t09-monitor.json',JSON.stringify(evidence,null,2)+'\n');
const pass=label=>{console.log('PASS:',label);evidence.checks.push(label);save();};
const row=async(db,sql,params=[])=> (await db.query(sql,params))[0][0];
const sample=async(label)=>{
  const result=await monitor.sample();
  evidence.samples.push({label,...result});
  const alerts=monitor.alerts({page:1,pageSize:50});
  evidence.alerts.push({label,...alerts});
  save(); console.log(label,JSON.stringify(result.database),JSON.stringify(alerts.alerts));
  return {result,alerts};
};
try {
  const identity=await row(root,'SELECT @@skip_networking AS isolated,@@datadir AS datadir');
  assert.equal(Number(identity.isolated),1);assert.equal(identity.datadir,lab+'/data/');
  assert.equal((await row(root,'SELECT token FROM matjari_completion_control.identity')).token,marker.identity);
  assert.equal(Number((await row(root,'SELECT COUNT(*) AS n FROM products WHERE id IN(1,2)')).n),2);
  await root.query("UPDATE performance_schema.setup_consumers SET ENABLED='YES' WHERE NAME IN ('global_instrumentation','thread_instrumentation','statements_digest','events_statements_current','events_statements_history_long')");
  await root.query("UPDATE performance_schema.setup_instruments SET ENABLED='YES',TIMED='YES' WHERE NAME LIKE 'statement/%'");
  await root.query("SET GLOBAL innodb_monitor_enable='lock_deadlocks'");
  // Use distinct least-privilege DB principals; random credentials never exported.
  const suffix=randomUUID().replaceAll('-','').slice(0,12);
  appUser='lab_api_'+suffix; monUser='lab_mon_'+suffix;
  const appPass=randomUUID(),monPass=randomUUID();
  await root.query("CREATE USER ?@'localhost' IDENTIFIED BY ?",[appUser,appPass]);
  await root.query("CREATE USER ?@'localhost' IDENTIFIED BY ?",[monUser,monPass]);
  // Name components generated internally; no input interpolation.
  await root.query("GRANT SELECT ON matjari_completion_lab.* TO ?@'localhost'",[appUser]);
  await root.query("GRANT SELECT ON performance_schema.data_lock_waits TO ?@'localhost'",[monUser]);
  await root.query("GRANT PROCESS ON *.* TO ?@'localhost'",[monUser]);
  appDb=mysql.createPool({...options,user:appUser,password:appPass,connectionLimit:4});
  // Monitor account has no application schema access, so do not select it.
  const {database,...monitorOptions}=options;
  monitorDb=mysql.createPool({...monitorOptions,user:monUser,password:monPass,connectionLimit:3});
  const email='monitor-'+suffix+'@db102.invalid',password=randomUUID(); adminEmail=email;
  await root.execute("INSERT INTO users(full_name,email,password_hash,platform_role,status) VALUES ('Synthetic monitor admin',?,?,'platform_admin','active')",[email,await bcrypt.hash(password,12)]);
  redis=await createRedisServices(lab+'/redis.sock','db102-monitor:'+suffix);
  monitor=createMonitoring({monitoringDb:monitorDb,redis});
  const instrumented=instrumentDatabase(appDb,monitor);
  const app=createApp({db:appDb,redis,monitoring:monitor,jwtSecret:randomUUID()+randomUUID(),publicEventsEnabled:false,logError:()=>{}});
  server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const request=async(path,token,body)=>{
    const response=await fetch(base+path,{method:body?'POST':'GET',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    return {status:response.status,body:await response.json()};
  };
  const health=await request('/api/health');evidence.health.push({label:'healthy',...health});
  assert.equal(health.status,200);assert.equal(health.body.checks.mysql,'up');assert.equal(health.body.checks.redis,'up');
  const unauthorized=await request('/api/admin/monitoring/summary');assert.equal(unauthorized.status,401);
  const login=await request('/api/auth/login',null,{email,password});assert.equal(login.status,200);
  const token=login.body.token; // Never printed or saved.
  await wait(50);let s=await sample('baseline');assert.equal(s.result.database.available,true);
  const summary=await request('/api/admin/monitoring/summary',token);assert.equal(summary.status,200);
  assert.equal(summary.body.database.available,true);
  pass('MySQL and Redis health; admin-only endpoint; dedicated monitor privileges');
  // Read-only application compatibility on generated data. Temporarily enable
  // two synthetic accounts in this disposable lab; restore exact original values.
  const owner=await row(root,"SELECT id,email,password_hash,CAST(updated_at AS CHAR) AS updated_at FROM users WHERE id=1");
  const buyer=await row(root,"SELECT u.id,u.email,u.password_hash,CAST(u.updated_at AS CHAR) AS updated_at FROM orders o JOIN customers c ON c.id=o.customer_id JOIN users u ON u.id=c.user_id WHERE o.id=1");
  assert(owner && buyer);
  async function loginFixture(user) {
    restoreUsers.push(user);
    const secret=randomUUID();
    await root.execute('UPDATE users SET password_hash=? WHERE id=?',[await bcrypt.hash(secret,12),user.id]);
    const response=await request('/api/auth/login',null,{email:user.email,password:secret});
    assert.equal(response.status,200);return response.body.token;
  }
  const ownerToken=await loginFixture(owner),buyerToken=await loginFixture(buyer);
  const compatibility=[];
  async function timedRequest(path,access) {
    const started=performance.now();const response=await request(path,access);
    compatibility.push({path,status:response.status,wallMs:performance.now()-started});
    return response;
  }
  const catalogue=await timedRequest('/api/stores/db102-store-1/products?limit=5');
  assert.equal(catalogue.status,200);assert(catalogue.body.products.length>0);
  const salesPath='/api/tenants/1/stores/1/analytics/sales?from=2026-01-01&to=2026-12-27';
  const sales=await timedRequest(salesPath,ownerToken);assert.equal(sales.status,200);
  const expectedOrders=Number((await row(root,'SELECT COUNT(*) AS n FROM orders WHERE tenant_id=1 AND store_id=1')).n);
  assert.equal(sales.body.totals.reduce((n,x)=>n+Number(x.orders),0),expectedOrders);
  assert.equal((await timedRequest(salesPath.replace('/1/stores/1/','/2/stores/2/'),ownerToken)).status,403);
  const history=await timedRequest('/api/customer/orders?limit=10',buyerToken);
  assert.equal(history.status,200);assert(history.body.orders.length>0);
  assert.equal((await timedRequest('/api/admin/monitoring/summary',buyerToken)).status,403);
  const events=await timedRequest('/api/admin/analytics/events?from=2026-06-01&to=2026-06-30',token);
  assert.equal(events.status,200);
  assert.equal(events.body.totalEvents,Number((await row(root,"SELECT COUNT(*) AS n FROM events WHERE event_time>='2026-06-01' AND event_time<'2026-07-01'")).n));
  writeFileSync(lab+'/evidence/t03-api-compatibility.json',JSON.stringify({scope:'Read-only API smoke on generated local data; search engine disabled, not full scale checkout/performance proof',expectedOrders,observations:compatibility},null,2)+'\n');
  pass('Generated products, customer histories, scoped merchant sales, analytics and RBAC through actual API');
  await sample('post-compatibility-baseline');

  // A slow completed DB query through the actual instrumentation + HTTP workload.
  await instrumented.query('SELECT SLEEP(0.30) AS db102_slow_probe');
  await Promise.all(Array.from({length:5},()=>request('/api/health')));
  await wait(500);s=await sample('slow-query');
  assert(s.result.database.latencyP95Ms>=250);assert(s.result.database.threadsConnected>=1);
  assert(s.result.database.queriesPerSecond>0);
  evidence.sql.slowDigest=(await root.query("SELECT DIGEST_TEXT,COUNT_STAR,SUM_TIMER_WAIT,MAX_TIMER_WAIT FROM performance_schema.events_statements_summary_by_digest WHERE DIGEST_TEXT LIKE '%db102_slow_probe%' ORDER BY MAX_TIMER_WAIT DESC LIMIT 5"))[0];
  assert(evidence.sql.slowDigest.length>0);
  pass('Measured DB latency, traffic, connections, and Performance Schema slow digest');
  // Real lock wait: hold one row while a second connection requests the same lock.
  a=await root.getConnection();b=await root.getConnection();
  await a.query('SET SESSION innodb_lock_wait_timeout=30');await b.query('SET SESSION innodb_lock_wait_timeout=30');
  await a.beginTransaction();await b.beginTransaction();
  await a.query('SELECT id FROM products WHERE id=1 FOR UPDATE');
  const blocked=b.query('SELECT id FROM products WHERE id=1 FOR UPDATE').then(()=>({ok:true}),error=>({ok:false,code:error.code}));
  for(let i=0;i<20;i++){
    if(Number((await row(root,'SELECT COUNT(*) AS n FROM performance_schema.data_lock_waits')).n)>0) break;
    await wait(250);
  }
  s=await sample('lock-wait-start');assert(s.result.database.lockWaits>=1);
  await wait(5100);await sample('lock-wait-5s');
  await wait(5100);s=await sample('lock-wait-10s');
  for (let i=0; i<4 && !s.alerts.alerts.some(x=>x.rule==='lock_waits'&&x.state==='firing'); i++) {
    await wait(2000);
    s=await sample('lock-wait-confirm-'+(i+1));
    assert(s.result.database.lockWaits>=1);
  }
  assert(s.alerts.alerts.some(x=>x.rule==='lock_waits'&&x.state==='firing'));
  await a.rollback();assert((await blocked).ok);await b.rollback();
  await wait(500);s=await sample('lock-wait-cleared');
  assert.equal(s.result.database.lockWaits,0);
  assert(s.alerts.alerts.some(x=>x.rule==='lock_waits'&&x.state==='resolved'));
  pass('Real lock-wait alert fired and resolved; no data writes');
  // Opposing row locks purely to exercise monitoring; not a T05 benchmark.
  const before=Number(s.result.database.deadlocks);
  await a.beginTransaction();await b.beginTransaction();
  await a.query('SELECT id FROM products WHERE id=1 FOR UPDATE');
  await b.query('SELECT id FROM products WHERE id=2 FOR UPDATE');
  const d1=a.query('SELECT id FROM products WHERE id=2 FOR UPDATE');
  const d2=b.query('SELECT id FROM products WHERE id=1 FOR UPDATE');
  const outcomes=await Promise.allSettled([d1,d2]);
  assert(outcomes.some(x=>x.status==='rejected'&&x.reason.errno===1213));
  await a.rollback();await b.rollback();
  evidence.sql.deadlockStatus=(await root.query('SHOW ENGINE INNODB STATUS'))[0][0].Status;
  await wait(500);s=await sample('deadlock-observed');
  assert(s.result.database.deadlocks>before);
  assert(s.alerts.alerts.some(x=>x.rule==='deadlocks'&&x.state==='firing'));
  await wait(500);await sample('deadlock-cleared');
  pass('Real MySQL deadlock counter increment and alert');
  // Pause only the private Redis server: independent of all real services.
  assert.equal(execFileSync('redis-cli',['-s',lab+'/redis.sock','CLIENT','PAUSE','20000','ALL'],{encoding:'utf8'}).trim(),'OK');
  const degraded=await request('/api/health');evidence.health.push({label:'redis-paused',...degraded});assert.equal(degraded.status,503);
  s=await sample('redis-unavailable');assert(s.alerts.alerts.some(x=>x.rule==='redis_unavailable'&&x.state==='firing'));
  await wait(21000);
  const recovered=await request('/api/health');evidence.health.push({label:'redis-recovered',...recovered});assert.equal(recovered.status,200);
  s=await sample('redis-recovered');assert(s.alerts.alerts.some(x=>x.rule==='redis_unavailable'&&x.state==='resolved'));
  const apiAlerts=await request('/api/admin/monitoring/alerts',token);assert.equal(apiAlerts.status,200);
  assert(apiAlerts.body.alerts.some(x=>x.rule==='lock_waits'&&x.state==='resolved'));
  evidence.apiAlerts=apiAlerts.body;
  pass('Actual Redis failure and recovery; real HTTP monitoring alert history');
  evidence.success=true;save();
} catch(error) {
  evidence.success=false;evidence.failure=error.message;save();throw error;
} finally {
  // Only owned private connections and processes.
  for(const c of [a,b]) if(c){try{await c.rollback();}catch{}c.release();}
  monitor?.stop();if(server) await new Promise(resolve=>server.close(resolve));
  redis?.close();await appDb?.end();await monitorDb?.end();
  try {
    for(const u of restoreUsers) await root.execute('UPDATE users SET password_hash=?,updated_at=? WHERE id=?',[u.password_hash,u.updated_at,u.id]);
    if(adminEmail) await root.execute('DELETE FROM users WHERE email=?',[adminEmail]);
    if(appUser) await root.query("DROP USER IF EXISTS ?@'localhost'",[appUser]);
    if(monUser) await root.query("DROP USER IF EXISTS ?@'localhost'",[monUser]);
  } finally {await root.end();}

}
