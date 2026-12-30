import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { salesRange } from '../src/merchant.js';
import { createMonitoring, healthChecks } from '../src/monitoring.js';

const secret='final-backend-unit-test-secret-123456';
const roles={'1':'customer','2':'platform_admin','3':'customer'};
async function setup(t, { execute = async()=>{throw new Error('Unexpected SQL');}, conn, redis=null, monitoring, query=async()=>[[{ok:1}]] }={}) {
  const db={ query, async execute(sql,params) {
    if (sql.includes('FROM users WHERE id = ?')) {
      const role=roles[params[0]];
      return [role ? [{id:params[0],platformRole:role,status:'active'}]:[]];
    }
    return execute(sql,params);
  }, async getConnection(){return conn;} };
  const app=createApp({db,jwtSecret:secret,redis,monitoring,logError:()=>{}});
  const server=app.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const token=user=>jwt.sign({},secret,{subject:user,jwtid:'session-'+user,expiresIn:'1h'});
  async function request(path,{user='1',method='GET',body}={}) {
    const res=await fetch('http://127.0.0.1:'+server.address().port+path,{method,
      headers:{...(user && {authorization:'Bearer '+token(user)}),...(body && {'content-type':'application/json'})},
      ...(body && {body:JSON.stringify(body)})});
    return {status:res.status,body:res.status===204?null:await res.json(),headers:res.headers};
  }
  return request;
}
function transaction(execute,query=async()=>{throw new Error('Unexpected query');}) {
  const calls=[];
  return {calls,async execute(sql,params){return execute(sql,params);},
    query:sql=>sql==='SET TRANSACTION ISOLATION LEVEL READ COMMITTED'?[{}]:query(sql),
    async beginTransaction(){calls.push('begin');},async commit(){calls.push('commit');},
    async rollback(){calls.push('rollback');},release(){calls.push('release');}};
}
const salesPath='/api/tenants/10/stores/11/analytics/sales';

test('C-01 validates inclusive calendar dates, default 30 days and maximum 366',()=>{
  assert.deepEqual(salesRange({},Date.parse('2026-12-27T12:00:00Z')),{from:'2026-11-28',to:'2026-12-27'});
  assert.deepEqual(salesRange({from:'2024-01-01',to:'2024-12-31'}),{from:'2024-01-01',to:'2024-12-31'});
  for(const q of [{from:'2026-02-29'},{to:'2024-12-31',from:'2023-12-31'},{from:'2025-01-02',to:'2025-01-01'},{extra:'1'},{to:['2025-01-01']}]) assert.equal(salesRange(q),null);
});

