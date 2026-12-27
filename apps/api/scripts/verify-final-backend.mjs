// Run only via verify-final-backend.sh; this script never connects over TCP to a database.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { realpathSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { createRedisServices } from '../src/redis.js';
import { createMonitoring } from '../src/monitoring.js';

const lab=process.env.MATJARI_FINAL_LAB;
assert.match(lab ?? '',/^\/tmp\/matjari-final\.[A-Za-z0-9]+$/);
assert.equal(realpathSync(lab),lab);
assert.equal(statSync(lab).mode & 0o077,0);
for(const path of ['mysql.sock','redis.sock']) assert(statSync(lab+'/'+path).isSocket());
const db=mysql.createPool({socketPath:lab+'/mysql.sock',user:'root',database:'matjari_final_backend_test',
  waitForConnections:true,connectionLimit:10,supportBigNumbers:true,bigNumberStrings:true});
let redis,server,monitor,inject=null,passed=0;
const pass=message=>console.log('PASS '+(++passed)+': '+message);
const row=async(sql,params=[])=>{const [[result]]=await db.execute(sql,params);return result;};
const count=async(sql,params=[])=>Number((await row(sql,params)).n);
const insert=async(sql,params)=>String((await db.execute(sql,params))[0].insertId);
const testDb={execute:(...args)=>db.execute(...args),query:(...args)=>db.query(...args),
  async getConnection(){
    const conn=await db.getConnection();
    return { query:(...args)=>conn.query(...args),beginTransaction:()=>conn.beginTransaction(),
      commit:()=>conn.commit(),rollback:()=>conn.rollback(),release:()=>conn.release(),
      async execute(sql,params){
        const result=await conn.execute(sql,params);
        if(inject && inject(sql,params)){inject=null;throw Error('Injected fixture transaction failure');}
        return result;
      }};
  }};
