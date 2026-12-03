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
  let events = [], failAudit = false;
  const conn = { beginTransaction: async () => events.push('begin'), commit: async () => events.push('commit'), rollback: async () => events.push('rollback'), release: () => events.push('release'), execute: async sql => { if (sql.startsWith('SELECT')) return [[{ id: '9', tenantId: '3', status: 'active' }]]; if (sql.startsWith('UPDATE')) { events.push('update'); return [{}]; } events.push('audit'); if (failAudit) throw Error('audit failure'); return [{}]; } };
  const db = { execute: async () => [[{ id: '1', status: 'active', platformRole: 'platform_admin' }]], getConnection: async () => conn };
  await run(db, async base => {
    const change = () => call(base, '/admin/stores/9/status', { method: 'PATCH', token: token('1'), body: JSON.stringify({ status: 'suspended' }) });
    assert.equal((await change()).status, 200); assert.deepEqual(events, ['begin', 'update', 'audit', 'commit', 'release']);
    events = []; failAudit = true; assert.equal((await change()).status, 500); assert.deepEqual(events, ['begin', 'update', 'audit', 'rollback', 'release']);
  });
});
