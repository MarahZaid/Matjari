// Run only inside the network-disabled, labeled P13.2 restore container.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import mysql from 'mysql2/promise';
import jwt from 'jsonwebtoken';
import { createApp } from './src/app.js';

const db = mysql.createPool({
  socketPath: '/var/run/mysqld/mysqld.sock', database: 'matjari_shared',
  user: 'rehearsal', password: await readFile('/dev/shm/p132-key','utf8'),
  supportBigNumbers: true, bigNumberStrings: true, connectionLimit: 4,
});
const marker = 'p132-' + randomBytes(8).toString('hex');
const secret = randomBytes(32).toString('hex');
const results = {};
let server;
let fixture = {};
let rejectOutbox = false;
let injected = 0;
const adapter = {
  execute: (...args) => db.execute(...args),
  getConnection: async () => {
    const conn = await db.getConnection();
    return {
      beginTransaction: () => conn.beginTransaction(),
      commit: () => conn.commit(),
      rollback: () => conn.rollback(),
      release: () => conn.release(),
      execute: (sql, params) => {
        if (rejectOutbox && /^\s*INSERT INTO product_search_outbox\b/i.test(sql)) {
          injected++;
          throw new Error('P132 injected outbox failure');
        }
        return conn.execute(sql, params);
      },
    };
  },
};
const sql = async (statement, params = []) => (await db.execute(statement, params))[0];
async function insert(statement, params) {
  const result = await sql(statement, params);
  return String(result.insertId);
}
async function call(path, method, status, body, key) {
  const response = await fetch('http://127.0.0.1:'+server.address().port+path,{
    method, signal:AbortSignal.timeout(10000),
    headers:{ authorization:'Bearer '+jwt.sign({},secret,{subject:fixture.actor,expiresIn:'5m'}),
      'content-type':'application/json', ...(key ? {'Idempotency-Key':key} : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal(response.status,status,method+' '+path);
  return response.json();
}
async function clean() {
  const conn=await db.getConnection();
  try {
    await conn.beginTransaction();
    if (fixture.tenant) {
      for (const table of ['product_search_outbox','inventory_adjustment_requests','inventory_movements',
        'product_media','inventory','products']) {
        await conn.execute('DELETE FROM '+table+' WHERE tenant_id=?',[fixture.tenant]);
      }
    }
    if (fixture.actor) await conn.execute('DELETE FROM audit_logs WHERE actor_user_id=?',[fixture.actor]);
    if (fixture.tenant && fixture.actor) await conn.execute('DELETE FROM tenant_memberships WHERE tenant_id=? AND user_id=?',[fixture.tenant,fixture.actor]);
    for (const id of [fixture.store,fixture.otherStore].filter(Boolean)) await conn.execute('DELETE FROM stores WHERE id=?',[id]);
    for (const id of [fixture.tenant,fixture.other].filter(Boolean)) await conn.execute('DELETE FROM tenants WHERE id=?',[id]);
    if (fixture.actor) await conn.execute('DELETE FROM users WHERE id=?',[fixture.actor]);
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally { conn.release(); }
}
try {
  const [identity] = await sql('SELECT DATABASE() db,@@hostname host,VERSION() version,@@skip_networking localOnly,@@foreign_key_checks fk');
  assert.equal(identity.db,'matjari_shared');
  assert.match(identity.host,/^matjari-p132-[0-9a-f]{10}$/);
  assert.equal(identity.host,process.env.HOSTNAME);
  assert.equal(identity.version,'8.0.46');
  assert.equal(Number(identity.localOnly),1);
  assert.equal(Number(identity.fk),1);
  try {
    fixture.actor = await insert("INSERT INTO users(full_name,email,password_hash,status) VALUES ('Rehearsal fixture',?,'unusable-test-credential','active')",[marker+'@example.invalid']);
    fixture.tenant = await insert("INSERT INTO tenants(name,slug,status) VALUES ('Rehearsal fixture',?,'active')",[marker]);
    fixture.other = await insert("INSERT INTO tenants(name,slug,status) VALUES ('Rehearsal fixture',?,'active')",[marker+'-other']);
    fixture.store = await insert("INSERT INTO stores(tenant_id,name,slug,currency,status) VALUES (?,'Rehearsal fixture',?,'USD','active')",[fixture.tenant,marker]);
    fixture.otherStore = await insert("INSERT INTO stores(tenant_id,name,slug,currency,status) VALUES (?,'Rehearsal fixture',?,'USD','active')",[fixture.other,marker+'-other']);
    await sql("INSERT INTO tenant_memberships(tenant_id,user_id,role) VALUES (?,?,'owner')",[fixture.tenant,fixture.actor]);
    server = createApp({db:adapter,jwtSecret:secret,searchOutbox:true}).listen(0,'127.0.0.1');
    await once(server,'listening');
    const path='/api/tenants/'+fixture.tenant+'/stores/'+fixture.store+'/products';
    await call('/api/tenants/'+fixture.other+'/stores/'+fixture.otherStore+'/products','GET',403);
    await call('/api/tenants/'+fixture.tenant+'/stores/'+fixture.otherStore+'/products','GET',404);
    results.scope={nonmember:403,wrongStore:404};
    const { product } = await call(path,'POST',201,{sku:'P132-SMOKE',name:'Rehearsal fixture',price:'12.34',active:true,initialQuantity:5});
    assert.match(product.id,/^\d+$/);
    assert.equal(product.price,'12.34');
    assert.equal(product.inventory.availableQuantity,5);
    const [event] = await sql('SELECT state,event_type,CAST(revision AS CHAR) revision FROM product_search_outbox WHERE tenant_id=? AND store_id=? AND product_id=?',[fixture.tenant,fixture.store,product.id]);
    assert.deepEqual(event,{state:'pending',event_type:'upsert',revision:'1'});
    const publicBrowse = await fetch('http://127.0.0.1:'+server.address().port+'/api/stores/'+marker+'/products?sort=newest',
      {signal:AbortSignal.timeout(10000)});
    assert.equal(publicBrowse.status,200);
    const { products: visible } = await publicBrowse.json();
    assert.deepEqual(visible.map(({id,price,availability})=>[id,price,availability]),
      [[product.id,'12.34','IN_STOCK']]);
    results.creation={http:201,newestCatalogueHttp:200,initialQuantity:5,price:'12.34',...event};
    const adjust=path+'/'+product.id+'/inventory/adjustments';
    const first=await call(adjust,'POST',201,{quantityDelta:3},marker);
    const replay=await call(adjust,'POST',201,{quantityDelta:3},marker);
    assert.deepEqual(first,replay);
    await call(adjust,'POST',409,{quantityDelta:4},marker);
    await sql('UPDATE inventory SET reserved_quantity=2 WHERE tenant_id=? AND store_id=? AND product_id=?',
      [fixture.tenant,fixture.store,product.id]);
    await call(adjust,'POST',409,{quantityDelta:-7,note:'Reserved stock boundary rehearsal'},marker+'-bounds');
    const [balance] = await sql('SELECT quantity_on_hand,reserved_quantity FROM inventory WHERE product_id=?',[product.id]);
    assert.deepEqual(balance,{quantity_on_hand:8,reserved_quantity:2});
    const movement = await sql('SELECT quantity_delta FROM inventory_movements WHERE product_id=? ORDER BY id',[product.id]);
    assert.deepEqual(movement.map(row=>Number(row.quantity_delta)),[5,3]);
    const [{ n }] = await sql('SELECT COUNT(*) n FROM inventory_adjustment_requests WHERE product_id=?',[product.id]);
    assert.equal(Number(n),1);
    results.adjustment={statuses:[201,201,409,409],balance:8,reserved:2,receiptCount:1,movementDeltas:[5,3]};
    rejectOutbox=true;
    await call(path,'POST',500,{sku:'P132-ROLLBACK',name:'Rollback fixture',price:'10.00',active:true,initialQuantity:2});
    assert.equal(injected,1);
    for (const [table,filter,key,expected] of [
      ['products','tenant_id',fixture.tenant,1], ['inventory','tenant_id',fixture.tenant,1],
      ['inventory_movements','tenant_id',fixture.tenant,2], ['product_search_outbox','tenant_id',fixture.tenant,1],
      ['audit_logs','actor_user_id',fixture.actor,2],
    ]) {
      const [{ n: count }] = await sql('SELECT COUNT(*) n FROM '+table+' WHERE '+filter+'=?',[key]);
      assert.equal(Number(count),expected,table+' rollback');
    }
    results.outboxFailure={http:500,injected:1,rollbackVerified:true};
  } finally {
    try { if (server) await new Promise(resolve=>server.close(resolve)); }
    finally { await clean(); }
  }
  console.log(JSON.stringify(results));
} catch (error) {
  // Only failure class and source location. No bodies, SQL driver messages or identities.
  process.stderr.write((error.code ?? error.name)+' '+(error.stack?.split('\n').find(l=>l.includes('smoke.mjs:')) ?? '')+'\n');
  process.exitCode=1;
} finally {
  await db.end();
}
