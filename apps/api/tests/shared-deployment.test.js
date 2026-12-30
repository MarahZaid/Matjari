import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import { createSharedApp, sharedRedisUrl, writeScope } from '../scripts/shared-api.mjs';
import { createApp } from '../src/app.js';
import { assertNativeTailscaleRoute, assertWslTailscaleRoute, assertSharedAliases, assertSharedDb, assertSharedElastic,
  openSharedElastic, sharedDbConfig } from '../src/search/shared-config.js';

const tls = { MATJARI_SHARED_APPROVED:'1', SHARED_DB_NAME:'matjari_shared', SHARED_DB_IP:'100.64.20.5',
  SHARED_DB_VERSION:'8.0.46', SHARED_DB_ROUTE_VERIFIED:'1', SHARED_DB_ACCOUNT:'matjari_api@%', SHARED_DB_PASSWORD:'synthetic',
  SHARED_DB_TRANSPORT:'tls', SHARED_DB_TLS_NAME:'db.example.test', SHARED_DB_CA_FILE:'/test/ca' };

test('shared DB settings pin the tailnet IP and distinct service identity', () => {
  assert.equal(sharedDbConfig(tls,'api').user, 'matjari_api');
  for (const override of [
    { MATJARI_SHARED_APPROVED:'0' }, { SHARED_DB_ROUTE_VERIFIED:'0' }, { SHARED_DB_NAME:'matjari_dev' },
    { SHARED_DB_IP:'127.0.0.1' }, { SHARED_DB_IP:'100.128.0.1' },
    { SHARED_DB_TLS_NAME:'100.64.20.5' }, { SHARED_DB_ACCOUNT:'root@%' },
    { SHARED_DB_VERSION:'8.0' }, { SHARED_DB_CA_FILE:'' },
    { SHARED_DB_TRANSPORT:'tailscale' },
  ]) assert.throws(() => sharedDbConfig({ ...tls, ...override },'api'));
  assert.throws(() => sharedDbConfig(tls,'worker'));
  assert.equal(sharedDbConfig(tls,'api').timezone,'Z');
  assert.equal(sharedDbConfig({ ...tls, SHARED_DB_TIMEZONE:'+02:00' },'api').timezone,'+02:00');
  assert.throws(() => sharedDbConfig({ ...tls, SHARED_DB_TIMEZONE:'EET' },'api'));
  const native = { ...tls, SHARED_DB_TLS_NAME:'', SHARED_DB_CA_FILE:'', SHARED_DB_TRANSPORT:'tailscale',
    SHARED_DB_TAILSCALE_ONLY_APPROVED:'1', SHARED_DB_RSA_FILE:'/test/rsa', SHARED_DB_PEER_DNS:'alaa.tail.example', SHARED_DB_PEER_ID:'fixture-peer' };
  assert.equal(sharedDbConfig(native,'api').tls, false);
  assert.throws(() => sharedDbConfig({ ...native, SHARED_DB_RSA_FILE:'' },'api'));
  assert.throws(() => openSharedElastic({ ...tls, SHARED_SEARCH_URL:'https://localhost:9200' }));
});

test('plaintext route gate needs a matching online peer and native interface', () => {
  const ip = tls.SHARED_DB_IP;
  const peer = { ID:'fixture-peer', Online:true, DNSName:'alaa.tail.example.', TailscaleIPs:[ip] };
  const run = (route, entry = peer) => command => JSON.stringify(command === 'tailscale' ?
    { BackendState:'Running', Peer:{ approved:entry } } : [{ dev:route }]);
  assert.doesNotThrow(() => assertNativeTailscaleRoute(ip,'alaa.tail.example','fixture-peer',run('tailscale0')));
  assert.throws(() => assertNativeTailscaleRoute(ip,'alaa.tail.example','fixture-peer',run('eth0')));
  assert.throws(() => assertNativeTailscaleRoute(ip,'alaa.tail.example','wrong-peer',run('tailscale0')));
  assert.throws(() => assertNativeTailscaleRoute(ip,'wrong.tail.example','fixture-peer',run('tailscale0')));
  assert.throws(() => assertNativeTailscaleRoute(ip,'alaa.tail.example','fixture-peer',run('tailscale0',{ ...peer, Online:false })));
});

