import test from 'node:test';
import assert from 'node:assert/strict';
import { coverError, coverProblem, maxCoverBytes, sizeProblem, withoutCover } from '../src/services/coverFile.js';
import { ApiError, changeCover } from '../src/services/api.js';

test('cover files are checked against the limits of the API', () => {
  for (const type of ['image/jpeg', 'image/png', 'image/webp']) assert.equal(coverProblem({ type, size: maxCoverBytes }), '');
  assert.match(coverProblem({ type: 'image/svg+xml', size: 10 }), /JPEG, PNG or WebP/);
  assert.match(coverProblem({ type: 'image/png', size: 0 }), /empty/);
  assert.match(coverProblem({ type: 'image/png', size: maxCoverBytes + 1 }), /limit is 5 MB/);
  assert.equal(sizeProblem(5000, 4000), ''); assert.match(sizeProblem(5000, 4001), /20 megapixels/);
});

test('cover errors say what to do', () => {
  assert.match(coverError(new TypeError('Failed to fetch')), /connection was lost/);
  assert.match(coverError(new ApiError('Request too large', 413)), /5 MB/);
  assert.match(coverError(new ApiError('Invalid or unsupported image', 400)), /could not be read/);
  assert.equal(coverError(new ApiError('Store not found', 404)), 'Store not found');
});

test('only a successful change makes the site look for covers again', async () => {
  const original = globalThis.fetch;
  try {
    withoutCover.add('a');
    globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({ error: 'No' }) });
    await assert.rejects(changeCover('t', '1', '2', null)); assert.equal(withoutCover.size, 1);
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ success: true }) });
    await changeCover('t', '1', '2', null); assert.equal(withoutCover.size, 0);
  } finally { globalThis.fetch = original; withoutCover.clear(); }
});