test('C-01 aggregates with tenant/store/date bounds, exact decimals and authorization',async t=>{
  const data=[
    [{part:'daily',position:0,date:'2026-12-01',status:null,currency:'ILS',orders:'2',cancelledOrders:null,grossSales:'12.50',paidSales:null,averageOrder:null},
      {part:'status',position:1,date:null,status:'pending',currency:null,orders:'1',cancelledOrders:null,grossSales:null,paidSales:null,averageOrder:null},
      {part:'status',position:6,date:null,status:'cancelled',currency:null,orders:'1',cancelledOrders:null,grossSales:null,paidSales:null,averageOrder:null},
      {part:'totals',position:0,date:null,status:null,currency:'ILS',orders:'2',cancelledOrders:'1',grossSales:'12.50',paidSales:'0.00',averageOrder:'12.50'}],
    [{productId:'90',name:'Notebook',currency:'ILS',units:'2',grossSales:'12.50'}]
  ];
  let store=true,member=true,aggregate=0,totals=false;
  const conn=transaction(async(sql,params)=>{
    if(sql.includes('FROM information_schema.tables')) return [[{present:1}]];
    if(sql.includes('FROM order_totals_state')) return [totals?[{id:1}]:[]];
    if(totals&&sql.includes('FROM order_total_changes')) {
      // Every table of the totals carries the scope and the dates; orders is not read at all.
      const products=aggregate===1, scoped=(table,p='')=>new RegExp(`FROM ${table}(?: c)?(?: FORCE INDEX \\(PRIMARY\\))?(?: (?:STRAIGHT_)?JOIN .*)? WHERE ${p}tenant_id = CAST\\(\\? AS UNSIGNED\\) AND ${p}store_id = CAST\\(\\? AS UNSIGNED\\) AND ${p}order_date >= \\? AND ${p}order_date <= \\?`);
      assert.match(sql,scoped(products?'product_daily_sales':'order_daily_totals')); assert.match(sql,scoped('order_total_changes',products?'c\\.':''));
      assert.doesNotMatch(sql,/FROM orders/); const scope=['10','11','2026-12-01','2026-12-31'];
      if(products) {assert.match(sql,/i\.tenant_id = c\.tenant_id AND i\.store_id = c\.store_id AND i\.order_id = c\.order_id/);assert.match(sql,/c\.status <> 'cancelled'/);assert.match(sql,/LIMIT 10/);}
      assert.deepEqual(params,[...scope,...scope,...(products?['10','11']:[])]);
      return [data[aggregate++]];
    }
    if(sql.includes('FROM tenant_memberships')) {assert.deepEqual(params,['10','1']);return [member?[{role:'owner'}]:[]];}
    if(sql.startsWith('SELECT id FROM stores')) {assert.deepEqual(params,['10','11']);return [store?[{id:'11'}]:[]];}
    assert.match(sql,/o.tenant_id=CAST\(\? AS UNSIGNED\) AND o.store_id=CAST\(\? AS UNSIGNED\)/);
    assert.match(sql,/o.placed_at >= \?.*o.placed_at < DATE_ADD\(\?, INTERVAL 1 DAY\)/s);
    // The top products query also scopes its product names to the same tenant and store.
    assert.deepEqual(params,['10','11','2026-12-01','2026-12-31',...(aggregate===1 ? ['10','11'] : [])]);
    if(aggregate===0) {assert.equal(sql.match(/FROM orders/g).length,1,'the orders are read once for all three figures');assert.match(sql,/status <> 'cancelled'/); assert.match(sql,/payment_status='paid'/);}
    if(aggregate===1) {assert.match(sql,/i.tenant_id=o.tenant_id AND i.store_id=o.store_id/);assert.match(sql,/p.tenant_id=CAST\(\? AS UNSIGNED\) AND p.store_id=CAST\(\? AS UNSIGNED\)/);assert.match(sql,/LIMIT 10/);}
    return [data[aggregate++]];
  });
  const request=await setup(t,{conn});
  const path=salesPath+'?from=2026-12-01&to=2026-12-31';
  assert.equal((await request(path,{user:null})).status,401);
  assert.equal((await request(path+'&foo=x')).status,400);
  const {status,body}=await request(path);
  assert.equal(status,200);
  assert.deepEqual(body,{from:'2026-12-01',to:'2026-12-31',
    totals:[{currency:'ILS',orders:2,cancelledOrders:1,grossSales:'12.50',paidSales:'0.00',averageOrder:'12.50'}],
    ordersByStatus:[{status:'pending',count:1},{status:'cancelled',count:1}],
    daily:[{date:'2026-12-01',currency:'ILS',orders:2,grossSales:'12.50'}],
    topProducts:[{productId:'90',name:'Notebook',currency:'ILS',units:2,grossSales:'12.50'}]});
  assert.deepEqual(conn.calls,['begin','commit','release']);
  store=false; assert.equal((await request(path)).status,404);
  member=false; assert.equal((await request(path)).status,403);
  assert.equal(aggregate,2);
  store=member=totals=true; aggregate=0;
  assert.deepEqual((await request(path)).body,body); assert.equal(aggregate,2);
  store=false; assert.equal((await request(path)).status,404); member=false; assert.equal((await request(path)).status,403); assert.equal(aggregate,2);
});