test('interim heba is explicit, role-limited, and accepts a protected password file', () => {
  const { SHARED_DB_PASSWORD, SHARED_DB_TLS_NAME, SHARED_DB_CA_FILE, ...base } = tls;
  const env = { ...base, SHARED_DB_ACCOUNT:'heba@%', SHARED_DB_PASSWORD_FILE:'/private/password',
    SHARED_DB_TRANSPORT:'tailscale', SHARED_DB_TAILSCALE_ONLY_APPROVED:'1',
    SHARED_DB_ROUTE_MODE:'wsl-nat', SHARED_DB_PEER_DNS:'alaa.tail.example', SHARED_DB_PEER_ID:'peer-id' };
  assert.throws(() => sharedDbConfig(env,'api'));
  env.SHARED_DB_INTERIM_HEBA_APPROVED='1';
  for (const role of ['api','rebuild','worker']) assert.equal(sharedDbConfig(env,role).user,'heba');
  assert.throws(() => sharedDbConfig(env,'maintenance'));
  assert.throws(() => sharedDbConfig({ ...env, SHARED_DB_PASSWORD:'synthetic' },'api'));
  assert.throws(() => sharedDbConfig({ ...env, SHARED_DB_ROUTE_MODE:'native' },'api'));
});

test('WSL route guard verifies the Windows host route and peer source', () => {
  const ip = '100.86.41.43', own = '100.104.214.101', dns = 'alaa.tail.example';
  const wsl = { dst:ip, dev:'eth0', gateway:'172.30.144.1' };
  const source = { InterfaceAlias:'Tailscale', InterfaceIndex:12, IPAddress:own };
  const route = { InterfaceAlias:'Tailscale', InterfaceIndex:12, DestinationPrefix:ip+'/32', NextHop:'0.0.0.0' };
  const run = ({ mode='nat', hop=wsl, winSource=source, winRoute=route } = {}) => (cmd,args) => {
    if (cmd==='wslinfo') return mode;
    if (cmd==='ip') return JSON.stringify([args.includes('default') ? wsl : hop]);
    if (cmd==='powershell.exe') return JSON.stringify([winSource,winRoute]);
    return JSON.stringify({ BackendState:'Running', TailscaleIPs:[own], Peer:{ a:{
      ID:'peer-id', Online:true, DNSName:dns, TailscaleIPs:[ip],
    } } });
  };
  assert.doesNotThrow(() => assertWslTailscaleRoute(ip,dns,'peer-id',run()));
  for (const opts of [
    { mode:'mirrored' }, { hop:{ ...wsl, gateway:'192.168.1.1' } },
    { winSource:{ ...source, IPAddress:'100.64.0.1' } },
    { winRoute:{ ...route, InterfaceAlias:'Ethernet' } },
    { winRoute:{ ...route, DestinationPrefix:'100.86.41.0/24' } },
  ]) assert.throws(() => assertWslTailscaleRoute(ip,dns,'peer-id',run(opts)));
});

test('shared startup rejects wrong DB identity, cipher, version or migration state', async () => {
  const config = sharedDbConfig(tls,'api');
  const identity = { db:'matjari_shared', host:'alaadere', account:config.account, version:'8.0.46-ubuntu', fk:1, port:3306 };
  const db = (row = identity, cipher = 'TLS_AES_256_GCM_SHA384', missing = false) => ({
    execute: async sql => {
      if (sql.startsWith('SELECT DATABASE')) return [[row]];
      if (sql.startsWith('SHOW SESSION')) return [[{ Value:cipher }]];
      if (missing) throw new Error('Missing schema');
      return [[]];
    },
  });
  await assertSharedDb(db(),config);
  await assert.rejects(assertSharedDb(db({ ...identity, host:'other' }),config));
  await assert.rejects(assertSharedDb(db({ ...identity, version:'8.4.13' }),config));
  await assert.rejects(assertSharedDb(db(identity,''),config));
  await assert.rejects(assertSharedDb(db(identity,'TLS_AES_256_GCM_SHA384',true),config));
});

