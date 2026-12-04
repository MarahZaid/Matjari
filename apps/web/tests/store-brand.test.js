import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storeAccent, storeMonogram } from '../src/components/storeBrand.js';

test('store branding is stable by ID and monograms reflect the actual name', () => {
  assert.equal(storeAccent({ id: 42, name: 'Old' }), storeAccent({ id: '42', name: 'New' }));
  assert.ok(new Set(Array.from({length:100}, (_, id) => storeAccent({id}))).size > 90);
  assert.equal(storeMonogram('Form & Function'), 'FF');
  assert.equal(storeMonogram('Olive'), 'OL');
  assert.equal(storeMonogram('مكتبة المدينة'), 'ما');
  assert.equal(storeMonogram('!!!'), '•');
});
