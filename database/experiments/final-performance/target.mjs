// The only way these benchmarks open a database. They write (visits, carts, orders), so the target must be disposable, and that is
// proved, not assumed. All of this must hold:
//   - a private Unix socket (PERF_DB_SOCKET); there is no TCP code path
//   - the server has networking switched off
//   - the database name passes the rule that every writing test of the project uses: matjari_…test or matjari_…lab
//   - an authorization file (PERF_AUTHORIZATION) names exactly this server by its server_uuid and this database, says who approved it,
//     and has not expired
//   - the server is none of the originals in that file. A copied data directory keeps the UUID of its source until auto.cnf is removed,
//     so a copy that was not separated properly is refused too
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { assertDisposableDb } from '../../../apps/api/scripts/disposable-db.mjs';

const mysql = createRequire(new URL('../../../apps/api/package.json', import.meta.url))('mysql2/promise');
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, day = 864e5;
export const refuse = why => { throw new Error(`Refused, nothing was written: ${why}`); };

export function readAuthorization(text, now = Date.now()) {
  let a; try { a = JSON.parse(text); } catch { refuse('the authorization is not JSON'); }
  if (typeof a.approvedBy !== 'string' || a.approvedBy.trim().length < 3) refuse('the authorization does not say who approved it');
  if (!uuid.test(a.serverUuid ?? '')) refuse('the authorization names no server_uuid');
  if (typeof a.database !== 'string') refuse('the authorization names no database');
  if (!['generated', 'copy'].includes(a.data)) refuse('data must be "generated" or "copy"');
  if (!Array.isArray(a.originals) || !a.originals.every(x => uuid.test(x))) refuse('originals must be a list of server_uuid values');
  if (a.data === 'copy' && !a.originals.length) refuse('a copy must name the server_uuid of every original, the shared server and the restored backup');
  if (a.originals.includes(a.serverUuid)) refuse('this server_uuid belongs to an original');
  const end = Date.parse(a.expires); if (!(end > now)) refuse('the authorization has expired'); if (end > now + 14 * day) refuse('an authorization is valid for at most 14 days');
  return a;
}
export async function checkServer(db, a) {
  const [[s]] = await db.query('SELECT @@server_uuid AS uuid, @@skip_networking AS isolated, @@read_only AS readOnly, DATABASE() AS name, @@version AS version, @@innodb_buffer_pool_size AS bufferPool');
  if (s.uuid !== a.serverUuid) refuse('the authorization is for another server');
  if (s.name !== a.database) refuse('the authorization is for another database');
  if (Number(s.isolated) !== 1) refuse('the server accepts network connections');
  if (Number(s.readOnly)) refuse('the server is read-only');
  await assertDisposableDb(db); return s;
}
export async function openTarget(env, { connections = 10 } = {}) {
  if (env.PERF_DB_HOST || env.PERF_DB_PORT) refuse('only a private Unix socket is accepted');
  if (!env.PERF_DB_SOCKET?.startsWith('/')) refuse('PERF_DB_SOCKET must be the full path of a Unix socket');
  if (!env.PERF_AUTHORIZATION) refuse('PERF_AUTHORIZATION is missing');
  const a = readAuthorization(readFileSync(env.PERF_AUTHORIZATION, 'utf8'));
  // The same options as the API itself, so that values arrive in the same form.
  const pool = limit => mysql.createPool({ socketPath: env.PERF_DB_SOCKET, user: env.PERF_DB_USER ?? 'root', password: env.PERF_DB_PASSWORD, database: a.database, waitForConnections: true, connectionLimit: limit, supportBigNumbers: true, bigNumberStrings: true });
  const admin = pool(4);
  try { const server = await checkServer(admin, a); return { admin, api: pool(connections), server, authorization: a, connections }; } catch (e) { await admin.end(); throw e; }
}
export async function closeTarget(t) { await t.api.end(); await t.admin.end(); }
