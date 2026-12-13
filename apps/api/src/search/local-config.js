import { readFileSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { elasticClient } from './index.js';

export function localDbConfig(env) {
  if (env.DB_NAME !== 'matjari_dev' || env.DB_HOST !== '127.0.0.1'
    || (env.DB_PORT || '3306') !== '3306' || env.DB_USER !== 'matjari_dev_user'
    || !env.DB_PASSWORD || env.DB_SERVER_PUBLIC_KEY_PATH) {
    throw new Error('Expected approved local matjari_dev TCP configuration');
  }
  return { host: '127.0.0.1', port: 3306, database: 'matjari_dev',
    user: 'matjari_dev_user', password: env.DB_PASSWORD };
}

export async function assertLocalSearchDb(db) {
  const [[row]] = await db.execute(`SELECT DATABASE() AS db, @@hostname AS host, VERSION() AS version,
    CURRENT_USER() AS account, @@session.foreign_key_checks AS fk, @@port AS port`);
  if (row.db !== 'matjari_dev' || row.host.toLowerCase() !== 'desktop-feqilqq'
    || !/^8\.0\.46(?:[-+].*)?$/.test(row.version) || row.account !== 'matjari_dev_user@localhost'
    || Number(row.fk) !== 1 || Number(row.port) !== 3306) throw new Error('Unexpected local MySQL identity');

  await db.execute('SELECT search_revision FROM products LIMIT 0');
  await db.execute('SELECT id, state, lease_token, revision, payload_version FROM product_search_outbox LIMIT 0');
}

export async function openLocalDb(env) {
  const db = mysql.createPool({ ...localDbConfig(env), connectionLimit: 3, connectTimeout: 5000,
    supportBigNumbers: true, bigNumberStrings: true, timezone: 'Z', multipleStatements: false });
  try {
    await assertLocalSearchDb(db);
    return db;
  } catch (error) {
    await db.end();
    throw error;
  }
}

export function openElastic(env) {
  return elasticClient(env, readFileSync);
}

export async function assertLocalElastic(client) {
  const info = await client.info();
  if (info.cluster_name !== 'matjari-search-local' || info.version?.number !== '9.6.0') {
    throw new Error('Unexpected Matjari Elasticsearch cluster identity');
  }
}
