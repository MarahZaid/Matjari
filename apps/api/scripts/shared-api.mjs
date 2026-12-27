import { access } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import express from 'express';
import { createApp } from '../src/app.js';
import { candidateSearch } from '../src/search/index.js';
import { uint } from '../src/search/projection.js';
import { openSharedDb, openSharedElastic, assertSharedElastic, assertSharedAliases } from '../src/search/shared-config.js';

export function createSharedApp({ db, jwtSecret, productSearch = null, webRoot, catalogueWriteScope = null }) {
  if (catalogueWriteScope && (!uint(catalogueWriteScope.tenantId) || !uint(catalogueWriteScope.storeId))) {
    throw new Error('Expected one approved catalogue tenant and store');
  }
  const app = express();
  app.use('/api', (req, res, next) => {
    const reads = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    const login = req.method === 'POST' && req.path === '/auth/login';
    const catalogue = /^\/tenants\/([1-9]\d*)\/stores\/([1-9]\d*)\/(categories|products)(?:\/|$)/.exec(req.path);
    const approvedStore = catalogueWriteScope && catalogue &&
      catalogue[1] === catalogueWriteScope.tenantId && catalogue[2] === catalogueWriteScope.storeId;
    if (reads || login || approvedStore) return next();
    res.status(403).json({ error: 'Shared deployment write is disabled' });
  });
  app.use(createApp({ db, jwtSecret, productSearch, searchOutbox: true, publicEventsEnabled: false, logError(error) {
    const code = typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'UNKNOWN';
    console.error('Shared API request failed', code);
  } }));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found' }));
  app.use(express.static(webRoot, { dotfiles: 'deny' }));
  app.get('/{*path}', (_req, res) => res.sendFile(join(webRoot, 'index.html')));
  return app;
}

async function main(env) {
  let db;
  let client;
  let server;
  try {
    if (env.MATJARI_SHARED_APPROVED !== '1') throw new Error('Shared runtime requires explicit approval');
    const webRoot = env.SHARED_WEB_ROOT ?? '';
    if (!isAbsolute(webRoot) || !webRoot.endsWith('/dist-shared')) throw new Error('Expected a dedicated shared web build');
    await access(join(webRoot, 'index.html'));
    if ((env.SHARED_JWT_SECRET?.length ?? 0) < 32) throw new Error('Expected a dedicated shared JWT secret');
    if (!['0', '1'].includes(env.SHARED_PRODUCT_SEARCH_ENABLED)) throw new Error('Explicit shared search mode is required');
    const catalogueWriteScope = env.SHARED_CATALOGUE_WRITES_APPROVED === '1' ? {
      tenantId: env.SHARED_CATALOGUE_WRITE_TENANT_ID, storeId: env.SHARED_CATALOGUE_WRITE_STORE_ID,
    } : null;
    if (catalogueWriteScope && (!uint(catalogueWriteScope.tenantId) || !uint(catalogueWriteScope.storeId))) {
      throw new Error('Catalogue writes require an explicit tenant and store scope');
    }
    let productSearch = null;
    if (env.SHARED_PRODUCT_SEARCH_ENABLED === '1') {
      if ((env.SHARED_SEARCH_CURSOR_SECRET?.length ?? 0) < 32) throw new Error('Expected a dedicated shared cursor secret');
      client = openSharedElastic(env);
      await assertSharedElastic(client);
      await assertSharedAliases(client);
      productSearch = candidateSearch(client, env.SHARED_SEARCH_CURSOR_SECRET);
    }
    db = await openSharedDb(env, 'api');
    if (catalogueWriteScope) {
      const [stores] = await db.execute(`SELECT s.id FROM stores s
        JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active'
        WHERE s.tenant_id = ? AND s.id = ? AND s.status = 'active'`,
      [catalogueWriteScope.tenantId, catalogueWriteScope.storeId]);
      if (stores.length !== 1) throw new Error('Approved catalogue store is unavailable');
    }
    server = createSharedApp({ db, jwtSecret: env.SHARED_JWT_SECRET, productSearch, webRoot, catalogueWriteScope })
      .listen(15000, '127.0.0.1');
    await once(server, 'listening');
    console.log('Shared API and website listening on 127.0.0.1:15000');
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
    await once(server, 'close');
  } catch (error) {
    console.error('Shared API launch failed. Check the approved targets and service configuration.');
    if (typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)) console.error(error.code);
    process.exitCode = 1;
  } finally {
    server?.close();
    await Promise.allSettled([client?.close(), db?.end()]);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.env);
