import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wordsOf } from '../src/search-words.js';

test('words are split at white space only, and U+FEFF is not white space for MySQL', () => {
  assert.deepEqual(wordsOf('Blue  lamp,\tno.5\u00a0x', null, 'Blue قهوة'), ['Blue', 'lamp,', 'no.5', 'x', 'قهوة']);
  assert.deepEqual(wordsOf('a\ufeffb'), ['a\ufeffb']);
  assert.deepEqual(wordsOf('', '   ', undefined), []);
});

test('every piece of up to 100 characters of a long word lies inside one stored word', () => {
  for (const length of [199, 200, 201, 299, 300, 301, 750]) {
    const chars = Array.from({ length }, (_, i) => (i % 7 ? String.fromCodePoint(0x4e00 + i) : String.fromCodePoint(0x1f600 + i % 60)));
    const words = wordsOf(chars.join(''));
    assert(words.every(w => [...w].length <= 200));
    for (let i = 0; i + 100 <= length; i++) { const piece = chars.slice(i, i + 100).join(''); assert(words.some(w => w.includes(piece)), `${length} ${i}`); }
  }
});
