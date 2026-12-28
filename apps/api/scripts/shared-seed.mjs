// DB102 shared import: additive only. Real AUTO_INCREMENT IDs, no FK disabling,
// no ALTER of application tables, no DELETE/TRUNCATE, no shared server settings.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {writeFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {document} from '../src/search/projection.js';

const python=fileURLToPath(new URL('../../../database/completion/shared_batches.py',import.meta.url));
const TOTAL=10_000_000, SEED=28102, BATCH=2000, STORES=200, CUSTOMERS=50000, PRODUCTS=12000;
const CONTROL='db102_shared_seed_runs';
const required={
  tenants:['id','status'],stores:['id','tenant_id','status','currency'],
  users:['id','full_name','email','password_hash','platform_role','status','created_at','updated_at'],
  categories:['id','tenant_id','store_id','name','slug'],
  products:['id','tenant_id','store_id','category_id','sku','name','description','price','currency','active','created_at','updated_at','search_revision'],
  inventory:['product_id','tenant_id','store_id','quantity_on_hand','reserved_quantity','updated_at'],
  customers:['id','user_id','created_at'],customer_addresses:['customer_id','label','recipient_name','line1','city','country','is_default'],
  orders:['id','checkout_reference','tenant_id','store_id','customer_id','status','payment_status','currency','subtotal','shipping_amount','total_amount','shipping_name','shipping_address','placed_at','updated_at'],
  order_items:['order_id','tenant_id','store_id','product_id','product_name_snapshot','sku_snapshot','unit_price','currency','quantity','line_total'],
  payments:['order_id','method','status','amount','currency','reference_code','created_at'],
  events:['tenant_id','store_id','customer_id','event_type','event_time','metadata'],
  product_search_outbox:['tenant_id','store_id','product_id','revision','event_type','payload','available_at']
};
const cols={
  categories:['tenant_id','store_id','name','slug'],users:required.users.slice(1),
  products:required.products.slice(1),inventory:required.inventory,customers:required.customers.slice(1),
  customer_addresses:required.customer_addresses,orders:required.orders.slice(1),
  order_items:required.order_items,payments:required.payments,events:required.events,outbox:required.product_search_outbox
};
const id=x=>String(x);
const parse=x=>typeof x==='string'?JSON.parse(x):x;
const split=(xs,n=500)=>Array.from({length:Math.ceil(xs.length/n)},(_,i)=>xs.slice(i*n,(i+1)*n));
function requireRun(run){assert.match(run,/^[a-z0-9]{3,20}$/,'Run ID must be 3–20 lowercase letters/digits');return run;}
function prefix(run) {
  const h=createHash('sha256').update('matjari-db102:'+run).digest('hex');
  return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-8'+h.slice(17,20)+'-';
}
const ref=(run,i)=>prefix(run)+String(i).padStart(12,'0');
const email=(run,c)=>'db102-'+run+'-shopper-'+String(c).padStart(5,'0')+'@db102.invalid';
const sku=(run,pid)=>'DB102-'+run.toUpperCase()+'-'+String(pid).padStart(5,'0');
const slug=run=>'db102-'+run;
const isId=x=>/^[1-9][0-9]*$/.test(id(x));
function storeRow(r) {assert(isId(r.id)&&isId(r.tenant_id));assert.match(r.currency,/^[A-Z]{3}$/);return {id:id(r.id),tenant:id(r.tenant_id),currency:r.currency};}
// Select one active store per represented tenant before filling remaining slots.
// Existing shop/tenant IDs never interpreted as generated virtual indices.
export function selectStores(rows){
  const normalized=rows.map(storeRow);const selected=[], seen=new Set(), tenants=new Set();
  for(const s of normalized){if(!tenants.has(s.tenant)){selected.push(s);seen.add(s.id);tenants.add(s.tenant);}}
  for(const s of normalized){if(selected.length>=STORES)break;if(!seen.has(s.id)){selected.push(s);seen.add(s.id);}}
  assert(selected.length>=STORES,'At least 200 eligible stores required');
  return selected.slice(0,STORES);
}
async function query(db,sql,params=[]){const [r]=await db.query(sql,params);return r;}
async function insert(db,table,columns,rows){
  if(!rows.length)return;
  // All table and column identifiers are fixed code values. Values use mysql2 escaping.
  for(const group of split(rows)){
    const res=await query(db,'INSERT INTO '+table+' ('+columns.join(',')+') VALUES ?', [group]);
    assert.equal(res.affectedRows,group.length,'Unexpected insert count: '+table);
    assert.equal(Number(res.warningStatus??0),0,'SQL warning: '+table);
  }
}
async function one(db,sql,params=[]){return (await query(db,sql,params))[0];}
async function atomic(db,fn){
  await db.beginTransaction();
  try{const value=await fn();await db.commit();return value;}
  catch(e){try{await db.rollback();}catch{}throw e;}
}
async function schemaCheck(db) {
  const tables=await query(db,"SELECT TABLE_NAME AS t,COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()");
  const names=new Set(tables.map(x=>x.t+'.'+x.c));
  for(const [table,columns] of Object.entries(required))
    for(const column of columns) assert(names.has(table+'.'+column),'Missing schema column '+table+'.'+column);
  const engines=await query(db,"SELECT TABLE_NAME AS t,ENGINE AS e FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()");
  for(const table of Object.keys(required)) assert(engines.some(t=>t.t===table&&t.e==='InnoDB'),'Expected InnoDB: '+table);
}
const eligible=async db=>query(db,"SELECT CAST(s.id AS CHAR) AS id,CAST(s.tenant_id AS CHAR) AS tenant_id,s.currency FROM stores s JOIN tenants t ON t.id=s.tenant_id WHERE s.status='active' AND t.status='active' ORDER BY s.id");
async function checkStores(db,stores) {
  const allowed=new Map((await eligible(db)).map(x=>[id(x.id),storeRow(x)]));
  for(const s of stores) assert.deepEqual(allowed.get(s.id),s,'Selected store changed; pause and review');
}
function dims() {
  return JSON.parse(execFileSync('python3',[python,'dimensions'],{encoding:'utf8',maxBuffer:64*1024*1024}));
}
async function getCategories(db,run,stores){
  const rows=await query(db,'SELECT CAST(id AS CHAR) AS id,CAST(store_id AS CHAR) AS store_id FROM categories WHERE slug=?',[slug(run)]);
  const byStore=new Map(rows.map(x=>[id(x.store_id),id(x.id)]));
  assert.equal(rows.length,STORES);assert.equal(byStore.size,STORES);
  return stores.map(s=>{assert(byStore.has(s.id));return byStore.get(s.id);});
}
async function userMap(db,run){
  const users=await query(db,'SELECT CAST(id AS CHAR) AS id,email FROM users WHERE email LIKE ?',['db102-'+run+'-shopper-%@db102.invalid']);
  const map=new Map(users.map(x=>[x.email,id(x.id)]));
  assert.equal(users.length,CUSTOMERS);assert.equal(map.size,CUSTOMERS);
  return Array.from({length:CUSTOMERS},(_,i)=>{const v=map.get(email(run,i+1));assert(v,'User missing');return v;});
}
async function loadMappings(db,run,stores){
  const customers=await query(db,'SELECT CAST(c.id AS CHAR) AS id,u.email FROM customers c JOIN users u ON u.id=c.user_id WHERE u.email LIKE ?',['db102-'+run+'-shopper-%@db102.invalid']);
  assert.equal(customers.length,CUSTOMERS);
  const byEmail=new Map(customers.map(c=>[c.email,id(c.id)]));
  const cust=Array.from({length:CUSTOMERS},(_,i)=>{const v=byEmail.get(email(run,i+1));assert(v,'Mapped customer missing');return v;});
  const products=await query(db,'SELECT CAST(p.id AS CHAR) AS id,CAST(p.tenant_id AS CHAR) AS tenant,CAST(p.store_id AS CHAR) AS store,p.sku,p.price,p.currency,p.name,p.active,i.product_id AS in_inventory FROM products p LEFT JOIN inventory i ON i.product_id=p.id WHERE p.sku LIKE ?',['DB102-'+run.toUpperCase()+'-%']);
  assert.equal(products.length,PRODUCTS);
  const bySku=new Map(products.map(p=>[p.sku,p]));
  const pmap=Array.from({length:PRODUCTS},(_,i)=>{
    const p=bySku.get(sku(run,i+1));const s=stores[Math.floor(i/60)];
    assert(p&&id(p.store)===s.id&&id(p.tenant)===s.tenant&&p.currency===s.currency&&Number(p.active)===1&&p.in_inventory!=null,'Mapped product scope/status mismatch');
    return {...p,id:id(p.id)};
  });
  return {cust,pmap};
}
async function prepare(db,run,stores){
  const d=dims();
  assert.equal(d.products.length,PRODUCTS);assert.equal(d.users.length,CUSTOMERS);
  await atomic(db,async()=>{
    await insert(db,'categories',cols.categories,d.categories.map(r=>{
      const s=stores[r[0]-1];return [s.tenant,s.id,r[3],slug(run)];
    }));
    const categories=await getCategories(db,run,stores);
    await insert(db,'users',cols.users,d.users.map(r=>[r[1],email(run,r[0]-STORES),...r.slice(3)]));
    const users=await userMap(db,run);
    await insert(db,'customers',cols.customers,d.customers.map(r=>[users[r[0]-1],r[2]]));
    // Read back actual customer IDs only after the parent insert.
    const customerRows=await query(db,'SELECT CAST(c.id AS CHAR) AS id,u.email FROM customers c JOIN users u ON u.id=c.user_id WHERE u.email LIKE ?',['db102-'+run+'-shopper-%@db102.invalid']);
    assert.equal(customerRows.length,CUSTOMERS);
    const cm=new Map(customerRows.map(x=>[x.email,id(x.id)]));
    await insert(db,'customer_addresses',cols.customer_addresses,d.customer_addresses.map(r=>{
      const cid=cm.get(email(run,r[1]));assert(cid);return [cid,...r.slice(2)];
    }));
    await insert(db,'products',cols.products,d.products.map(r=>{
      const s=stores[r[2]-1];return [s.tenant,s.id,categories[r[2]-1],sku(run,r[0]),r[5],r[6],r[7],s.currency,r[9],r[10],r[11],1];
    }));
    const prows=await query(db,'SELECT CAST(id AS CHAR) AS id,sku FROM products WHERE sku LIKE ?',['DB102-'+run.toUpperCase()+'-%']);
    assert.equal(prows.length,PRODUCTS);
    const pm=new Map(prows.map(x=>[x.sku,id(x.id)]));
    await insert(db,'inventory',cols.inventory,d.inventory.map(r=>{
      const s=stores[r[2]-1],pid=pm.get(sku(run,r[0]));assert(pid);return [pid,s.tenant,s.id,...r.slice(3)];
    }));
    // Same outbox projection as the application, with actual IDs. Worker may
    // be resumed by owner after loading; no Elasticsearch write from loader.
    await insert(db,'product_search_outbox',cols.outbox,d.products.map(r=>{
      const s=stores[r[2]-1],pid=pm.get(sku(run,r[0]));assert(pid);
      const payload=document({tenantId:s.tenant,storeId:s.id,productId:pid,categoryId:categories[r[2]-1],revision:'1',name:r[5],description:r[6],price:r[7],currency:s.currency,createdAt:r[10].replace(' ','T')+'Z'});
      return [s.tenant,s.id,pid,1,'upsert',JSON.stringify(payload),r[10]];
    }));
    await query(db,'INSERT INTO '+CONTROL+' (run_id,config,stores_json,next_order,items_loaded,load_seconds) VALUES (?,?,?,1,0,0)',[run,JSON.stringify({version:1,totalOrders:TOTAL,seed:SEED,batch:BATCH}),JSON.stringify(stores)]);
  });
}
export function mappedOrder(r,run,stores,cust) {
  const s=stores[r[2]-1],customer=cust[r[4]-1];assert(s&&customer);
  return [ref(run,r[0]),s.tenant,s.id,customer,r[5],r[6],s.currency,...r.slice(8)];
}
async function loadBatch(db,run,batch,stores,maps){
  const {start,stop,rows}=batch;const n=stop-start+1,now=performance.now();
  assert.equal(rows.orders.length,n);assert.equal(rows.payments.length,n);assert.equal(rows.events.length,n*4);
  await atomic(db,async()=>{
    const checkpoint=await one(db,'SELECT next_order FROM '+CONTROL+' WHERE run_id=? FOR UPDATE',[run]);assert.equal(Number(checkpoint.next_order),start,'Checkpoint changed');
    const mapped=rows.orders.map(r=>mappedOrder(r,run,stores,maps.cust));
    await insert(db,'orders',cols.orders,mapped);
    const orderIds=new Map();
    for(const chunk of split(mapped.map(r=>r[0]))){
      const found=await query(db,'SELECT CAST(id AS CHAR) AS id,checkout_reference FROM orders WHERE checkout_reference IN (?)',[chunk]);
      assert.equal(found.length,chunk.length,'Checkout reference collision');
      for(const r of found){assert(!orderIds.has(r.checkout_reference));orderIds.set(r.checkout_reference,id(r.id));}
    }
    const oid=i=>{const v=orderIds.get(ref(run,i));assert(v,'Order ID missing');return v;};
    await insert(db,'order_items',cols.order_items,rows.order_items.map(r=>{
      const s=stores[r[2]-1],p=maps.pmap[r[4]-1];
      assert(p&&id(p.store)===s.id&&p.currency===s.currency&&p.name===r[5]&&String(p.price)===r[7],'Product changed; pause');
      return [oid(r[1]),s.tenant,s.id,p.id,p.name,p.sku,r[7],s.currency,r[9],r[10]];
    }));
    await insert(db,'payments',cols.payments,rows.payments.map(r=>{
      const order=rows.orders[r[1]-start],s=stores[order[2]-1];
      return [oid(r[1]),r[2],r[3],r[4],s.currency,'DB102-'+run.toUpperCase()+'-'+r[1],r[7]];
    }));
    // Exactly four events/order; replace virtual IDs in purchase/cancel metadata.
    await insert(db,'events',cols.events,rows.events.map(r=>{
      const s=stores[r[1]-1],i=Math.floor((r[0]-1)/4)+1,meta=parse(r[6]);
      meta.run=run;meta.seedOrderId=oid(i);if(meta.orderId)meta.orderId=oid(i);
      return [s.tenant,s.id,maps.cust[r[3]-1],r[4],r[5],JSON.stringify(meta)];
    }));
    const elapsed=(performance.now()-now)/1000;
    const result=await query(db,'UPDATE '+CONTROL+' SET next_order=?,items_loaded=items_loaded+?,load_seconds=load_seconds+? WHERE run_id=? AND next_order=?',[stop+1,rows.order_items.length,elapsed,run,start]);
    assert.equal(result.affectedRows,1);
  });
  console.log(JSON.stringify({run,committedThroughOrder:stop,targetFactRows:stop*5,batchSeconds:(performance.now()-now)/1000}));
}
async function batches(db,run,start,stop,stores,maps){
  // One short generator process per bounded batch: avoids unbounded buffering
  // if the remote database is slower than generation.
  for(let i=start;i<=stop;i+=BATCH){
    const end=Math.min(stop,i+BATCH-1);
    const output=execFileSync('python3',[python,'facts','--start',String(i),'--stop',String(end),'--total-orders',String(TOTAL),'--seed',String(SEED),'--batch',String(BATCH)],{encoding:'utf8',maxBuffer:16*1024*1024});
    const batch=JSON.parse(output);assert.equal(batch.start,i);assert.equal(batch.stop,end);
    await loadBatch(db,run,batch,stores,maps);
  }
}
async function verify(db,run,state) {
  const like=prefix(run)+'%',eventRun=run;
  const counts=await one(db,`SELECT COUNT(*) AS orders,
    SUM(status='cancelled') AS cancelled,
    SUM(total_amount<>subtotal+shipping_amount) AS bad_totals
    FROM orders WHERE checkout_reference LIKE ?`,[like]);
  const items=await one(db,`SELECT COUNT(*) AS items,
    SUM(i.tenant_id<>o.tenant_id OR i.store_id<>o.store_id OR i.currency<>o.currency OR i.line_total<>i.unit_price*i.quantity) AS bad_items
    FROM orders o JOIN order_items i ON i.order_id=o.id WHERE o.checkout_reference LIKE ?`,[like]);
  const payments=await one(db,`SELECT COUNT(*) AS payments,
    COUNT(DISTINCT p.order_id) AS distinct_orders,
    SUM(p.amount<>o.total_amount OR p.currency<>o.currency OR p.status<>CASE o.payment_status WHEN 'paid' THEN 'succeeded' WHEN 'failed' THEN 'failed' WHEN 'refunded' THEN 'refunded' ELSE 'pending' END) AS bad_payments
    FROM orders o JOIN payments p ON p.order_id=o.id WHERE o.checkout_reference LIKE ?`,[like]);
  const events=await one(db,`SELECT COUNT(*) AS events,SUM(e.event_type='purchase') AS purchases,SUM(e.event_type='order_cancelled') AS cancelled,
    SUM(o.id IS NULL OR e.tenant_id<>o.tenant_id OR e.store_id<>o.store_id OR e.customer_id<>o.customer_id) AS bad_scope
    FROM events e LEFT JOIN orders o ON o.id=CAST(JSON_UNQUOTE(JSON_EXTRACT(e.metadata,'$.seedOrderId')) AS UNSIGNED)
    WHERE JSON_UNQUOTE(JSON_EXTRACT(e.metadata,'$.run'))=?`,[eventRun]);
  const lines=await one(db,`SELECT COUNT(*) AS bad_subtotals FROM (
    SELECT o.id,o.subtotal,SUM(i.line_total) AS total FROM orders o LEFT JOIN order_items i ON i.order_id=o.id
    WHERE o.checkout_reference LIKE ? GROUP BY o.id,o.subtotal HAVING total IS NULL OR total<>o.subtotal
    ) AS invalid`,[like]);
  const wanted=Number(state.next_order)-1;
  assert.equal(Number(counts.orders),wanted);assert.equal(Number(items.items),Number(state.items_loaded));
  assert.equal(Number(payments.payments),wanted);assert.equal(Number(payments.distinct_orders),wanted);assert.equal(Number(events.events),wanted*4);assert.equal(Number(events.purchases),wanted);
  assert.equal(Number(events.cancelled),Number(counts.cancelled));
  for(const x of [counts.bad_totals,items.bad_items,payments.bad_payments,events.bad_scope,lines.bad_subtotals])assert.equal(Number(x),0);
  return {run,orders:counts,items,payments,events,lines,targetFacts:wanted*5,recordedDatabaseSeconds:Number(state.load_seconds)};
}
async function main(){
  const [mode,run='final2026',stopRaw='5000']=process.argv.slice(2);
  assert(['plan','load','verify'].includes(mode),'Use plan, load or verify');
  requireRun(run);
  assert(process.env.DB_HOST&&process.env.DB_USER&&process.env.DB_PASSWORD,'Set DB_HOST, DB_USER, DB_PASSWORD; no dotenv');
  // Import only during actual DB use, allowing no-server tests.
  const mysql=(await import('mysql2/promise')).default;
  const db=await mysql.createConnection({host:process.env.DB_HOST,port:3306,user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:'matjari_shared',supportBigNumbers:true,bigNumberStrings:true,dateStrings:true,
    ...(process.env.DB_SERVER_PUBLIC_KEY_PATH ? {serverPublicKey: (await import('node:fs')).readFileSync(process.env.DB_SERVER_PUBLIC_KEY_PATH, 'utf8')} : {}),
    ...(process.env.DB_CA_FILE?{ssl:{ca:(await import('node:fs')).readFileSync(process.env.DB_CA_FILE),rejectUnauthorized:true}}:{}),connectTimeout:10000});
  let locked=false;
  try{
    const identity=await one(db,'SELECT @@hostname AS hostname,VERSION() AS version,DATABASE() AS db,@@foreign_key_checks AS fk,@@max_allowed_packet AS packet');
    assert.equal(identity.hostname,'alaadere','Refusing unexpected server');assert.equal(identity.db,'matjari_shared');assert(Number(identity.fk)===1);assert.match(identity.version,/^8\.(0|4)\./);
    assert(Number(identity.packet)>=4*1024*1024,'max_allowed_packet below safe batch minimum');
    await schemaCheck(db);
    if(mode==='plan'){
      const stores=selectStores(await eligible(db));
      console.log(JSON.stringify({identity,mode:'read-only',stores:stores.length,distinctTenants:new Set(stores.map(s=>s.tenant)).size,currencies:stores.reduce((a,s)=>(a[s.currency]=(a[s.currency]||0)+1,a),{}),plannedFacts:TOTAL*5,selectedStores:stores},null,2));
      return;
    }
    if(mode==='load'){
      assert(process.env.DB102_APPROVAL==='APPROVED_BACKUP_AND_MAINTENANCE','Owner-approved backup and maintenance window required');
      assert.match(process.env.DB102_BACKUP_SHA256??'',/^[a-fA-F0-9]{64}$/,'Provide actual backup SHA256 from owner');
      assert(Number(process.env.DB102_FREE_GIB)>=128,'Owner must confirm >=128 GiB free on actual storage (conservative 1M extrapolation)');
      // Control table only; no application table change. Approval must include this.
      const lock=await one(db,"SELECT GET_LOCK('matjari_shared:db102_seed',0) AS ok");assert.equal(Number(lock.ok),1,'Another loader is active');locked=true;
      await query(db,"SET SESSION sql_mode='STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION'");
      await query(db,'SET SESSION foreign_key_checks=1');
      await query(db,`CREATE TABLE IF NOT EXISTS ${CONTROL} (
        run_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
        config JSON NOT NULL, stores_json JSON NOT NULL, next_order BIGINT UNSIGNED NOT NULL,
        items_loaded BIGINT UNSIGNED NOT NULL, load_seconds DOUBLE NOT NULL, verified_through BIGINT UNSIGNED NOT NULL DEFAULT 0
      ) ENGINE=InnoDB`);
    }
    let state=await one(db,'SELECT * FROM '+CONTROL+' WHERE run_id=?',[run]);
    if(mode==='load'){
      const stop=Number(stopRaw);assert(Number.isInteger(stop)&&stop>=1&&stop<=TOTAL);
      if(!state){assert.equal(Number((await one(db,'SELECT COUNT(*) AS n FROM '+CONTROL)).n),0,'An existing different run must be reviewed; creating another run is blocked');assert(stop<=5000,'First run must be a 5,000-order pilot');const stores=selectStores(await eligible(db));await prepare(db,run,stores);state=await one(db,'SELECT * FROM '+CONTROL+' WHERE run_id=?',[run]);}
      const cfg=parse(state.config);assert.deepEqual(cfg,{version:1,totalOrders:TOTAL,seed:SEED,batch:BATCH});
      if(stop>200000){assert(Number(state.verified_through)>=200000,'Run and verify 1M target facts first');assert.equal(process.env.DB102_FULL_APPROVAL,'APPROVED_50M','Explicit full-scale owner approval required');}
      const stores=parse(state.stores_json);await checkStores(db,stores);
      const maps=await loadMappings(db,run,stores);
      await batches(db,run,Number(state.next_order),stop,stores,maps);
      state=await one(db,'SELECT * FROM '+CONTROL+' WHERE run_id=?',[run]);
      assert(Number(state.next_order)>stop,'Generator did not finish requested range');
    }
    assert(state,'Unknown run; do not load a second run ID');
    const result=await verify(db,run,state);
    if(mode==='load')await query(db,'UPDATE '+CONTROL+' SET verified_through=? WHERE run_id=?',[Number(state.next_order)-1,run]);
    console.log(JSON.stringify(result,null,2));
    writeFileSync('db102-shared-'+run+'-verification-'+(Number(state.next_order)-1)+'-'+Date.now()+'.json',JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  }finally{
    if(locked)try{await query(db,"SELECT RELEASE_LOCK('matjari_shared:db102_seed')");}catch{}
    await db.end();
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  main().catch(e=>{console.error('Shared DB102 loader stopped:',e.code??e.message);process.exitCode=1;});
}