test('shared search checks cluster identity and both aliases before worker startup', async () => {
  const read = { 'matjari-products-v001':{ aliases:{ 'matjari-products-read':{} } } };
  const write = { 'matjari-products-v001':{ aliases:{ 'matjari-products-write':{ is_write_index:true } } } };
  const aliases = target => ({ indices:{ getAlias:async ({name}) => name.endsWith('read') ? read : target } });
  await assertSharedAliases(aliases(write));
  await assert.rejects(assertSharedAliases(aliases({ 'matjari-products-v002':Object.values(write)[0] })));
  await assert.rejects(assertSharedAliases(aliases({ 'matjari-products-v001':{ aliases:{} } })));
  await assertSharedElastic({ info:async () => ({ cluster_name:'matjari-search-shared', version:{number:'9.6.0'} }) });
  await assert.rejects(assertSharedElastic({ info:async () => ({ cluster_name:'matjari-search-local', version:{number:'9.6.0'} }) }));
});

test('shared worker and rebuild commands require separate gates before any connection', () => {
  const cli = fileURLToPath(new URL('../scripts/product-search.mjs', import.meta.url));
  for (const args of [['work'], ['rebuild', 'matjari-products-v001'], ['replay', '1'], ['retain']]) {
    const result = spawnSync(process.execPath, [cli,'--shared',...args], {
      env:{ MATJARI_SHARED_APPROVED:'1', SEARCH_REBUILD_QUIESCED:'1' }, encoding:'utf8',
    });
    assert.equal(result.status,1);
    assert.match(result.stderr,/SHARED_OPERATION_NOT_APPROVED/);
  }
});

test('shared HTTP product creation writes outbox with relevance disabled', async () => {
  const jwtSecret = 'synthetic shared test secret'.repeat(2);
  const calls = [];
  const conn = {
    beginTransaction: async () => calls.push('begin'), commit: async () => calls.push('commit'),
    rollback: async () => calls.push('rollback'), release() {},
    async execute(sql, params) {
      calls.push(sql.trim());
      if (sql.includes('FROM users')) return [[{ status:'active' }]];
      if (sql.includes('FROM tenants')) return [[{ status:'active' }]];
      if (sql.includes('FROM tenant_memberships')) return [[{ role:'owner' }]];
      if (sql.includes('FROM stores')) return [[{ currency:'USD' }]];
      if (sql.includes('LAST_INSERT_ID')) return [[{ id:'11' }]];
      if (sql.includes('AS productId')) return [[{ productId:'11', tenantId:'1', storeId:'2', categoryId:null,
        revision:'1', name:'Fixture', description:null, price:'1.00', currency:'USD', createdAt:'2026-12-12T00:00:00.000Z' }]];
      if (sql.includes('INSERT INTO product_search_outbox')) {
        assert.deepEqual(params.slice(0,5),['1','2','11','1','upsert']);
      }
      return [{ affectedRows:1 }];
    },
  };
  const db = { getConnection: async () => conn, async execute(sql) {
    if (sql.includes('FROM users')) return [[{ id:'3', status:'active' }]];
    if (sql.includes('FROM tenant_memberships')) return [[{ role:'owner', status:'active' }]];
    if (/ page AS \(/.test(sql)) return [[]];
    throw new Error('Unexpected SQL');
  } };
  const server = createSharedApp({ db, jwtSecret, webRoot:'/tmp/dist-shared', catalogueWriteScope:{tenantId:'1',storeId:'2'} }).listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const response = await fetch(base+'/api/tenants/1/stores/2/products',{
      method:'POST', headers:{ 'content-type':'application/json',
        authorization:'Bearer '+jwt.sign({},jwtSecret,{ subject:'3' }) },
      body:JSON.stringify({ name:'Fixture', sku:'SHARED-FIXTURE', price:'1.00', active:true }),
    });
    assert.equal(response.status,201);
    assert.equal((await response.json()).product.id,'11');
    assert.equal(calls.filter(sql=>sql.startsWith('INSERT INTO product_search_outbox')).length,1);
    assert.equal(calls.at(-1),'commit');
    // Without Elasticsearch a ranked search is answered by MySQL.
    const search = await fetch(base+'/api/products?q=fixture&sort=relevance');
    assert.equal(search.status,200);
    assert.deepEqual(await search.json(),{ products:[], nextCursor:null, total:0, matching:'exact' });
    assert.equal((await fetch(base+'/api/not-a-route')).status,404);
    assert.equal((await fetch(base+'/api/auth/register', { method:'POST' })).status,403);
    for (const path of [
      '/api/tenants/1/stores/4/products/11/inventory/adjustments',
      '/api/tenants/5/stores/2/categories',
    ]) {
      const denied = await fetch(base+path, { method:'POST' });
      assert.equal(denied.status,403);
      assert.equal((await denied.json()).error,'Shared deployment write is disabled');
    }
  } finally { await new Promise(resolve=>server.close(resolve)); }
});

