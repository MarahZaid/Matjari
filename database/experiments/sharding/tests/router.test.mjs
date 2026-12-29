import test from 'node:test';
import assert from 'node:assert/strict';
import { shardForTenant } from '../router.mjs';

test('ordinary parity', () => {
  for (let id = 1; id <= 200; id++) assert.equal(shardForTenant(String(id)), id % 2);
});
test('exact parity beyond Number precision', () => {
  for (const id of ['9007199254740993', '18446744073709551615']) {
    assert.equal(shardForTenant(id), 1);
    assert.equal(shardForTenant(String(BigInt(id) - 1n)), 0);
  }
});
test('reject noncanonical or untrusted representations', () => {
  for (const id of [undefined, null, '', '0', '01', '-1', '+1', ' 1', '1\n', '1.2',
    '1e3', '0x10', 1, 9007199254740992, NaN, Infinity, 1n, {}, true,
    '18446744073709551616', '1'.repeat(200)]) {
    assert.throws(() => shardForTenant(id));
  }
});
