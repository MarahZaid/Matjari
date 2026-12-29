import 'dotenv/config';
import mysql from 'mysql2/promise';
import { readFileSync } from 'node:fs';
import { createApp } from './app.js';
import { createMonitoring } from './monitoring.js';
import { createRedisServices } from './redis.js';
const serverPublicKey = process.env.DB_SERVER_PUBLIC_KEY_PATH ? readFileSync(process.env.DB_SERVER_PUBLIC_KEY_PATH, 'utf8') : undefined;
const socketPath = process.env.DB_SOCKET_PATH;
if (socketPath && process.env.PRODUCT_SEARCH_ENABLED === '1') {
  throw new Error('Local product search requires its approved TCP connection');
}
const db = mysql.createPool({ ...(socketPath && { socketPath }), host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, waitForConnections: true, connectionLimit: Number(process.env.DB_POOL_SIZE || 10), supportBigNumbers: true, bigNumberStrings: true, ...(serverPublicKey !== undefined && { serverPublicKey }) });
let productSearch = null;
const searchEnabled = process.env.PRODUCT_SEARCH_ENABLED === '1';
if (searchEnabled) {
  const { assertLocalSearchDb, localDbConfig, openElastic } = await import('./search/local-config.js');
  const { createProductSearch } = await import('./search/service.js');
  localDbConfig(process.env);
  if ((process.env.SEARCH_CURSOR_SECRET?.length ?? 0) < 32) throw new Error('Expected a dedicated search cursor secret');
  await assertLocalSearchDb(db);
  productSearch = createProductSearch({ client: openElastic(process.env), secret: process.env.SEARCH_CURSOR_SECRET, clusterName: 'matjari-search-local' });
  productSearch.start();
}
const redis = process.env.REDIS_URL
  ? await createRedisServices(
    process.env.REDIS_URL,
    `matjari:${process.env.DB_HOST || '127.0.0.1'}:${process.env.DB_PORT || 3306}:${process.env.DB_NAME}`
  )
  : null;
// Optional dedicated, restricted monitoring account on the same server.
const monitoringDb = process.env.DB_MONITOR_USER ? mysql.createPool({
  ...(socketPath && {socketPath}), host:process.env.DB_HOST || '127.0.0.1',
  port:Number(process.env.DB_PORT || 3306), user:process.env.DB_MONITOR_USER,
  password:process.env.DB_MONITOR_PASSWORD, connectionLimit:3, waitForConnections:true,
  queueLimit:3, connectTimeout:1500, ...(serverPublicKey !== undefined && {serverPublicKey})
}) : null;
const monitoring=createMonitoring({monitoringDb,redis});
monitoring.start();
const app = createApp({ db, jwtSecret: process.env.JWT_SECRET, corsOrigin: process.env.CORS_ORIGIN || false, productSearch, redis, monitoring });
app.listen({ port: Number(process.env.PORT || 5000), ...(searchEnabled && { host: '127.0.0.1' }) }, () => console.log(`Matjari API running on port ${process.env.PORT || 5000}`));