test('C-02 onboarding creates owner and store plus audit rows atomically, rejects escalation and duplicate ownership',async t=>{
  let existing=false, auditFailure=false, duplicateSlug=false, nextId=100, auditRows=0;
  const conn=transaction(async(sql,params)=>{
    if(sql.startsWith('SELECT status, platform_role')) return [[{status:'active',platform_role:'customer'}]];
    if(sql.startsWith('SELECT tenant_id FROM tenant_memberships')) return [existing?[{tenant_id:'10'}]:[]];
    if(sql.startsWith('SELECT id FROM store_categories')) return [[{id:'3'}]];
    if(sql.startsWith('INSERT INTO tenants')) {assert.equal(params[0],'Business'); return [{}];}
    if(sql.startsWith('INSERT INTO tenant_memberships')) {assert.deepEqual(params,['100','1']);assert.match(sql,/'owner'/);return [{}];}
    if(sql.startsWith('INSERT INTO stores')) {
      assert.deepEqual(params,['100','Store','my-store','USD','3']);
      if(duplicateSlug) throw Object.assign(new Error("Duplicate entry for key 'stores.uq_stores_slug'"),{code:'ER_DUP_ENTRY'});
      return [{}];
    }
    if(sql.startsWith('INSERT INTO audit_logs')) {if(auditFailure) throw Error('audit failure');auditRows++;return [{}];}
    throw Error('Unexpected SQL '+sql);
  },async()=>[[{id:String(nextId++)}]]);
  const request=await setup(t,{conn});
  const body={businessName:'Business',storeName:'Store',storeSlug:'my-store',currency:'USD',storeCategoryId:'3'};
  const path='/api/merchant/onboarding';
  const post=(body,user='1')=>request(path,{method:'POST',body,user});
  assert.equal((await post({...body,role:'platform_admin'})).status,400);
  assert.equal((await post(body,'2')).status,403);
  assert.equal((await post(body,null)).status,401);
  let result=await post(body);
  assert.equal(result.status,201); assert.equal(result.body.tenant.role,'owner'); assert.equal(result.body.store.tenantId,'100');
  assert.equal(auditRows,3); assert.deepEqual(conn.calls,['begin','commit','release']);
  existing=true;
  result=await post(body); assert.equal(result.status,409);assert.equal(result.body.error,'You already own a business');
  existing=false; nextId=100; duplicateSlug=true;
  result=await post(body);assert.equal(result.status,409);assert.equal(result.body.error,'Store slug already exists');
  assert.deepEqual(conn.calls.slice(-2),['rollback','release']);
  duplicateSlug=false; nextId=100; auditFailure=true;
  assert.equal((await post(body)).status,500);assert.deepEqual(conn.calls.slice(-2),['rollback','release']);
});

test('C-03 C-06 health uses actual probes; Redis revocation and outage fail closed',async t=>{
  let up=true; const sessions=new Set(['session-1','session-2']);
  const redis={ping:async()=>up,validateSession:async id=>{if(!up)throw Error('unavailable');return sessions.has(id);},
    destroySession:async id=>{if(!up)throw Error('unavailable');sessions.delete(id);}};
  const request=await setup(t,{redis,execute:async sql=>{if(sql.includes('FROM tenant_memberships'))return [[]];throw Error('unexpected');}});
  assert.equal((await request('/api/health',{user:null})).body.checks.redis,'up');
  assert.equal((await request('/api/auth/me')).status,200);
  assert.equal((await request('/api/auth/logout',{method:'POST'})).status,204);
  assert.equal((await request('/api/auth/me')).status,401);
  assert.equal((await request('/api/auth/me',{user:'2'})).status,200);
  up=false;
  assert.equal((await request('/api/health',{user:null})).status,503);
  assert.equal((await request('/api/auth/me',{user:'2'})).status,503);
  assert.equal((await request('/api/auth/logout',{method:'POST',user:'2'})).status,503);
  const down=await healthChecks({query:async()=>{throw Error('secret host');}},null,null);
  assert.equal(down.success,false);assert.equal(down.checks.mysql,'down');assert.equal(down.checks.redis,'disabled');
  assert(!JSON.stringify(down).includes('secret host'));
});

test('C-04 C-05 monitoring derives rates, handles unavailable metrics and tracks firing/resolved alerts',async t=>{
  let now=0, questions=100, deadlocks=0, wait=1;
  const monitoringDb={async query({sql}){
    if(sql.startsWith('SHOW GLOBAL STATUS')) return [[
      ['Questions',questions],['Threads_connected',14],['Innodb_deadlocks',deadlocks],
      ['Com_commit',questions/10],['Com_rollback',0],
      ['Innodb_buffer_pool_read_requests',questions*10],['Innodb_buffer_pool_reads',questions/10]
    ].map(([Variable_name,Value])=>({Variable_name,Value:String(Value)}))];
    if(sql.includes('max_connections'))return [[{value:100}]];
    if(sql.includes('data_lock_waits'))return [[{value:wait}]];
    throw Error('not granted');
  }};
  const monitor=createMonitoring({monitoringDb,clock:()=>now});
  for(let i=0;i<3;i++){now+=5000;questions+=50;monitor.recordQuery(10,false);monitor.recordQuery(20,true);await monitor.sample();}
  const m=monitor.summary();
  assert.equal(m.database.queriesPerSecond,10);assert.equal(m.database.transactionsPerSecond,1);
  assert.equal(m.database.latencyP95Ms,20);assert.equal(m.database.errorsPerSecond,.2);
  assert.equal(m.database.longestTransactionSeconds,null);assert.equal(m.database.deadlocks,0);
  assert.equal(m.history.length,3);
  assert.equal(monitor.alerts({page:1,pageSize:20,state:'firing'}).alerts[0].rule,'lock_waits');
  wait=0;deadlocks++;now+=5000;questions+=50;await monitor.sample();
  const request=await setup(t,{monitoring:monitor});
  assert.equal((await request('/api/admin/monitoring/summary')).status,403);
  assert.equal((await request('/api/admin/monitoring/alerts',{user:null})).status,401);
  assert.equal((await request('/api/admin/monitoring/alerts?pageSize=51',{user:'2'})).status,400);
  assert.equal((await request('/api/admin/monitoring/summary',{user:'2'})).body.database.deadlocks,1);
  const resolved=(await request('/api/admin/monitoring/alerts?state=resolved',{user:'2'})).body;
  assert.equal(resolved.alerts[0].rule,'lock_waits');assert.ok(resolved.alerts[0].resolvedAt);assert.equal(resolved.firing,1);
  const disabled=createMonitoring({clock:()=>now});
  now+=5000;await disabled.sample();
  assert.deepEqual(disabled.summary().database,{available:false});
});

