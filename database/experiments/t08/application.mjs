import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {AsyncLocalStorage} from 'node:async_hooks';
import mysql from '../../../apps/api/node_modules/mysql2/promise.js';
import {createApp} from '../../../apps/api/src/app.js';
import {query,scalar,sync,healthy} from './lab.mjs';

const key=()=>randomBytes(24).toString('hex');
const detail='/products/1';
export async function application(p,r,size=4){
  const context=new AsyncLocalStorage();
  const routes={primary:0,replica:0,fallback:0,transactions:0};
  const pool=size?mysql.createPool({...p.options(),connectionLimit:size}):null;
  const reader=r?mysql.createPool({...r.options('reader'),connectionLimit:2}):null;
  const db={
    async execute(sql,args){
      // Only the public detail handler's SELECT is eligible. No authorization,
      // locking read, transaction, event or checkout can enter this path.
      if(reader && context.getStore() && sql.startsWith('SELECT CAST(p.id AS CHAR) AS publicId,') &&
        sql.endsWith('AND p.active = 1 ORDER BY m.position')){
        const watermark=await scalar(pool,'SELECT @@GLOBAL.gtid_executed');
        try{
          if(Number(await scalar(reader,'SELECT WAIT_FOR_EXECUTED_GTID_SET(?,0.1)',[watermark]))===0){
            const result=await reader.execute(sql,args);
            routes.replica++;
            return result;
          }
        }catch(error){
          if(!['ECONNREFUSED','ENOENT','PROTOCOL_CONNECTION_LOST','ETIMEDOUT','ECONNRESET'].includes(error.code))throw error;
        }
        routes.fallback++;
      }
      routes.primary++;
      if(pool)return pool.execute(sql,args);
      const conn=await mysql.createConnection(p.options());
      try{return await conn.execute(sql,args);}finally{await conn.end();}
    },
    getConnection(){
      routes.transactions++;
      assert(pool);
      return pool.getConnection();
    }
  };
  const app=createApp({db,jwtSecret:key(),publicEventsEnabled:false,logError:e=>console.error('API',e.code??e.name)});
  const server=createServer((req,res)=>context.run(req.method==='GET' && /^\/api\/products\/[1-9]\d*$/.test(req.url)
    && !req.headers.authorization && !req.headers.cookie,()=>app(req,res)));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  let token,addressId;
  async function request(path,body,expected=200,auth=true){
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api'+path,{
      method:body?'POST':'GET',signal:AbortSignal.timeout(6000),
      headers:{'Content-Type':'application/json',...(auth&&token?{Authorization:'Bearer '+token}:{}),
        ...(path==='/checkout'?{'Idempotency-Key':randomUUID()}:{})},
      body:body?JSON.stringify(body):undefined
    });
    const data=await response.json();
    assert.equal(response.status,expected,path+' returned '+response.status+' expected '+expected);
    return data;
  }
  async function login(account,register=false){
    if(register)await request('/auth/register',{...account,fullName:'Test Customer',passwordConfirmation:account.password},201);
    token=(await request('/auth/login',account)).token;
    assert(token);
    addressId=(await request('/customer/addresses',{label:'Home',recipientName:'Test Customer',line1:'Test Street',city:'Test City',country:'Test Country'},201)).address.id;
  }
  async function checkout(){
    await request('/cart/items',{productId:'1',quantity:1},201);
    const result=await request('/checkout',{addressId,paymentMethod:'cash_on_delivery'},201);
    assert(result.checkoutReference);
    return result.checkoutReference;
  }
  return {routes,request,login,checkout,async close(){
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    await Promise.all([pool?.end(),reader?.end()]);
  }};
}
export const identity=()=>({email:randomUUID()+'@example.test',password:key()});
export async function routing(p,r){
  const api=await application(p,r);
  const {request,routes}=api;
  try{
    const account=identity();
    await api.login(account,true);
    await query(p.db,'INSERT INTO tenant_memberships(tenant_id,user_id) SELECT 1,id FROM users WHERE email=?',[account.email]);
    await sync(p,r);
    const browse=()=>request(detail,null,200,false);
    const before=await browse();
    assert.equal(routes.replica,1);
    assert.deepEqual(await request(detail),before);
    await request('/customer/orders',null,401,false);
    await request('/tenants/1/stores/1/orders');
    await request('/tenants/2/stores/2/orders',null,403);
    await query(r.db,'STOP REPLICA SQL_THREAD');
    await query(p.db,"UPDATE products SET name='Changed' WHERE id=1");
    await query(p.db,'UPDATE inventory SET quantity_on_hand=0 WHERE product_id=1');
    assert.equal((await browse()).product.name,'Changed');
    assert.equal(routes.fallback,1);
    await request('/cart/items',{productId:'1',quantity:1},409);
    assert.equal(routes.replica,1);
    await query(p.db,'UPDATE inventory SET quantity_on_hand=50000 WHERE product_id=1');
    await query(r.db,'START REPLICA SQL_THREAD');
    await healthy(r);
    const reference=await api.checkout();
    const orders=await request('/customer/orders');
    assert(JSON.stringify(orders).includes(reference));
    await sync(p,r);
    assert.equal((await browse()).product.name,'Changed');
    assert.equal(routes.replica,2);
    return {routes,reference,guestOrders:401,ownStore:200,otherTenant:403,staleStockRejected:409,
      immediateOrderVisible:true,detailParity:true,lagFallback:true,checkout:201};
  }finally{await api.close();}
}
export async function benchmark(p){
  const results=[];
  for(const size of [0,1,4,8]){
    const api=await application(p,null,size);
    try{
      const batch=()=>Promise.all(Array.from({length:8},()=>api.request(detail)));
      await batch();
      const start=performance.now();
      for(let i=0;i<25;i++)await batch();
      const ms=performance.now()-start;
      results.push({poolSize:size,concurrent:8,requests:200,ms,rps:200000/ms});
    }finally{await api.close();}
  }
  return {results};
}
