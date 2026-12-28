import test from 'node:test';
import assert from 'node:assert/strict';
import { withTransaction } from '../src/transaction.js';

test('deadlock retries the whole transaction, releasing before retry', async () => {
  const events = []; let attempts = 0;
  const db = { async getConnection() { events.push('acquire'); return {
    async beginTransaction() { events.push('begin'); }, async rollback() { events.push('rollback'); },
    async commit() { events.push('commit'); }, release() { events.push('release'); }
  }; } };
  const result = await withTransaction(db, async () => { events.push('work'); if (++attempts === 1) throw Object.assign(new Error('deadlock'), { errno: 1213 }); return 42; });
  assert.equal(result, 42);
  assert.deepEqual(events, ['acquire','begin','work','rollback','release','acquire','begin','work','commit','release']);
});
test('timeouts and business errors are not retried', async () => {
  let count = 0;
  const db = { async getConnection() { count++; return { async beginTransaction() {}, async rollback() {}, async commit() {}, release() {} }; } };
  await assert.rejects(withTransaction(db, async () => { throw Object.assign(new Error('timeout'), { errno: 1205 }); }), /timeout/);
  assert.equal(count, 1);
  assert.deepEqual(await withTransaction(db, async () => ({ rollback: true, error: 'conflict' })), { rollback: true, error: 'conflict' });
});
test('deadlock retries are bounded and exhausted errors propagate', async () => {
  let attempts = 0, rollbacks = 0;
  const db = { async getConnection() { return { async beginTransaction() {}, async rollback() { rollbacks++; }, async commit() { assert.fail('must not commit'); }, release() {} }; } };
  await assert.rejects(withTransaction(db, async () => { attempts++; throw Object.assign(new Error('deadlock'), { errno: 1213 }); }), /deadlock/);
  assert.equal(attempts, 3); assert.equal(rollbacks, 3);
});
test('READ COMMITTED is set before every attempt begins, and other levels are refused', async () => {
  const events = []; let attempts = 0;
  const db = { async getConnection() { return { async query(sql) { events.push(sql); }, async beginTransaction() { events.push('begin'); },
    async rollback() { events.push('rollback'); }, async commit() { events.push('commit'); }, release() {} }; } };
  await withTransaction(db, async () => { if (++attempts === 1) throw Object.assign(new Error('deadlock'), { errno: 1213 }); }, { isolation: 'READ COMMITTED' });
  const set = 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED';
  assert.deepEqual(events, [set, 'begin', 'rollback', set, 'begin', 'commit']);
  await assert.rejects(withTransaction(db, async () => {}, { isolation: 'READ UNCOMMITTED' }), /Unsupported isolation/);
});