test('C-09 admin tenant/store paging binds count and offset, preserves legacy response and RBAC',async t=>{
  const queries=[];
  const request=await setup(t,{execute:async(sql,params)=>{
    queries.push([sql,params]);
    return sql.startsWith('SELECT COUNT')?[[{total:'25'}]]:[[{id:'10',name:'Store'}]];
  }});
  for(const resource of ['tenants','stores']){
    const path='/api/admin/'+resource;
    assert.equal((await request(path)).status,403);
    assert.equal((await request(path+'?page=2&page=3',{user:'2'})).status,400);
    let result=await request(path+'?search=hello&page=2&pageSize=10',{user:'2'});
    assert.equal(result.status,200);assert.equal(result.body.total,25);assert.equal(result.body.page,2);
    assert.deepEqual(queries.at(-1)[1],['%hello%',10,10]);
    assert.deepEqual(queries.at(-2)[1],['%hello%']);
    result=await request(path,{user:'2'});assert.deepEqual(Object.keys(result.body),[resource]);
    assert.match(queries.at(-1)[0],/ORDER BY name, id$/);
    for(const [query,order] of [['sort=id','id'],['sort=id&direction=desc','id DESC'],['sort=created&direction=desc','created_at DESC, id'],
      ['sort=status&direction=asc','status, id'],['direction=desc','name DESC, id']]) {
      assert.equal((await request(path+'?page=1&'+query,{user:'2'})).status,200);
      assert.ok(queries.at(-1)[0].endsWith('ORDER BY '+order+' LIMIT ? OFFSET ?'),query);
    }
    const before=queries.length;
    for(const query of ['sort=slug','sort=toString','sort=name;','sort=id&sort=name','direction=down','direction=asc&direction=desc'])
      assert.equal((await request(path+'?'+query,{user:'2'})).status,400,query);
    assert.equal(queries.length,before);
  }
});

test('C-10 admin order audit only exposes valid status transitions',async t=>{
  const request=await setup(t,{execute:async(sql)=>{
    if(sql.includes('COUNT(*)'))return [[{total:1}]];
    return [[{entityType:'order',action:'order_status_changed',details:{from:'pending',to:'confirmed',address:'private',token:'secret'}}]];
  }});
  const {body}=await request('/api/admin/audit-logs',{user:'2'});
  assert.deepEqual(body.logs[0].details,{from:'pending',to:'confirmed'});
});

test('C-15 product audit rows expose field names and quantities, never values or free text',async t=>{
  const rows=[
    ['product_updated',{storeId:'11',changedFields:['price','name','price','cost','__proto__',7],name:'private',price:'9.99'},{storeId:'11',changedFields:['price','name']}],
    ['inventory_adjusted',{storeId:'11',movementId:'5',quantityDelta:-3,beforeOnHand:10,afterOnHand:7,note:'private'},{storeId:'11',quantityDelta:-3,beforeOnHand:10,afterOnHand:7}],
    ['inventory_adjusted',{storeId:'<b>',quantityDelta:'3; private',beforeOnHand:1.5,afterOnHand:null},{}],
    ['product_created',{storeId:'11',initialQuantity:0,quantityDelta:4},{storeId:'11',initialQuantity:0}],
    ['product_media_replaced',{storeId:'11',mediaId:'9',fileName:'private.png'},{storeId:'11'}],
    ['product_deleted',{storeId:11},{}],
  ];
  const request=await setup(t,{execute:async sql=>sql.includes('COUNT(*)')?[[{total:rows.length}]]:
    [rows.map(([action,details])=>({entityType:'product',action,details}))]});
  const {body}=await request('/api/admin/audit-logs',{user:'2'});
  assert.deepEqual(body.logs.map(log=>log.details),rows.map(([,,safe])=>safe));
  assert(!JSON.stringify(body).includes('private'));
});

