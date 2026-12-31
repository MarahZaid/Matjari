import { test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';

const secret = 'a'.repeat(40);
const token = sub => jwt.sign({}, secret, { subject: sub, expiresIn: '1h' });
async function run(db, fn) {
  const server = createApp({ db, jwtSecret: secret }).listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try { await fn(`http://127.0.0.1:${server.address().port}/api`); } finally { await new Promise(resolve => server.close(resolve)); }
}
const call = (base, path, options = {}) => fetch(base + path, { ...options, headers: { ...(options.token ? { authorization: `Bearer ${options.token}` } : {}), ...(options.body ? { 'content-type': 'application/json' } : {}) } });
test('login verifies bcrypt hashes and rejects generated placeholders and disabled users', async () => {
  let user = { id: '1', status: 'active', passwordHash: await bcrypt.hash('correct horse', 10) };
  const db = { execute: async () => [[user]] };
  await run(db, async base => {
    const login = password => call(base, '/auth/login', { method: 'POST', body: JSON.stringify({ email: 'a@example.com', password }) });
    assert.equal((await login('wrong')).status, 401);
    assert.ok((await (await login('correct horse')).json()).token);
    user = { ...user, passwordHash: 'TEST_ONLY_hash' }; assert.equal((await login('correct horse')).status, 401);
    user = { ...user, status: 'disabled' }; assert.equal((await login('correct horse')).status, 401);
  });
});
test('authorization rejects non-admin and non-member, and public query requires both active statuses', async () => {
  const queries = [];
  const db = { execute: async sql => { queries.push(sql); if (sql.includes('FROM users')) return [[{ id: '2', status: 'active', platformRole: 'customer' }]]; return [[]]; } };
  await run(db, async base => {
    assert.equal((await call(base, '/admin/tenants')).status, 401);
    assert.equal((await call(base, '/admin/tenants', { token: token('2') })).status, 403);
    assert.equal((await call(base, '/tenants/8/stores', { token: token('2') })).status, 403);
    assert.equal((await call(base, '/stores')).status, 200);
    assert.match(queries.at(-1), /s\.status = 'active' AND t\.status = 'active'/);
  });
});
test('status update commits audit together and rolls back when audit insert fails', async () => {
  let events = [], failAudit = false, adminActive = true;
  const conn = { beginTransaction: async () => events.push('begin'), commit: async () => events.push('commit'), rollback: async () => events.push('rollback'), release: () => events.push('release'), execute: async sql => { if (sql.includes("platform_role='platform_admin'")) return [[{id:'1',status:adminActive?'active':'disabled'}]]; if (sql.startsWith('SELECT')) return [[{ id: '9', tenantId: '3', status: 'active' }]]; if (sql.startsWith('UPDATE')) { events.push('update'); return [{}]; } events.push('audit'); if (failAudit) throw Error('audit failure'); return [{}]; } };
  const db = { execute: async () => [[{ id: '1', status: 'active', platformRole: 'platform_admin' }]], getConnection: async () => conn };
  await run(db, async base => {
    const change = () => call(base, '/admin/stores/9/status', { method: 'PATCH', token: token('1'), body: JSON.stringify({ status: 'suspended' }) });
    assert.equal((await change()).status, 200); assert.deepEqual(events, ['begin', 'update', 'audit', 'commit', 'release']);
    events = []; failAudit = true; assert.equal((await change()).status, 500); assert.deepEqual(events, ['begin', 'update', 'audit', 'rollback', 'release']);
    events = []; adminActive = false; assert.equal((await change()).status, 403); assert.deepEqual(events, ['begin', 'rollback', 'release']);
  });
});
test('new admin lists enforce authorization, validate paging and redact audit details', async () => {
  let role = 'customer'; const queries = [];
  const db = { execute: async (sql, params) => { queries.push([sql,params]); if (sql.includes('FROM users WHERE id')) return [[{ id:'1',status:'active',platformRole:role }]]; if (sql.includes('COUNT(*) AS total')) return [[{total:1}]]; if (sql.includes('FROM audit_logs a LEFT')) return [[{id:'1',entityType:'user',action:'status_changed',details:JSON.stringify({from:'active',to:'disabled', password:'secret', token:'secret'})},{id:'2',entityType:'store',action:'store_updated',details:JSON.stringify({fields:['name','slug','description','currency','password','storeCategoryId','name','token',null,{name:'secret'}], name:'sensitive',description:'sensitive',token:'secret'})},{id:'3',entityType:'user',action:'status_changed',details:{fields:['name'],from:'active',to:'disabled'}},{id:'4',entityType:'store',action:'store_updated',details:'invalid json'}]]; if (sql.includes('FROM users u WHERE')) return [[{id:'2',fullName:'User',email:'u@example.test'}]]; if (sql.includes('FROM tenant_memberships m JOIN')) return [[]]; return [[]]; } };
  await run(db, async base => {
    assert.equal((await call(base,'/admin/users',{token:token('1')})).status,403);
    role = 'platform_admin';
    assert.equal((await call(base,'/admin/users?pageSize=101',{token:token('1')})).status,400);
    assert.equal((await call(base,'/admin/audit-logs?tenantId=0',{token:token('1')})).status,400);
    const users = await (await call(base,'/admin/users?page=2&pageSize=10&search=%25',{token:token('1')})).json();
    assert.equal(users.page,2); assert.deepEqual(queries.find(([sql]) => sql.includes('FROM users u WHERE') && sql.includes('LIMIT'))[1].slice(-2),[10,10]);
    const logs = await (await call(base,'/admin/audit-logs',{token:token('1')})).json();
    assert.deepEqual(logs.logs[0].details,{from:'active',to:'disabled'});
    assert.deepEqual(logs.logs[1].details,{fields:['name','slug','description','currency','storeCategoryId']});
    assert.deepEqual(logs.logs[2].details,{from:'active',to:'disabled'});
    assert.deepEqual(logs.logs[3].details,{});
    assert.doesNotMatch(JSON.stringify(logs), /sensitive|secret|password|token/);
  });
});
test('account and membership invariants roll back and successful changes audit atomically', async () => {
  let events = [], ownerCount = 1, failAudit = false;
  const conn = { beginTransaction:async()=>events.push('begin'),commit:async()=>events.push('commit'),rollback:async()=>events.push('rollback'),release:()=>events.push('release'),execute:async sql => {
    if (sql.includes("platform_role='platform_admin'")) return [[{id:'1',status:'active'},{id:'3',status:'active'}]];
    if (sql.startsWith('SELECT id FROM tenants')) return [[{id:'5'}]];
    if (sql.startsWith('SELECT id, status FROM users')) return [[{id:'2',status:'active'}]];
    if (sql.startsWith('SELECT id, status, platform_role')) return [[{id:'2',status:'active',platformRole:'customer'}]];
    if (sql.startsWith('SELECT role FROM')) return [[{role:'owner'}]];
    if (sql.includes('COUNT(*) AS total')) return [[{total:ownerCount}]];
    if (sql.includes('NOT EXISTS')) return [[{tenant_id:'5'}]];
    if (sql.startsWith('INSERT INTO audit_logs')) { events.push('audit'); if (failAudit) throw Error('audit failed'); return [{}]; }
    events.push('change'); return [{}];
  }};
  const db = { execute:async()=>[[{id:'1',status:'active',platformRole:'platform_admin'}]],getConnection:async()=>conn };
  await run(db,async base => {
    const request = (path,method,body) => call(base,path,{method,token:token('1'),body:JSON.stringify(body)});
    assert.equal((await request('/admin/users/1/status','PATCH',{status:'disabled'})).status,409);
    assert.equal((await request('/admin/users/2/status','PATCH',{status:'disabled'})).status,409);
    assert.equal((await request('/admin/users/2/memberships/5','PUT',{role:'seller'})).status,409);
    ownerCount=2; events=[];
    assert.equal((await request('/admin/users/2/memberships/5','PUT',{role:'seller'})).status,200);
    assert.deepEqual(events,['begin','change','audit','commit','release']);
    failAudit=true; events=[];
    assert.equal((await request('/admin/users/2/memberships/5','PUT',{role:'seller'})).status,500);
    assert.deepEqual(events,['begin','change','audit','rollback','release']);
  });
});
test('registration validates input, hashes passwords, prevents role escalation and permits login', async () => {
  let stored; const queries = [];
  const db = { execute: async (sql, params) => { queries.push(sql); if (sql.startsWith('INSERT INTO users')) { if (stored) { const error = new Error('duplicate'); error.code = 'ER_DUP_ENTRY'; throw error; } stored = { id:'8', fullName:params[0], email:params[1], passwordHash:params[2], platformRole:'customer', status:'active' }; return [{}]; } if (sql.includes('FROM users WHERE email')) return [[stored]]; return [[]]; } };
  await run(db, async base => {
    const register = body => call(base,'/auth/register',{method:'POST',body:JSON.stringify(body)});
    const valid = {fullName:' Test User ',email:'TEST@example.com',password:'a secure password',passwordConfirmation:'a secure password',platformRole:'platform_admin',tenantId:'1',role:'owner'};
    assert.equal((await register({...valid,password:'short',passwordConfirmation:'short'})).status,400);
    assert.equal((await register({...valid,passwordConfirmation:'different'})).status,400);
    const response = await register(valid); assert.equal(response.status,201); assert.doesNotMatch(JSON.stringify(await response.json()),/password|hash|token/i);
    assert.equal(stored.email,'test@example.com'); assert.equal(stored.platformRole,'customer'); assert.notEqual(stored.passwordHash,valid.password); assert.ok(await bcrypt.compare(valid.password,stored.passwordHash));
    assert.match(queries.find(q => q.startsWith('INSERT')), /'customer'/); assert.equal(queries.some(q => q.includes('tenant_memberships')),false);
    assert.equal((await register(valid)).status,409);
    const login = await call(base,'/auth/login',{method:'POST',body:JSON.stringify({email:stored.email,password:valid.password})}); assert.equal(login.status,200); assert.ok((await login.json()).token);
  });
});
test('registration rate limit rejects excessive attempts before accessing the database', async () => {
  const db = {execute:async()=>{throw Error('invalid inputs must not reach database');}};
  await run(db, async base => { for(let i=0;i<5;i++) assert.equal((await call(base,'/auth/register',{method:'POST',body:'{}'})).status,400); const limited = await call(base,'/auth/register',{method:'POST',body:'{}'}); assert.equal(limited.status,429); assert.ok(limited.headers.get('retry-after')); });
});
test('login limits attempts by IP independently of registration and resets after the window', async () => {
  let queries=0, now=Date.now(); const originalNow=Date.now;
  const hash=await bcrypt.hash('correct password',4);
  const db={execute:async()=>{queries++;return [[{id:'1',status:'active',passwordHash:hash}]];}};
  Date.now=()=>now;
  try {
    await run(db,async base=>{
      const login=password=>call(base,'/auth/login',{method:'POST',body:JSON.stringify({email:'a@example.test',password})});
      for(let i=0;i<4;i++) assert.equal((await login('wrong')).status,401);
      assert.equal((await login('correct password')).status,200);
      const blocked=await login('wrong');assert.equal(blocked.status,429);assert.equal(blocked.headers.get('retry-after'),'900');assert.equal(queries,5);
      assert.equal((await call(base,'/auth/register',{method:'POST',body:'{}'})).status,400);
      now+=15*60*1000;
      assert.equal((await login('correct password')).status,200);assert.equal(queries,6);
    });
  } finally { Date.now=originalNow; }
});
test('concurrent registrations rely on the unique email constraint', async () => {
  let inserted = false;
  const db = { execute: async () => { if (inserted) { const e = new Error('duplicate'); e.code = 'ER_DUP_ENTRY'; throw e; } inserted = true; return [{}]; } };
  await run(db, async base => { const body=JSON.stringify({fullName:'Concurrent User',email:'same@example.com',password:'a secure password',passwordConfirmation:'a secure password'}); const results = await Promise.all([call(base,'/auth/register',{method:'POST',body}),call(base,'/auth/register',{method:'POST',body})]); assert.deepEqual(results.map(r=>r.status).sort(),[201,409]); });
});
test('tenant store edits and covers enforce membership, validate images and audit transactionally', async () => {
  const { default: sharp } = await import('sharp'); const events = []; let allow = true, auditFails = false, stored;
  const conn = {beginTransaction:async()=>events.push('begin'),commit:async()=>events.push('commit'),rollback:async()=>events.push('rollback'),release:()=>events.push('release'),execute:async(sql,params)=>{
    if (sql.startsWith('SELECT status FROM users')) return [[{status:'active'}]];
    if (sql.startsWith('SELECT status FROM tenants')) return [[{status:'active'}]];
    if (sql.startsWith('SELECT role FROM tenant_memberships')) return [[{role:'seller'}]];
    if (sql.startsWith('SELECT s.id')) return [[{id:'4',tenantId:'3',tenantStatus:'active',name:'Old',slug:'old',description:'',currency:'USD',status:'suspended'}]];
    if (sql.startsWith('UPDATE stores')) { events.push('update'); return [{}]; }
    if (sql.startsWith('INSERT INTO store_media')) { events.push('cover'); stored=params[2]; return [{}]; }
    if (sql.startsWith('INSERT INTO audit_logs')) { events.push('audit'); if(auditFails) throw Error('audit error'); return [{}]; }
    return [{affectedRows:1}];
  }};
  const db = {execute:async(sql)=> { if(sql.includes('FROM users WHERE id')) return [[{id:'2',status:'active',platformRole:'customer'}]]; if(sql.includes('FROM tenant_memberships m JOIN tenants')) return [allow ? [{role:'seller',status:'active'}] : []]; return [[]]; },getConnection:async()=>conn};
  await run(db,async base => {
    const auth={authorization:`Bearer ${token('2')}`};
    const patch=(body)=>fetch(`${base}/tenants/3/stores/4`,{method:'PATCH',headers:{...auth,'content-type':'application/json'},body:JSON.stringify(body)});
    allow=false; assert.equal((await patch({name:'New',slug:'new',description:'D',currency:'USD'})).status,403); allow=true;
    assert.equal((await patch({name:'New',slug:'new',description:'D',currency:'USD',status:'active'})).status,400);
    assert.equal((await patch({name:'New',slug:'new',description:'D',currency:'USD'})).status,200); assert.deepEqual(events,['begin','update','audit','commit','release']); events.length=0;
    const put=body=>fetch(`${base}/tenants/3/stores/4/cover`,{method:'PUT',headers:{...auth,'content-type':'image/png'},body});
    assert.equal((await put(Buffer.from('not an image'))).status,400);
    assert.equal((await put(Buffer.alloc(5 * 1024 * 1024 + 1))).status,413);
    const png=await sharp({create:{width:10,height:10,channels:3,background:'#4466aa'}}).png().toBuffer();
    assert.equal((await fetch(`${base}/tenants/3/stores/4/cover`,{method:'PUT',headers:{...auth,'content-type':'image/jpeg'},body:png})).status,400);
    assert.equal((await put(png)).status,200); assert.equal((await sharp(stored).metadata()).format,'webp'); assert.ok(stored.length <= 262144); assert.deepEqual(events,['begin','cover','audit','commit','release']); events.length=0;
    const stripe = (colour) => sharp({create:{width:160,height:30,channels:3,background:colour}}).png().toBuffer();
    const square = await sharp({create:{width:160,height:160,channels:3,background:'#00ff00'}})
      .composite([{input:await stripe('#ff0000'),top:0,left:0},{input:await stripe('#0000ff'),top:130,left:0}]).png().toBuffer();
    assert.equal((await put(square)).status,200);
    const cropped = await sharp(stored).metadata();
    assert.deepEqual([cropped.width,cropped.height],[160,90]);
    const pixel = await sharp(stored).raw().toBuffer();
    assert.ok(pixel[1] > 200 && pixel[0] < 30 && pixel[2] < 30, 'top edge comes from centered crop, not red border');
    events.length=0;
    const large = await sharp({create:{width:1600,height:1000,channels:3,background:'#4466aa'}}).png().toBuffer();
    assert.equal((await put(large)).status,200);
    const largeCover = await sharp(stored).metadata();
    assert.deepEqual([largeCover.width,largeCover.height],[1200,675]); events.length=0;
    const rotated = await sharp({create:{width:800,height:400,channels:3,background:'#4466aa'}}).jpeg().withMetadata({orientation:6}).toBuffer();
    assert.equal((await fetch(`${base}/tenants/3/stores/4/cover`,{method:'PUT',headers:{...auth,'content-type':'image/jpeg'},body:rotated})).status,200);
    const rotatedCover = await sharp(stored).metadata();
    assert.deepEqual([rotatedCover.width,rotatedCover.height],[400,225]); events.length=0;
    auditFails=true; assert.equal((await put(png)).status,500); assert.deepEqual(events,['begin','cover','audit','rollback','release']);
  });
});
test('public cover query requires active tenant and active store', async () => {
  let query=''; const db={execute:async sql=>{query=sql;return [[]];}};
  await run(db,async base=>{ assert.equal((await call(base,'/stores/test/cover')).status,404); assert.match(query,/s\.status='active' AND t\.status='active'/); });
});
test('public directory validates filters and paginates only visible stores', async () => {
  const calls=[]; const db={execute:async(sql,params)=>{calls.push([sql,params]); if(sql.includes('COUNT(*)'))return [[{total:21}]]; return [[{id:'9',name:'Olive',category:'Food & Grocery'}]];}};
  await run(db,async base=>{
    assert.equal((await call(base,'/store-directory?page=0')).status,400);
    assert.equal((await call(base,'/store-directory?sort=bad')).status,400);
    const res=await call(base,'/store-directory?search=olive&category=2&sort=newest&page=2&pageSize=10'); assert.equal(res.status,200);
    const data=await res.json();assert.equal(data.total,21);assert.equal(data.stores[0].category,'Food & Grocery');
    const [sql,params]=calls.at(-1); assert.match(sql,/s\.status = 'active'.*t\.status = 'active'/);assert.match(sql,/ORDER BY s\.created_at DESC, s\.id DESC LIMIT \? OFFSET \?/);assert.deepEqual(params,['%olive%','%olive%','2',10,10]);
  });
});
test('directory and categories work before optional classification migration', async () => {
  const db={execute:async(sql)=>{if(sql.includes('store_categories')) {const e=new Error('missing table');e.code='ER_NO_SUCH_TABLE';throw e;}if(sql.includes('COUNT(*)'))return [[{total:1}]];return [[{id:'1',name:'Unclassified'}]];}};
  await run(db,async base=>{ assert.deepEqual(await (await call(base,'/store-categories')).json(),{categories:[],available:false});const res=await call(base,'/store-directory');assert.equal(res.status,200);assert.equal((await res.json()).stores[0].name,'Unclassified'); });
});
test('store category updates remain tenant scoped and audited', async () => {
  const events=[];const conn={beginTransaction:async()=>events.push('begin'),commit:async()=>events.push('commit'),rollback:async()=>events.push('rollback'),release:()=>events.push('release'),execute:async(sql,params)=>{if(sql.startsWith('SELECT status FROM users'))return [[{status:'active'}]];if(sql.startsWith('SELECT status FROM tenants'))return [[{status:'active'}]];if(sql.startsWith('SELECT role FROM tenant_memberships'))return [[{role:'seller'}]];if(sql.startsWith('SELECT s.id'))return [[{id:'4',tenantId:'3',tenantStatus:'active',name:'Old',slug:'old',description:'',currency:'USD'}]];if(sql.startsWith('SELECT store_category_id'))return [[{categoryId:null}]];if(sql.startsWith('UPDATE stores SET store_category_id')){assert.deepEqual(params,['2','3','4']);events.push('category');return [{}];}if(sql.startsWith('UPDATE stores')){events.push('details');return [{}];}if(sql.startsWith('INSERT INTO audit_logs')){events.push('audit');return [{}];}return [[]];}};
  const db={execute:async sql=>sql.includes('FROM users WHERE id')?[[{id:'2',status:'active',platformRole:'customer'}]]:[[ {role:'seller',status:'active'} ]],getConnection:async()=>conn};
  await run(db,async base=>{const res=await call(base,'/tenants/3/stores/4',{method:'PATCH',token:token('2'),body:JSON.stringify({name:'Old',slug:'old',description:'',currency:'USD',storeCategoryId:'2'})});assert.equal(res.status,200);assert.deepEqual(events,['begin','category','details','audit','commit','release']);});
});
test('store creation accepts optional category and handles missing schema safely', async () => {
  let categorySchema=true, insertSql=''; const conn={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},execute:async(sql)=>{if(sql.startsWith('SELECT status FROM users'))return [[{status:'active'}]];if(sql.startsWith('SELECT status FROM tenants')) return [[{status:'active'}]];if(sql.startsWith('SELECT role FROM tenant_memberships')) return [[{role:'seller'}]];if(sql.startsWith('INSERT INTO stores')){insertSql=sql;if(!categorySchema && sql.includes('store_category_id')){const e=new Error('missing column');e.code='ER_BAD_FIELD_ERROR';throw e;}return [{insertId:'4'}];}return [[{id:'4',name:'Store'}]];}};
  const db={execute:async sql=>sql.includes('FROM users WHERE id')?[[{id:'2',status:'active',platformRole:'customer'}]]:[[{role:'seller',status:'active'}]],getConnection:async()=>conn};
  await run(db,async base=>{const body={name:'Store',slug:'store',description:'',currency:'USD'}; const create=extra=>call(base,'/tenants/3/stores',{method:'POST',token:token('2'),body:JSON.stringify({...body,...extra})});assert.equal((await create({storeCategoryId:'2'})).status,201);assert.match(insertSql,/store_category_id/);categorySchema=false;assert.equal((await create({storeCategoryId:'2'})).status,503);assert.equal((await create({})).status,201);assert.doesNotMatch(insertSql,/store_category_id/);assert.equal((await create({storeCategoryId:'0'})).status,400);});
});