try {
  const identity=await row('SELECT DATABASE() AS db, @@datadir AS datadir, @@skip_networking AS isolated');
  assert.equal(identity.db,'matjari_final_backend_test');assert.equal(identity.datadir,lab+'/data/');assert.equal(Number(identity.isolated),1);
  assert.equal(await count('SELECT COUNT(*) AS n FROM users'),0);
  pass('Private, empty, socket-only MySQL instance verified');
  redis=await createRedisServices(lab+'/redis.sock','final-backend:'+randomUUID());
  assert.equal(await redis.ping(),true);
  monitor=createMonitoring({monitoringDb:db,redis});
  const password='Fixture-only-password-1234';
  const hash=await bcrypt.hash(password,12);
  const users={};
  for(const [key,role] of [['owner','customer'],['buyer','customer'],['other','customer'],['admin','platform_admin']]){
    const email=key+'@fixture.invalid';
    users[key]={email,id:await insert('INSERT INTO users(full_name,email,password_hash,platform_role) VALUES (?,?,?,?)',[key,email,hash,role])};
  }
  const app=createApp({db:testDb,jwtSecret:randomUUID()+randomUUID(),redis,monitoring:monitor,
    logError:()=>{}});
  server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  async function request(path,{token,method='GET',body,key}={}){
    const response=await fetch(base+path,{method,headers:{...(token && {authorization:'Bearer '+token}),
      ...(body && {'content-type':'application/json'}),...(key && {'Idempotency-Key':key})},...(body && {body:JSON.stringify(body)})});
    const type=response.headers.get('content-type')??'';
    return {status:response.status,headers:response.headers,body:response.status===204?null:
      type.includes('json')?await response.json():Buffer.from(await response.arrayBuffer())};
  }
  for(const person of Object.values(users)){
    const result=await request('/api/auth/login',{method:'POST',body:{email:person.email,password}});
    assert.equal(result.status,200);person.token=result.body.token;
  }
  const {owner,buyer,other,admin}=users;
  const merchant=(token,body)=>request('/api/merchant/onboarding',{method:'POST',token,body});
  const form={businessName:'Fixture business',storeName:'Fixture store',storeSlug:'fixture-store',currency:'USD',storeCategoryId:'1'};
  assert.equal((await merchant(admin.token,form)).status,403);
  assert.equal((await merchant(owner.token,{...form,platformRole:'platform_admin'})).status,400);
  const attempts=await Promise.all([merchant(owner.token,form),merchant(owner.token,form)]);
  assert.deepEqual(attempts.map(r=>r.status).sort(),[201,409]);
  const {tenant,store}=attempts.find(r=>r.status===201).body;
  assert.equal(await count('SELECT COUNT(*) AS n FROM tenant_memberships WHERE user_id=? AND role=\'owner\'',[owner.id]),1);
  assert.equal(await count('SELECT COUNT(*) AS n FROM audit_logs WHERE tenant_id=?',[tenant.id]),3);
  const before=await count('SELECT COUNT(*) AS n FROM tenants');
  assert.equal((await merchant(other.token,form)).status,409);
  assert.equal(await count('SELECT COUNT(*) AS n FROM tenants'),before);
  inject=(sql)=>sql.startsWith('INSERT INTO audit_logs');
  assert.equal((await merchant(other.token,{...form,storeSlug:'other-store'})).status,500);
  assert.equal(await count('SELECT COUNT(*) AS n FROM tenants'),before);
  assert.equal(await count('SELECT COUNT(*) AS n FROM tenant_memberships WHERE user_id=?',[other.id]),0);
  const otherBusiness=(await merchant(other.token,{...form,storeSlug:'other-store',storeCategoryId:'2'})).body;
  assert(otherBusiness.store.id);
  pass('Onboarding concurrency, duplicate slug, rollback, RBAC and owner membership');

  async function product(t,s,currency,price,sku){
    const id=await insert('INSERT INTO products(tenant_id,store_id,sku,name,price,currency) VALUES (?,?,?,?,?,?)',[t,s,sku,sku,price,currency]);
    await db.execute('INSERT INTO inventory(product_id,tenant_id,store_id,quantity_on_hand) VALUES (?,?,?,100)',[id,t,s]);
    return id;
  }
  const usd=await product(tenant.id,store.id,'USD','25.00','FIXTURE-USD');
  const ils=await product(tenant.id,store.id,'ILS','10.00','FIXTURE-ILS');
  const foreign=await product(otherBusiness.tenant.id,otherBusiness.store.id,'USD','99.00','FIXTURE-FOREIGN');
  const imageId=await insert("INSERT INTO product_media(tenant_id,store_id,product_id,position,content_type,image_data) VALUES (?,?,?,1,'image/webp',?)",
    [tenant.id,store.id,usd,Buffer.from('fixture-webp-bytes')]);
  const catalogue=await request('/api/products?storeCategoryId=1&q=FIXTURE&limit=10');
  assert.equal(catalogue.status,200);
  assert.deepEqual(catalogue.body.products.map(p=>p.id).sort(),[usd,ils].sort());
  assert(!catalogue.body.products.some(p=>p.id===foreign));
  assert.equal((await request('/api/stores/fixture-store/products?storeCategoryId=1')).status,400);
  const detail=await request('/api/products/'+usd);
  assert.equal(detail.body.product.primaryImage.id,imageId);
  const image=await request('/api/products/'+usd+'/media/'+imageId);
  assert.equal(image.headers.get('cache-control'),'public, max-age=300');
  assert.equal((await request('/api/store-directory')).status,200);
  pass('Store-category filter, public products, image caching and public analytics');

  const auth={token:buyer.token};
  const address=await request('/api/customer/addresses',{...auth,method:'POST',body:{
    recipientName:'Fixture',line1:'Fixture address',city:'Fixture city',country:'Fixture country'}});
  assert.equal(address.status,201);
  for(const id of [usd,ils])assert.equal((await request('/api/cart/items',{...auth,method:'POST',body:{productId:id,quantity:2}})).status,201);
  const cart=await request('/api/cart',auth);
  assert.equal(cart.body.cart.items.find(i=>i.productId===usd).primaryImage.id,imageId);
  const checkout=(key)=>request('/api/checkout',{...auth,method:'POST',key,body:{addressId:address.body.address.id,paymentMethod:'cash_on_delivery'}});
  inject=(sql,params)=>sql.startsWith('INSERT INTO events') && params[2]==='purchase';
  assert.equal((await checkout('test-key')).status,500);
  assert.equal(await count('SELECT COUNT(*) AS n FROM orders'),0);
  assert.equal(await count("SELECT COUNT(*) AS n FROM events WHERE event_type IN ('purchase','checkout_started')"),0);
  assert.equal(await count('SELECT COUNT(*) AS n FROM cart_items'),2);
  assert.equal(Number((await row('SELECT quantity_on_hand FROM inventory WHERE product_id=?',[usd])).quantity_on_hand),100);
  const attempts2=await Promise.all([checkout('test-key'),checkout('test-key')]);
  assert.deepEqual(attempts2.map(r=>r.status).sort(),[200,201]);
  const created=attempts2.find(r=>r.status===201).body;
  assert.equal(created.orders.length,2);
  assert.equal(await count("SELECT COUNT(*) AS n FROM events WHERE event_type='purchase'"),2);
  assert.equal(await count("SELECT COUNT(*) AS n FROM events WHERE event_type='checkout_started'"),1);
  assert.equal(Number((await row('SELECT quantity_on_hand FROM inventory WHERE product_id=?',[usd])).quantity_on_hand),98);
  pass('Cart images, rollback of stock/order/events, concurrent checkout replay and no duplicate purchase');

  const usdOrder=created.orders.find(o=>o.currency==='USD').orderId;
  const ilsOrder=created.orders.find(o=>o.currency==='ILS').orderId;
  const sellerPath='/api/tenants/'+tenant.id+'/stores/'+store.id+'/orders/'+usdOrder+'/status';
  const statusChange=(status,token=owner.token)=>request(sellerPath,{method:'PATCH',token,body:{status}});
  assert.equal((await statusChange('confirmed',other.token)).status,403);
  inject=sql=>sql.startsWith('INSERT INTO audit_logs');
  assert.equal((await statusChange('confirmed')).status,500);
  assert.equal((await row('SELECT status FROM orders WHERE id=?',[usdOrder])).status,'pending');
  for(const status of ['confirmed','processing','shipped','delivered'])assert.equal((await statusChange(status)).status,200);
  assert.equal((await statusChange('delivered')).status,200);
  const cancel=()=>request('/api/customer/orders/'+ilsOrder+'/cancel',{...auth,method:'POST'});
  assert.equal((await cancel()).status,200);assert.equal((await cancel()).status,200);
  assert.equal(await count("SELECT COUNT(*) AS n FROM audit_logs WHERE entity_type='order' AND action='order_status_changed'"),5);
  assert.equal(await count("SELECT COUNT(*) AS n FROM events WHERE event_type='order_cancelled'"),1);
  assert.equal(Number((await row('SELECT quantity_on_hand FROM inventory WHERE product_id=?',[ils])).quantity_on_hand),100);
  pass('Order status audit rollback, isolation, delivery, cancellation and retry safety');

  const salesPath='/api/tenants/'+tenant.id+'/stores/'+store.id+'/analytics/sales';
  assert.equal((await request(salesPath,{token:other.token})).status,403);
  assert.equal((await request('/api/tenants/'+tenant.id+'/stores/'+otherBusiness.store.id+'/analytics/sales',{token:owner.token})).status,404);
  assert.equal((await request(salesPath+'?from=1900-01-01',{token:owner.token})).status,400);
  const {date:storedDay}=await row("SELECT DATE_FORMAT(CURRENT_DATE,'%Y-%m-%d') AS date");
  const sales=await request(salesPath+'?from='+storedDay+'&to='+storedDay,{token:owner.token});
  assert.equal(sales.status,200);
  assert.deepEqual(sales.body.totals,[
    {currency:'ILS',orders:1,cancelledOrders:1,grossSales:'0.00',paidSales:'0.00',averageOrder:null},
    {currency:'USD',orders:1,cancelledOrders:0,grossSales:'50.00',paidSales:'50.00',averageOrder:'50.00'}
  ]);
  assert.deepEqual(sales.body.topProducts.map(p=>[p.productId,p.units,p.grossSales]),[[usd,2,'50.00']]);
  const page=await request('/api/admin/tenants?page=1&pageSize=1',{token:admin.token});
  assert.equal(page.body.total,2);assert.equal(page.body.tenants.length,1);
  const logs=await request('/api/admin/audit-logs?action=order_status_changed',{token:admin.token});
  assert(logs.body.logs.some(log=>log.details.from==='pending' && log.details.to==='confirmed'));
  const analytics=await request('/api/admin/analytics/events',{token:admin.token});
  for(const type of ['page_view','search','product_view','add_to_cart','checkout_started','purchase','order_cancelled'])
    assert(analytics.body.eventsByType.some(e=>e.eventType===type && e.count>0),type);
  pass('Sales decimal totals, currency isolation, paging, audit details and all seven real event types');

  assert.equal((await request('/api/health')).body.checks.mysql,'up');
  await new Promise(resolve=>setTimeout(resolve,100));await monitor.sample();
  await db.query('SELECT 1');
  await new Promise(resolve=>setTimeout(resolve,100));await monitor.sample();
  const summary=await request('/api/admin/monitoring/summary',{token:admin.token});
  assert.equal(summary.status,200);assert.equal(summary.body.database.available,true);
  assert(Number.isFinite(summary.body.database.threadsConnected));
  assert(Number.isFinite(summary.body.database.queriesPerSecond));
  assert.equal((await request('/api/admin/monitoring/summary',auth)).status,403);
  assert.equal((await request('/api/auth/logout',{...auth,method:'POST'})).status,204);
  assert.equal((await request('/api/auth/me',auth)).status,401);
  assert.equal((await request('/api/auth/me',{token:owner.token})).status,200);
  redis.close();
  assert.equal((await request('/api/health')).status,503);
  assert.equal((await request('/api/auth/me',{token:owner.token})).status,503);
  pass('Real monitoring counters, health, revoked token, independent sessions and Redis failure');
  console.log('ALL '+passed+' FINAL BACKEND INTEGRATION CHECK GROUPS PASSED');
} finally {
  monitor?.stop();
  if(server)await new Promise(resolve=>server.close(resolve));
  redis?.close();
  await db.end();
}
