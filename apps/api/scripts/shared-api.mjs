import { access } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import express from 'express';
import { createApp } from '../src/app.js';
import { createMonitoring } from '../src/monitoring.js';
import { createRedisServices } from '../src/redis.js';
import { createProductSearch } from '../src/search/service.js';
import { createIndexSync } from '../src/search/sync.js';
import { createMetricsExport } from '../src/metrics-export.js';
import { uint } from '../src/search/projection.js';
import { openSharedDb, openSharedMonitorDb, openSharedElastic } from '../src/search/shared-config.js';

const approved = scope => !scope || (uint(scope.tenantId) && uint(scope.storeId));
const inScope = (match, scope) => Boolean(match && scope && match[1] === scope.tenantId && match[2] === scope.storeId);
const id = '[1-9]\\d*', store = `/tenants/${id}/stores/${id}`;
// Every write the website uses. Anything not listed stays refused, also with site writes approved.
// This list only opens the door: sign-in, role, membership and tenant checks still run in the API.
const siteWrites = [
  ['POST', '/auth/register'],
  ['PATCH', '/customer/profile'],
  ['POST', '/customer/addresses'], ['PUT|DELETE', `/customer/addresses/${id}`], ['PUT', `/customer/addresses/${id}/default`],
  ['DELETE', '/cart'], ['POST', '/cart/items'], ['PATCH|DELETE', `/cart/items/${id}`],
  ['POST', '/checkout'], ['POST', `/customer/orders/${id}/cancel`],
  ['POST', '/merchant/onboarding'], ['POST', `/tenants/${id}/stores`],
  ['PATCH', store], ['PUT|DELETE', `${store}/cover`], ['PATCH', `${store}/orders/${id}/status`],
  ['POST', `${store}/categories`], ['PATCH|DELETE', `${store}/categories/${id}`],
  ['POST', `${store}/products`], ['PATCH|DELETE', `${store}/products/${id}`],
  ['POST', `${store}/products/${id}/inventory/adjustments`],
  ['POST', `${store}/products/${id}/media`], ['PATCH', `${store}/products/${id}/media/order`],
  ['PUT|DELETE', `${store}/products/${id}/media/${id}`],
  ['PATCH', `/admin/(?:tenants|stores|users)/${id}/status`], ['PUT|DELETE', `/admin/users/${id}/memberships/${id}`],
].map(([methods, path]) => [methods.split('|'), new RegExp(`^${path}/?$`)]);

export function createSharedApp({ db, jwtSecret, productSearch = null, webRoot, catalogueWriteScope = null,
  storeWriteScope = null, siteWritesApproved = false, redis = null, monitoring = createMonitoring({ redis }), onSearch = null }) {
  if (!approved(catalogueWriteScope)) throw new Error('Expected one approved catalogue tenant and store');
  if (!approved(storeWriteScope)) throw new Error('Expected one approved store management tenant and store');
  if (siteWritesApproved && !redis) throw new Error('Site writes need Redis, so that signing out works');
  const app = express();
  // Only this machine can connect, so visitors arrive through a local proxy (Tailscale Serve).
  // Without this they would all share one address and one sign-in limit.
  app.set('trust proxy', 'loopback');
  app.use('/api', (req, res, next) => {
    const reads = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    const login = req.method === 'POST' && req.path === '/auth/login';
    const catalogue = /^\/tenants\/([1-9]\d*)\/stores\/([1-9]\d*)\/(categories|products)(?:\/|$)/.exec(req.path);
    const logout = redis && req.method === 'POST' && req.path === '/auth/logout';
    const management = (req.method === 'PATCH' ? /^\/tenants\/([1-9]\d*)\/stores\/([1-9]\d*)\/?$/ :
      ['PUT', 'DELETE'].includes(req.method) ? /^\/tenants\/([1-9]\d*)\/stores\/([1-9]\d*)\/cover\/?$/ : null)?.exec(req.path);
    if (reads || login || logout || inScope(catalogue, catalogueWriteScope) || inScope(management, storeWriteScope) ||
        (siteWritesApproved && siteWrites.some(([methods, path]) => methods.includes(req.method) && path.test(req.path)))) return next();
    res.status(403).json({ error: 'Shared deployment write is disabled' });
  });
  app.use(createApp({ db, jwtSecret, productSearch, redis, monitoring, onSearch, searchOutbox: true, publicEventsEnabled: siteWritesApproved, logError(error) {
    const code = typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'UNKNOWN';
    console.error('Shared API request failed', code);
  } }));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found' }));
  // Vite puts a hash of the content into every name in /assets, so a changed file is a new address and the old one never goes
  // stale. The page that names them must be asked for every time. Photos keep their names, so they are kept for an hour.
  const assets = join(webRoot, 'assets') + sep, photos = ['product-images', 'store-covers', 'hero'].map(name => join(webRoot, name) + sep);
  app.use(express.static(webRoot, { dotfiles: 'deny', setHeaders(res, path) {
    res.set('Cache-Control', path.startsWith(assets) ? 'public, max-age=31536000, immutable'
      : photos.some(folder => path.startsWith(folder)) ? 'public, max-age=3600' : 'no-cache');
  } }));
  // With `root`, a dot-folder above the site (run-shared.sh builds under ~/.config) does not make this a 404.
  app.get('/{*path}', (_req, res) => res.sendFile('index.html', { root: webRoot, headers: { 'Cache-Control': 'no-cache' } }));
  return app;
}