test('store creation and its audit commit or roll back together', async () => {
  let failAudit=false, persisted=[], pending=[], events=[], auditParams;
  const conn={beginTransaction:async()=>{pending=[];events.push('begin');},commit:async()=>{persisted.push(...pending);pending=[];events.push('commit');},rollback:async()=>{pending=[];events.push('rollback');},release:()=>events.push('release'),execute:async(sql,params)=>{
    if(sql.startsWith('SELECT status FROM users'))return [[{status:'active'}]];if(sql.startsWith('SELECT status FROM tenants')) return [[{status:'active'}]];if(sql.startsWith('SELECT role FROM tenant_memberships')) return [[{role:'seller'}]];
    if(sql.startsWith('INSERT INTO stores')) {pending.push('store');events.push('store');return [{insertId:'4'}];}
    if(sql.startsWith('SELECT s.id')) return [[{id:'4',tenantId:'3',name:'Store'}]];
    if(sql.startsWith('INSERT INTO audit_logs')) {auditParams=params;events.push('audit');if(failAudit) throw Error('audit insert failed');pending.push('audit');return [{}];}
    throw Error('Unexpected mock query');
  }};
  const db={execute:async sql=>sql.includes('FROM users WHERE id')?[[{id:'2',status:'active',platformRole:'customer'}]]:[[{role:'seller',status:'active'}]],getConnection:async()=>conn};
  await run(db,async base=>{
    const create=()=>call(base,'/tenants/3/stores',{method:'POST',token:token('2'),body:JSON.stringify({name:'Store',slug:'store',currency:'USD'})});
    assert.equal((await create()).status,201);assert.deepEqual(persisted,['store','audit']);assert.deepEqual(events,['begin','store','audit','commit','release']);assert.deepEqual(auditParams,['2','3','store','4','store_created','{}']);
    failAudit=true;events=[];assert.equal((await create()).status,500);assert.deepEqual(persisted,['store','audit']);assert.deepEqual(events,['begin','store','audit','rollback','release']);
  });
});
const mediaError = (code, message) => Object.assign(new Error(message), { code });
const storePaths = ['/store-directory', '/stores', '/stores/olive', '/tenants/3/stores'];
// Answers the store queries of every path above; fail(sql) may return an error for one of them.
const coverDb = (stores, fail = () => null) => {
  const reads = [];
  return { reads, execute: async sql => {
    if (sql.includes('FROM users WHERE id')) return [[{ id: '2', status: 'active', platformRole: 'customer' }]];
    if (sql.includes('FROM tenant_memberships m JOIN tenants')) return [[{ role: 'seller', status: 'active' }]];
    if (sql.includes('COUNT(*)')) return [[{ total: stores.length }]];
    if (!sql.includes('FROM stores s')) return [[]];
    reads.push(sql); const error = fail(sql); if (error) throw error;
    return [stores.map(store => ({ ...store }))];
  } };
};
const storesOf = async (base, path) => { const res = await call(base, path, { token: token('2') }); assert.equal(res.status, 200, path); const body = await res.json(); return body.stores ?? [body.store]; };
test('store lists and details say whether a cover exists, in one query that never reads an image', async () => {
  // The pool returns 64-bit numbers as text, and the text "0" must not look like a cover.
  for (const [value, expected] of [[1, true], ['1', true], [0, false], ['0', false]]) {
    const db = coverDb(Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1), tenantId: '3', name: 'Olive', slug: 'olive', hasCover: value })));
    await run(db, async base => { for (const path of storePaths) {
      db.reads.length = 0;
      for (const store of await storesOf(base, path)) assert.strictEqual(store.hasCover, expected, path);
      assert.equal(db.reads.length, 1, `${path} is one query for all stores`);
      assert.match(db.reads[0], /EXISTS \(SELECT 1 FROM store_media sm WHERE sm\.tenant_id = s\.tenant_id AND sm\.store_id = s\.id\) AS hasCover/);
      assert.doesNotMatch(db.reads[0], /image_data|JOIN store_media/);
    } });
  }
});
test('stores keep their categories when store_media is absent, and covers when categories are absent', async () => {
  const noMedia = mediaError('ER_NO_SUCH_TABLE', "Table 'matjari.store_media' doesn't exist"), noCategories = mediaError('ER_NO_SUCH_TABLE', "Table 'matjari.store_categories' doesn't exist"), noColumn = mediaError('ER_BAD_FIELD_ERROR', "Unknown column 's.store_category_id' in 'field list'");
  for (const [missing, hasCover, categories, attempts] of [[[['store_media', noMedia]], false, true, 2], [[['store_categories', noCategories]], true, false, 2], [[['store_category_id', noColumn]], true, false, 2],
    [[['store_categories', noCategories], ['store_media', noMedia]], false, false, 3], [[['store_media', noMedia], ['store_categories', noCategories]], false, false, 3]]) {
    const db = coverDb([{ id: '1', tenantId: '3', name: 'Olive', slug: 'olive', hasCover: '1' }], sql => missing.find(([name]) => sql.includes(name))?.[1]);
    await run(db, async base => { for (const path of storePaths) {
      db.reads.length = 0;
      assert.strictEqual((await storesOf(base, path))[0].hasCover, hasCover, path);
      assert.equal(db.reads.length, attempts, path); assert.equal(db.reads.at(-1).includes('store_categories'), categories, path);
      assert.doesNotMatch(db.reads.at(-1), /\/\*/);
    } });
  }
});
test('an account that may not read store_media still gets its stores, without a claim about covers', async () => {
  const denied = table => mediaError('ER_TABLEACCESS_DENIED_ERROR', `SELECT command denied to user 'app'@'localhost' for table '${table}'`);
  const db = coverDb([{ id: '1', name: 'Olive', slug: 'olive' }], sql => sql.includes('store_media') ? denied('store_media') : null);
  await run(db, async base => { for (const path of storePaths) assert.ok(!('hasCover' in (await storesOf(base, path))[0]), path); });
  const error = console.error; console.error = () => {};
  try { await run(coverDb([], () => denied('stores')), async base => assert.equal((await call(base, '/store-directory')).status, 500)); } finally { console.error = error; }
});
