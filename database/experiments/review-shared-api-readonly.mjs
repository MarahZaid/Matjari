// Operator-only MySQL smoke. Configuration is supplied on stdin, never argv.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import mysql from '../../apps/api/node_modules/mysql2/promise.js';
import { createApp } from '../../apps/api/src/app.js';

const report = { target: 'matjari_shared', expectedServer: 'alaadere', probes: [] };
let connection;
let server;
let phase = 'configuration';
const exactId = id => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id) && BigInt(id) <= 18446744073709551615n;

try {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const config = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const { host, port, caPath, dbUser, dbPassword, email, password, tenant, store, otherTenant, otherStore, slug } = config;
  assert(host && Number.isInteger(port) && port > 0 && port <= 65535 && dbUser && dbPassword && email && password);
  assert([tenant, store, otherTenant, otherStore].every(exactId));
  assert(tenant !== otherTenant && store !== otherStore && slug);
  phase = 'TLS connection and identity';
  connection = await mysql.createConnection({
    host, port, user: dbUser, password: dbPassword, database: 'matjari_shared',
    ssl: { ca: await readFile(caPath), rejectUnauthorized: true, verifyIdentity: true },
    supportBigNumbers: true, bigNumberStrings: true, multipleStatements: false, connectTimeout: 8000,
  });
  const [[identity]] = await connection.query({ sql: 'SELECT DATABASE() db, @@hostname host, VERSION() version, @@session.foreign_key_checks fk', timeout: 8000 });
  const [[tls]] = await connection.query("SHOW SESSION STATUS LIKE 'Ssl_cipher'");
  assert(tls?.Value);
  assert.equal(identity.db, 'matjari_shared');
  assert.equal(identity.host.toLowerCase(), 'alaadere');
  assert.match(identity.version, /^8\.0\.46(?:[-+].+)?$/);
  assert.equal(Number(identity.fk), 1);
  report.identity = { ...identity, tlsCipher: tls.Value, certificateIdentityVerified: true };
  await connection.query('START TRANSACTION READ ONLY');
  const db = {
    execute: async (statement, params) => {
      if (!/^\s*(SELECT|WITH)\b/i.test(statement) || /;|\bFOR\s+(UPDATE|SHARE)\b|\bINTO\s+(OUTFILE|DUMPFILE)\b/i.test(statement)) {
        throw new Error('Blocked statement in read-only smoke');
      }
      try { return await connection.execute({ sql: statement, timeout: 8000 }, params); }
      catch { throw new Error('Shared read-only smoke query failed'); }
    },
  };
  phase = 'fixture scope and public eligibility';
  const [scopes] = await db.execute(
    "SELECT CAST(s.id AS CHAR) id, CAST(s.tenant_id AS CHAR) tenant, s.slug FROM stores s JOIN tenants t ON t.id=s.tenant_id AND t.status='active' WHERE s.status='active' AND ((s.tenant_id=? AND s.id=?) OR (s.tenant_id=? AND s.id=?))",
    [tenant, store, otherTenant, otherStore],
  );
  assert.equal(scopes.length, 2);
  assert(scopes.some(s => s.id === store && s.tenant === tenant && s.slug === slug));
  phase = 'temporary API startup';
  server = createApp({ db, jwtSecret: randomBytes(48).toString('hex'), productSearch: null, searchOutbox: false })
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  async function probe(label, route, expected, { token, body, validate } = {}) {
    phase = label;
    const response = await fetch(base + route, {
      method: body ? 'POST' : 'GET',
      headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: 'Bearer ' + token }) },
      ...(body && { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000),
    });
    const result = await response.json();
    const observed = { label, expected, actual: response.status, passed: false };
    report.probes.push(observed);
    assert.equal(response.status, expected);
    validate?.(result, observed);
    observed.passed = true;
    return result;
  }
  const list = key => (payload, result) => {
    assert(Array.isArray(payload[key]));
    result.returnedRows = payload[key].length;
  };
  await probe('health', '/api/health', 200, { validate: payload => assert.equal(payload.success, true) });
  await probe('missing token', '/api/auth/me', 401);
  const { token } = await probe('existing seller sign-in', '/api/auth/login', 200, {
    body: { email, password }, validate: payload => assert.equal(typeof payload.token, 'string'),
  });
  await probe('identity and membership', '/api/auth/me', 200, { token, validate: payload => {
    assert(exactId(String(payload.user.id)));
    assert(payload.memberships.some(m => String(m.id) === tenant && ['owner', 'seller'].includes(m.role) && m.status === 'active'));
    assert(!payload.memberships.some(m => String(m.id) === otherTenant));
  } });
  const scoped = `/api/tenants/${tenant}/stores/${store}`;
  await probe('scoped seller categories', scoped + '/categories', 200, { token, validate: list('categories') });
  await probe('scoped seller products', scoped + '/products?limit=1', 200, { token, validate: list('products') });
  await probe('scoped seller inventory', scoped + '/inventory?limit=1', 200, { token, validate: list('items') });
  await probe('public global catalogue', '/api/products?limit=1', 200, { validate: list('products') });
  await probe('public store catalogue', '/api/stores/' + encodeURIComponent(slug) + '/products?limit=1', 200, { validate: list('products') });
  await probe('cross-tenant membership denied', `/api/tenants/${otherTenant}/stores/${otherStore}/products`, 403, { token });
  await probe('wrong-store scope denied', `/api/tenants/${tenant}/stores/${otherStore}/products`, 404, { token });
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.phase = phase;
  report.errorCode = error.code ?? error.name;
  process.exitCode = 1;
} finally {
  try {
    if (server) await new Promise(resolve => server.close(resolve));
    if (connection) {
      try { await connection.query({ sql: 'ROLLBACK', timeout: 3000 }); }
      finally { connection.destroy(); }
    }
  } catch {
    report.cleanup = 'connection closed after cleanup error';
    process.exitCode = 1;
  }
  report.finishedAt = new Date().toISOString();
  console.log(JSON.stringify(report, null, 2));
}