// One approved tenant and store for a separately approved kind of write.
export function writeScope(env, kind) {
  if (env[`SHARED_${kind}_WRITES_APPROVED`] !== '1') return null;
  const scope = { tenantId: env[`SHARED_${kind}_WRITE_TENANT_ID`], storeId: env[`SHARED_${kind}_WRITE_STORE_ID`] };
  if (!approved(scope)) throw new Error('Shared writes require an explicit tenant and store scope');
  return scope;
}

// Sessions live in Redis: it must be private to this machine and ask for a password.
export function sharedRedisUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'redis:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) || url.password.length < 24) {
    throw new Error('Expected a loopback Redis with a strong password');
  }
  return value;
}

async function main(env) {
  let db;
  let monitorDb;
  let monitoring;
  let redis;
  let productSearch = null;
  let syncDb;
  let metrics;
  const clients = [];
  let server;
  try {
    if (env.MATJARI_SHARED_APPROVED !== '1') throw new Error('Shared runtime requires explicit approval');
    const webRoot = env.SHARED_WEB_ROOT ?? '';
    if (!isAbsolute(webRoot) || !webRoot.endsWith('/dist-shared')) throw new Error('Expected a dedicated shared web build');
    await access(join(webRoot, 'index.html'));
    if ((env.SHARED_JWT_SECRET?.length ?? 0) < 32) throw new Error('Expected a dedicated shared JWT secret');
    if (!['0', '1'].includes(env.SHARED_PRODUCT_SEARCH_ENABLED)) throw new Error('Explicit shared search mode is required');
    const catalogueWriteScope = writeScope(env, 'CATALOGUE');
    const storeWriteScope = writeScope(env, 'STORE');
    const siteWritesApproved = env.SHARED_SITE_WRITES_APPROVED === '1';
    if (env.SHARED_REDIS_URL) {
      redis = await createRedisServices(sharedRedisUrl(env.SHARED_REDIS_URL),
        `matjari:${env.SHARED_DB_IP}:${env.SHARED_DB_PORT ?? 3306}:matjari_shared`);
      if (!await redis.ping()) throw new Error('Shared Redis is unavailable');
    } else if (siteWritesApproved) throw new Error('Site writes need Redis, so that signing out works');
    const port = Number(env.SHARED_API_PORT ?? 15000);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Expected an unprivileged API port');
    if (env.SHARED_PRODUCT_SEARCH_ENABLED === '1') {
      if ((env.SHARED_SEARCH_CURSOR_SECRET?.length ?? 0) < 32) throw new Error('Expected a dedicated shared cursor secret');
      // An unreachable Elasticsearch does not stop the website: MySQL answers until the checks succeed.
      const open = key => { const client = openSharedElastic(env, key); clients.push(client); return client; };
      syncDb = await openSharedDb(env, 'api', { connectionLimit: 1 });
      const sync = createIndexSync({ db: syncDb, client: open(env.SHARED_SEARCH_SYNC_KEY), log: (...text) => console.log(...text) });
      productSearch = createProductSearch({ client: open(), secret: env.SHARED_SEARCH_CURSOR_SECRET, sync, clusterName: 'matjari-search-shared' });
    }
    db = await openSharedDb(env, 'api', { connectionLimit: siteWritesApproved ? 10 : 3 });
    if (env.SHARED_DB_MONITOR_ACCOUNT) monitorDb = await openSharedMonitorDb(env);
    monitoring = createMonitoring({ monitoringDb: monitorDb ?? null, redis: redis ?? null });
    for (const scope of [catalogueWriteScope, storeWriteScope].filter(Boolean)) {
      const [stores] = await db.execute(`SELECT s.id FROM stores s
        JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active'
        WHERE s.tenant_id = ? AND s.id = ? AND s.status = 'active'`,
      [scope.tenantId, scope.storeId]);
      if (stores.length !== 1) throw new Error('Approved store is unavailable');
    }
    if (env.SHARED_SEARCH_METRICS_KEY && syncDb) {
      const client = openSharedElastic(env, env.SHARED_SEARCH_METRICS_KEY); clients.push(client);
      metrics = createMetricsExport({ client, db: syncDb, monitoring, redis, search: productSearch, log: (...text) => console.log(...text) });
    }
    server = createSharedApp({ db, jwtSecret: env.SHARED_JWT_SECRET, productSearch, webRoot, catalogueWriteScope,
      storeWriteScope, siteWritesApproved, redis, monitoring, onSearch: metrics?.search })
      .listen(port, '127.0.0.1');
    await once(server, 'listening');
    monitoring.start(); productSearch?.start(); metrics?.start();
    console.log('Shared API and website listening on 127.0.0.1:' + port);
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
    await once(server, 'close');
  } catch (error) {
    console.error('Shared API launch failed. Check the approved targets and service configuration.');
    if (typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)) console.error(error.code);
    process.exitCode = 1;
  } finally {
    server?.close();
    monitoring?.stop();
    await Promise.allSettled([productSearch?.stop(), metrics?.stop()]);
    redis?.close();
    await Promise.allSettled([...clients.map(client => client.close()), db?.end(), syncDb?.end(), monitorDb?.end()]);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.env);
