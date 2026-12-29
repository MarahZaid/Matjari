// Connections of the private lab. Nothing here can reach the shared database.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { assertDisposableDb } from '../../../apps/api/scripts/disposable-db.mjs';

const require = createRequire(new URL('../../../apps/api/package.json', import.meta.url));
const mysql = require('mysql2/promise');
const { Client } = require('@elastic/elasticsearch');
export const jwt = require('jsonwebtoken');
export const labDir = process.env.MATJARI_LAB_DIR ?? `/var/tmp/matjari-search-lab-${process.getuid()}`;
export const searchDir = process.env.MATJARI_SEARCH_DIR ?? `${process.env.HOME}/.config/matjari-search`;

export async function openLab(options = {}) {
  // After a restart MySQL asks for a full login. Its public key is taken from the container, not from the connection.
  const serverPublicKey = execFileSync('podman', ['exec', 'matjari-search-lab-mysql', 'cat', '/var/lib/mysql/public_key.pem'], { encoding: 'utf8' });
  const db = mysql.createPool({ host: '127.0.0.1', port: 13306, user: 'root', password: readFileSync(`${labDir}/password`, 'utf8'), database: 'matjari_search_lab',
    serverPublicKey, connectionLimit: 10, supportBigNumbers: true, bigNumberStrings: true, timezone: 'Z', ...options });
  await assertDisposableDb(db);
  return db;
}
export const openElastic = (key = 'sync-key', node = 'https://localhost:19200') => new Client({ node, auth: { apiKey: readFileSync(`${searchDir}/${key}`, 'utf8') },
  tls: { ca: readFileSync(`${searchDir}/tls/ca.crt`) }, requestTimeout: 3500, maxRetries: 0 });
export async function listen(app) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); } };
}
