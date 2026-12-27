import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import { createSharedApp } from '../scripts/shared-api.mjs';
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
    assert.equal((await fetch(base+'/api/products?q=fixture&sort=relevance')).status,503);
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