test('shared API blocks catalogue writes before authentication unless approved', async () => {
  const db = { execute() { assert.fail('Blocked write reached the database'); }, async query({sql}) { assert.equal(sql,'SELECT 1'); return [[{one:1}]]; } };
  const server = createSharedApp({ db, jwtSecret:'synthetic shared secret'.repeat(3),
    webRoot:'/tmp/dist-shared' }).listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    assert.equal((await fetch(base+'/api/tenants/1/stores/2/products', { method:'POST' })).status,403);
    assert.equal((await fetch(base+'/api/health')).status,200);
  } finally { await new Promise(resolve=>server.close(resolve)); }
});

test('store management has its own scoped switch', async () => {
  assert.equal(writeScope({ SHARED_STORE_WRITE_TENANT_ID:'1', SHARED_STORE_WRITE_STORE_ID:'2' },'STORE'),null);
  assert.throws(() => writeScope({ SHARED_STORE_WRITES_APPROVED:'1', SHARED_STORE_WRITE_TENANT_ID:'1' },'STORE'));
  const scope = writeScope({ SHARED_STORE_WRITES_APPROVED:'1', SHARED_STORE_WRITE_TENANT_ID:'1', SHARED_STORE_WRITE_STORE_ID:'2' },'STORE');
  const db = { execute() { assert.fail('Unauthenticated write reached the database'); } };
  const server = createSharedApp({ db, jwtSecret:'synthetic shared secret'.repeat(3), webRoot:'/tmp/dist-shared', storeWriteScope:scope }).listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const status = async (method,path) => (await fetch('http://127.0.0.1:'+server.address().port+'/api'+path,{ method })).status;
    for (const [method,path] of [['PATCH',''],['PUT','/cover'],['DELETE','/cover']]) {
      assert.equal(await status(method,'/tenants/1/stores/2'+path),401); // the guard opened, sign-in still required
      assert.equal(await status(method,'/tenants/1/stores/3'+path),403);
      assert.equal(await status(method,'/tenants/5/stores/2'+path),403);
    }
    for (const [method,path] of [['DELETE',''],['PUT',''],['POST','/cover'],['POST','/products'],['PATCH','/orders/1/status']])
      assert.equal(await status(method,'/tenants/1/stores/2'+path),403);
    assert.equal(await status('POST','/auth/logout'),403);
  } finally { await new Promise(resolve=>server.close(resolve)); }
});

test('site writes cover every write route of the API, need Redis, and nothing else', async () => {
  const jwtSecret = 'synthetic shared secret'.repeat(3), redis = {};
  const db = { execute() { throw new Error('No database here'); } };
  assert.throws(() => createSharedApp({ db, jwtSecret, webRoot:'/tmp/dist-shared', siteWritesApproved:true }),/Redis/);
  const routes = createApp({ db, jwtSecret }).router.stack.filter(layer => layer.route)
    .flatMap(({ route }) => Object.keys(route.methods).map(method => [method.toUpperCase(),route.path]))
    .filter(([method]) => !['GET','HEAD'].includes(method));
  assert(routes.length > 25);
  const server = createSharedApp({ db, jwtSecret, webRoot:'/tmp/dist-shared', redis, siteWritesApproved:true }).listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const status = async (method,path) => (await fetch('http://127.0.0.1:'+server.address().port+path,{ method })).status;
    for (const [method,path] of routes) {
      const expected = /auth\/(login|register)$/.test(path) ? 400 : 401;
      assert.equal(await status(method,path.replace(/:\w+/g,'7')),expected,method+' '+path);
    }
    for (const [method,path] of [['POST','/api/not-a-route'],['DELETE','/api/tenants/1/stores/2'],['DELETE','/api/admin/users/3']])
      assert.equal(await status(method,path),403);
  } finally { await new Promise(resolve=>server.close(resolve)); }
});

