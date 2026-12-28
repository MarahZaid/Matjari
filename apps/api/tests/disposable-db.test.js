import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { assertDisposableDb, disposableTarget } from '../scripts/disposable-db.mjs';

const check = (dbName, hostname = 'laptop') => assertDisposableDb({ query: async () => [[{ dbName, hostname }]] });

test('test data is refused outside a disposable test database', async () => {
  await check('matjari_orders_test');
  await check('matjari_completion_lab');
  for (const [name, host] of [['matjari_shared'], ['matjari'], [null], ['matjari_shared', 'alaadere'], ['matjari_test', 'alaadere'], ['matjari_orders_test', 'AlaaDere']]) {
    await assert.rejects(check(name, host), /not a disposable test database/, `${name} on ${host}`);
  }
  assert.throws(() => disposableTarget({}, 'matjari_shared'));
  assert.equal(disposableTarget({ DB_HOST: '100.64.0.1' }, 'matjari_customers_test').host, '127.0.0.1');
});

test('every script that writes test data uses a private socket or the guard', () => {
  const folder = new URL('../scripts/', import.meta.url);
  const scripts = readdirSync(folder).filter(name => /^(verify|test)-.*\.mjs$/.test(name));
  assert.ok(scripts.length > 5);
  for (const name of scripts) {
    const text = readFileSync(new URL(name, folder), 'utf8');
    if (!/mysql\.create(?:Pool|Connection)/.test(text)) continue;
    assert.doesNotMatch(text, /host:\s*process\.env\.DB_HOST/, name);
    assert.ok(/socketPath/.test(text) || /await assertDisposableDb\(db\)/.test(text), `${name} must call assertDisposableDb before writing`);
  }
});