test('C-04 deadlocks come from the InnoDB metric when the server has no status variable, else stay null',async()=>{
  let now=0, metric=4, granted=true;
  const monitoringDb={async query({sql}){
    if(sql.startsWith('SHOW GLOBAL STATUS')) return [[{Variable_name:'Questions',Value:'1'}]];
    if(/INNODB_METRICS WHERE NAME='lock_deadlocks'/.test(sql)) {if(!granted)throw Error('not granted');return [metric===null?[]:[{value:String(metric)}]];}
    return [[{value:0}]];
  }};
  const monitor=createMonitoring({monitoringDb,clock:()=>now});
  const sample=async()=>{now+=5000;await monitor.sample();return monitor.summary().database;};
  assert.equal((await sample()).deadlocks,4);
  metric=6;
  const second=await sample();
  assert.equal(second.deadlocks,6);assert.equal(second.deadlocksPerSecond,.4);
  assert.equal(monitor.alerts({page:1,pageSize:20,state:'firing'}).alerts[0].rule,'deadlocks');
  metric=null;assert.equal((await sample()).deadlocks,null);
  granted=false;assert.equal((await sample()).deadlocks,null);
});

function clockLab() {
  const state={now:1_800_000_000_000,questions:0,deadlocks:0,wait:0,granted:true};
  const monitoringDb={async query({sql}){
    if(sql.startsWith('SHOW GLOBAL STATUS')) return [[['Questions',state.questions],['Innodb_deadlocks',state.deadlocks],['Innodb_row_lock_current_waits',state.wait]]
      .map(([Variable_name,Value])=>({Variable_name,Value:String(Value)}))];
    if(sql.includes('data_lock_waits')&&!state.granted)throw Error('not granted');
    return [[{value:sql.includes('data_lock_waits')?state.wait:0}]];
  }};
  const monitor=createMonitoring({monitoringDb,clock:()=>state.now});
  const tick=async(ms=5000)=>{state.now+=ms;state.questions+=50;return monitor.sample();};
  const alert=rule=>monitor.alerts({page:1,pageSize:50}).alerts.find(a=>a.rule===rule);
  return {state,monitor,tick,alert};
}

test('C-04 monitoring keeps sampling after the wall clock is set back',async()=>{
  for(const jump of [-6000,-60_000,-3_600_000]) {
    const {state,monitor,tick}=clockLab();
    await tick();await tick();
    state.now+=jump;
    const first=await tick();
    assert.equal(first.history.length,3,`sampled at once after ${jump} ms`);
    assert.equal(first.sampledAt,new Date(state.now).toISOString());
    assert.equal(first.database.queriesPerSecond,10,'one normal interval is assumed');
    assert.equal((await tick()).database.queriesPerSecond,10);
    assert.equal(monitor.summary().history.length,4);
  }
  const {tick}=clockLab();await tick();
  assert.equal((await tick(0)).history.length,1,'no time passed, no new sample');
});

test('C-05 alerts survive a clock that is set back: duration, deadlocks, lock-wait fallback and resolution',async()=>{
  const {state,tick,alert}=clockLab();
  state.granted=false; // lock waits then come from Innodb_row_lock_current_waits
  await tick();state.wait=1;await tick();
  assert.equal(alert('lock_waits'),undefined);
  state.now-=3_600_000;state.deadlocks=1;
  const jumped=await tick();
  assert.equal(jumped.database.lockWaits,1);assert.equal(jumped.database.deadlocks,1);
  assert.equal(alert('deadlocks').state,'firing','a deadlock during the jump is not lost');
  assert.equal(alert('lock_waits'),undefined,'5 seconds are not yet 10');
  await tick();
  assert.equal(alert('lock_waits').state,'firing');assert.equal(alert('deadlocks').state,'resolved');
  state.wait=0;state.now-=60_000;await tick();
  assert.equal(alert('lock_waits').state,'resolved');
});

test('C-04 checkouts per minute stay correct when the clock is set back',async()=>{
  const {state,monitor,tick}=clockLab();
  const checkout=()=>{let finish;const res={statusCode:201,once:(_,f)=>{finish=f;}};monitor.middleware({method:'POST',path:'/api/checkout'},res,()=>{});finish();};
  await tick();checkout();await tick();
  state.now-=3_600_000;checkout();
  assert.equal((await tick()).api.checkoutsPerMinute,2);
  for(let i=0;i<13;i++)await tick();
  assert.equal(monitor.summary().api.checkoutsPerMinute,0,'old checkouts still expire');
});