test('Redis is loopback only with a strong password', () => {
  const secret = 'x'.repeat(24);
  assert.ok(sharedRedisUrl(`redis://:${secret}@127.0.0.1:6379`));
  for (const url of ['redis://127.0.0.1:6379','redis://:short@127.0.0.1:6379',`redis://:${secret}@100.64.0.9:6379`]) assert.throws(() => sharedRedisUrl(url));
});

test('interim marah serves only the website; monitoring connects without a schema', async () => {
  const env = { ...tls, SHARED_DB_ACCOUNT:'marah@%' };
  assert.throws(() => sharedDbConfig(env,'api'));
  env.SHARED_DB_INTERIM_MARAH_APPROVED = '1';
  for (const role of ['api','monitor']) assert.equal(sharedDbConfig(env,role).user,'marah');
  for (const role of ['worker','rebuild','maintenance']) assert.throws(() => sharedDbConfig(env,role));
  assert.throws(() => sharedDbConfig({ ...env, SHARED_DB_INTERIM_HEBA_APPROVED:'1' },'api'));
  assert.equal(sharedDbConfig({ ...env, SHARED_DB_ACCOUNT:'matjari_monitor@localhost' },'monitor').user,'matjari_monitor');
  const config = sharedDbConfig(env,'monitor');
  const db = name => ({ execute: async sql => {
    if (sql.startsWith('SELECT DATABASE')) return [[{ db:name, host:'alaadere', account:'marah@%', version:'8.0.46', fk:1, port:3306 }]];
    if (sql.startsWith('SHOW SESSION')) return [[{ Value:'TLS_AES_256_GCM_SHA384' }]];
    throw new Error('Monitoring must not read tables');
  } });
  await assertSharedDb(db(null),config);
  await assert.rejects(assertSharedDb(db('matjari_shared'),config));
});

test('page addresses open the website when it is built inside a dot-folder', async () => {
  const folder = mkdtempSync(join(tmpdir(),'matjari-site-')), webRoot = join(folder,'.config/dist-shared');
  mkdirSync(webRoot,{ recursive:true }); writeFileSync(join(webRoot,'index.html'),'<title>Site</title>'); writeFileSync(join(webRoot,'.private'),'hidden');
  const server = createSharedApp({ db:{ query:async () => [[]] }, jwtSecret:'synthetic shared secret'.repeat(3), webRoot }).listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const path of ['/','/products?q=lamp','/products/63']) {
      const response = await fetch(base+path);
      assert.equal(response.status,200,path); assert.match(await response.text(),/Site/);
    }
    assert.doesNotMatch(await (await fetch(`${base}/.private`)).text(),/hidden/);
    assert.equal((await fetch(`${base}/api/unknown`)).status,404);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); rmSync(folder,{ recursive:true }); }
});

test('hashed files are kept by the browser for good, while the page that names them is always asked for again', async t => {
  const folder = mkdtempSync(join(tmpdir(),'matjari-cache-')), webRoot = join(folder,'dist-shared'); t.after(() => rmSync(folder,{ recursive:true }));
  for (const name of ['assets','product-images']) mkdirSync(join(webRoot,name),{ recursive:true });
  for (const [name,text] of [['index.html','<title>Site</title>'],['assets/index-Ab12.js','1'],['product-images/lamp-1-400.webp','x'],['favicon.svg','<svg/>']]) writeFileSync(join(webRoot,name),text);
  const server = createSharedApp({ db:{ query:async () => [[]] }, jwtSecret:'synthetic shared secret'.repeat(3), webRoot }).listen(0,'127.0.0.1');
  await once(server,'listening'); t.after(() => { server.close(); server.closeAllConnections(); });
  const cache = async path => { const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`); await response.text(); return [response.status,response.headers.get('cache-control')]; };
  assert.deepEqual(await cache('/assets/index-Ab12.js'),[200,'public, max-age=31536000, immutable']);
  assert.deepEqual(await cache('/product-images/lamp-1-400.webp'),[200,'public, max-age=3600']);
  // The page, also under every address of the site and for a script of an older version, and files without a hash.
  for (const path of ['/','/index.html','/stores/a-store','/assets/index-Old.js','/favicon.svg']) assert.deepEqual(await cache(path),[200,'no-cache'],path);
  assert.equal((await cache('/api/unknown'))[1],'no-store');
});
