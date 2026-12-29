import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apiRequest, ApiError } from '../src/services/api.js';
import { catalogueQuery, cursorHistory, loadCurrent, priceLabel, publicStore, sellerProduct, storeScope, withQuery } from '../src/services/products.js';
import { firstPage, idGroups, nextPages, pageProducts, previousPages, readPages, rememberPage } from '../src/services/resultPages.js';
import { adjustmentPayload, clearAdjustmentRecovery, readAdjustment, sendAdjustment, submitAdjustment } from '../src/seller/adjustment-intent.js';

const maxId = '18446744073709551615';
const scope = { actorId: '9007199254740999', tenantId: '9007199254740998', storeId: '9007199254740997', productId: maxId };
const path = sellerProduct(storeScope(scope.tenantId, scope.storeId), maxId);
const maxPrice = '99999999999.99';
function memory() {
  const records = new Map();
  return {
    getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value),
    removeItem: key => records.delete(key), key: index => [...records.keys()][index], get length() { return records.size; },
  };
}

test('scoped JSON, public, binary media and 204 requests preserve exact values and options', async () => {
  const original = globalThis.fetch;
  const calls = [];
  const image = new Blob(['fixture'], { type: 'image/webp' });
  globalThis.fetch = async (url, options) => {
    calls.push({ url, ...options });
    if (options.method === 'DELETE') return new Response(null, { status: 204 });
    if (options.method === 'PUT') return new Response(JSON.stringify({ image: { id: maxId } }));
    if (url.includes('/media/')) return new Response(image);
    return new Response(JSON.stringify({ product: { id: maxId, price: maxPrice } }));
  };
  try {
    const { signal } = new AbortController();
    const options = { token: 'seller-token', signal };
    assert.deepEqual((await apiRequest(path, { ...options, method: 'PATCH', body: { price: maxPrice } })).product,
      { id: maxId, price: maxPrice });
    assert.equal(calls[0].url, '/api/tenants/9007199254740998/stores/9007199254740997/products/' + maxId);
    assert.equal(calls[0].headers.Authorization, 'Bearer seller-token');
    assert.equal(calls[0].body, JSON.stringify({ price: maxPrice }));
    await apiRequest(`${path}/inventory/adjustments`, { ...options, method: 'POST', body: { quantityDelta: 1 },
      headers: { 'Idempotency-Key': 'adjustment-key' } });
    assert.equal(new Headers(calls[1].headers).get('Idempotency-Key'), 'adjustment-key');
    const media = `${path}/media/${maxId}`;
    await apiRequest(media, { ...options, method: 'PUT', file: image });
    assert.equal(calls[2].body, image);
    assert.equal(calls[2].headers['Content-Type'], 'image/webp');
    const downloaded = await apiRequest(media, { ...options, binary: true });
    assert.equal(await downloaded.text(), 'fixture');
    assert.equal(calls[3].signal, signal);
    assert.equal(calls[3].headers.Authorization, 'Bearer seller-token');
    assert.doesNotMatch(calls[3].url, /token/);
    assert.equal(await apiRequest(media, { ...options, method: 'DELETE' }), undefined);
    await apiRequest(withQuery('/products', { q: 'قهوة Café', limit: '8' }));
    assert.equal(calls[5].headers.Authorization, undefined);
    assert.equal(new URL(calls[5].url, 'http://test.invalid').searchParams.get('q'), 'قهوة Café');
  } finally {
    globalThis.fetch = original;
  }
});

test('HTTP and transport failures remain distinguishable for mutation recovery', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'Media conflict' }), { status: 409 });
    await assert.rejects(apiRequest(path, { binary: true }), error => error instanceof ApiError && error.status === 409);
    globalThis.fetch = async () => { throw new TypeError('Network offline'); };
    await assert.rejects(apiRequest(path), error => error instanceof TypeError && !error.status);
  } finally {
    globalThis.fetch = original;
  }
});

test('catalogue query preserves Unicode and decimal strings and requires currency for comparisons', () => {
  const { error, filters } = catalogueQuery(new URLSearchParams({
    search: '  قهوة Café  ', categoryId: maxId, currency: 'EUR', minPrice: '0.00', maxPrice, sort: 'price-desc',
  }), true);
  assert.equal(error, '');
  assert.deepEqual(filters, { q: 'قهوة Café', categoryId: maxId, storeCategoryId: '', currency: 'EUR', minPrice: '0.00', maxPrice, sort: 'price-desc', availability: '' });
  assert.equal(priceLabel(maxPrice, 'EUR'), maxPrice + ' EUR');
  assert.equal(catalogueQuery(new URLSearchParams({ categoryId: maxId }), false).filters.categoryId, '');
  // The store category filters the whole marketplace; the API refuses it inside one store.
  assert.equal(catalogueQuery(new URLSearchParams({ storeCategoryId: '3' }), false).filters.storeCategoryId, '3');
  assert.equal(catalogueQuery(new URLSearchParams({ storeCategoryId: '3' }), true).filters.storeCategoryId, '');
  assert.equal(catalogueQuery(new URLSearchParams({ q: '', search: 'obsolete' }), true).filters.q, '');
  assert.match(catalogueQuery(new URLSearchParams({ sort: 'price-asc' }), false).error, /currency/);
  assert.match(catalogueQuery(new URLSearchParams({ currency: 'USD', minPrice: maxPrice, maxPrice: '99999999999.98' }), false).error, /exceed/);
  assert.match(catalogueQuery(new URLSearchParams({ currency: 'USD', maxPrice: '1e2' }), false).error, /decimal/);
  assert.equal(publicStore('scope/extra'), '/stores/scope%2Fextra');
});

test('cursor history is opaque, moves backwards and resets on scope or filter change', () => {
  let h = cursorHistory({}, 'a?currency=EUR', 'next', 'opaque+cursor=');
  h = cursorHistory(h, 'a?currency=EUR', 'next', 'second');
  assert.deepEqual(h.cursors, ['', 'opaque+cursor=', 'second']);
  h = cursorHistory(h, 'a?currency=EUR', 'previous');
  assert.deepEqual(h.cursors, ['', 'opaque+cursor=']);
  h = cursorHistory(h, 'b?currency=EUR');
  assert.deepEqual(h.cursors, ['']);
  assert.deepEqual(cursorHistory(h, 'b?currency=EUR', 'next', null).cursors, ['']);
});

test('an aborted older request cannot replace results from a newer scope', async () => {
  const first = new AbortController();
  const second = new AbortController();
  const updates = [];
  let settle;
  const older = loadCurrent(() => new Promise(resolve => { settle = resolve; }), first.signal, value => updates.push(value));
  first.abort();
  await loadCurrent(async () => ({ store: 'newer' }), second.signal, value => updates.push(value));
  settle({ store: 'older' });
  await older;
  assert.deepEqual(updates, [{ data: { store: 'newer' } }]);
});

test('stock validation uses signed bounded integers and normalized notes', () => {
  assert.deepEqual(adjustmentPayload('reduce', '4294967295', '  count correction '), { quantityDelta: -4294967295, note: 'count correction' });
  assert.deepEqual(adjustmentPayload('restock', '1', '  '), { quantityDelta: 1, note: null });
  for (const amount of ['0', '1e2', '1.5', '4294967296']) assert.throws(() => adjustmentPayload('restock', amount, ''));
  assert.throws(() => adjustmentPayload('reduce', '1', ' '), /required/);
  assert.throws(() => adjustmentPayload('restock', '1', 'أ'.repeat(501)), /500/);
});

test('adjustment persistence precedes dispatch and synchronous duplicate requests are blocked', async () => {
  const storage = memory();
  let finish;
  let sent = 0;
  const first = sendAdjustment({
    storage, scope, payload: adjustmentPayload('restock', '1', ''), makeKey: () => 'generated-key',
    send: (body, key) => {
      sent++;
      assert.deepEqual(body, { quantityDelta: 1 });
      assert.equal(readAdjustment(storage, scope).key, key);
      return new Promise(resolve => { finish = resolve; });
    },
  });
  await assert.rejects(sendAdjustment({ storage, scope, retry: true, send: () => { sent++; } }), /in progress/);
  assert.equal(sent, 1);
  finish();
  await first;
  assert.equal(readAdjustment(storage, scope), null);
});

test('ambiguous outcome survives reload, isolates scope, blocks replacement, and replays exact intent', async () => {
  const storage = memory();
  const calls = [];
  await assert.rejects(sendAdjustment({
    storage, scope, payload: adjustmentPayload('reduce', '2', ' audit note '), makeKey: () => 'first-key',
    send: (body, key) => { calls.push({ body, key }); throw new TypeError('lost response'); },
  }), /lost response/);
  const reloaded = readAdjustment(storage, scope);
  assert.equal(reloaded.note, 'audit note');
  assert.equal(reloaded.quantityDelta, -2);
  assert.equal(calls.length, 1);
  for (const field of Object.keys(scope)) assert.equal(readAdjustment(storage, { ...scope, [field]: '10' }), null);
  await assert.rejects(sendAdjustment({
    storage, scope, payload: adjustmentPayload('restock', '3', ''), send: () => assert.fail('replacement was dispatched'),
  }), /unresolved/);
  await assert.rejects(sendAdjustment({ storage, scope, retry: true, send: () => { throw new ApiError('Forbidden', 403); } }), /Forbidden/);
  assert.equal(readAdjustment(storage, scope).key, 'first-key');
  let confirmed = 0;
  await sendAdjustment({ storage, scope, retry: true, makeKey: () => assert.fail('generated a retry key'),
    send: (body, key) => { calls.push({ body, key }); return { inventory: { quantityOnHand: 6 } }; },
    onConfirmed: () => { assert.equal(readAdjustment(storage, scope), null); confirmed++; },
  });
  assert.equal(confirmed, 1);
  assert.deepEqual(calls[1], calls[0]);
  assert.equal(readAdjustment(storage, scope), null);
});

test('first definitive rejection clears intent while key mismatch and failed persistence remain safe', async () => {
  const storage = memory();
  const payload = adjustmentPayload('restock', '1', '');
  const options = { storage, scope, payload, makeKey: () => 'key' };
  await assert.rejects(sendAdjustment({ ...options, send: () => { throw new ApiError('Adjustment exceeds stock bounds or reserved quantity', 409); } }), /stock bounds/);
  assert.equal(readAdjustment(storage, scope), null);
  await assert.rejects(sendAdjustment({ ...options, send: () => { throw new ApiError('Idempotency key was used for another adjustment', 409); } }), /another adjustment/);
  assert.equal(readAdjustment(storage, scope).key, 'key');
  clearAdjustmentRecovery(storage);
  storage.setItem = () => { throw new Error('quota'); };
  await assert.rejects(sendAdjustment({ ...options, send: () => assert.fail('dispatched without persistence') }), /not submitted/);
});

test('malformed storage is blocked and explicit sign-out cleanup keeps unrelated session data', () => {
  const storage = memory();
  storage.setItem('keep-me', 'value');
  const key = 'matjari-stock-intent-v1:' + Object.values(scope).join(':');
  storage.setItem(key, '{ invalid JSON');
  assert.throws(() => readAdjustment(storage, scope), /invalid/);
  storage.setItem(key, JSON.stringify({ ...scope, actorId: '10', key: 'unsafe', quantityDelta: 1, note: null }));
  assert.throws(() => readAdjustment(storage, scope), /invalid/);
  clearAdjustmentRecovery(storage);
  assert.equal(readAdjustment(storage, scope), null);
  assert.equal(storage.getItem('keep-me'), 'value');
});

test('a new adjustment attempt clears the previous success before a rejection', async () => {
  let notice = '';
  const options = {
    storage: memory(), scope, makeKey: () => 'feedback-key',
    onAttempt: () => { notice = ''; },
    onConfirmed: () => { notice = 'confirmed'; },
    preparePayload: () => adjustmentPayload('restock', '1', ''),
  };
  await submitAdjustment({ ...options, send: async () => {} });
  assert.equal(notice, 'confirmed');

  await assert.rejects(submitAdjustment({ ...options, send: async () => {
    assert.equal(notice, '');
    throw new ApiError('Adjustment exceeds stock bounds or reserved quantity', 409);
  } }), /stock bounds/);
  assert.equal(notice, '');
  assert.equal(readAdjustment(options.storage, scope), null);
});

test('result pages are read back only for the same search, and never from a damaged entry', () => {
  const scope = '/products?q=lamp', trail = [{ cursor: '', ids: ['1'] }, { cursor: 'opaque' }];
  assert.deepEqual(readPages({ scope, trail, total: 60 }, scope), { trail, total: 60 });
  for (const saved of [undefined, null, 'x', { scope: '/products?q=bag', trail }, { scope, trail: [] }, { scope, trail: [{ cursor: 'a' }] },
    { scope, trail: [{ cursor: '' }, {}] }, { scope, trail: [{ cursor: '' }, { cursor: '' }] }, { scope, trail: [{ cursor: '' }, null] }]) assert.deepEqual(readPages(saved, scope), firstPage);
  const third = nextPages({ trail }, 'more', ['2', '3']);
  assert.deepEqual(third, [{ cursor: '', ids: ['1'] }, { cursor: 'opaque', ids: ['2', '3'] }, { cursor: 'more' }]);
  assert.deepEqual(previousPages({ trail: third }), third.slice(0, 2)); assert.equal(previousPages(firstPage), firstPage.trail);
});

test('the products of a page are remembered by history entry, fifty at most, and asked for in groups of eight', () => {
  const kept = new Map(), store = { getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) };
  for (let i = 0; i < 60; i++) rememberPage(`k${i}`, [String(i)], store);
  assert.equal(pageProducts('k9', store), undefined); assert.deepEqual(pageProducts('k59', store), ['59']);
  rememberPage('k59', ['7'], store); assert.deepEqual(pageProducts('k59', store), ['7']);
  store.setItem('matjari-result-pages', '{broken'); assert.equal(pageProducts('k59', store), undefined);
  assert.doesNotThrow(() => rememberPage('k', ['1'], { getItem: () => null, setItem: () => { throw new Error('full'); } }));
  assert.deepEqual(idGroups(['1', '2', '2', '0', 'x', 3, ...Array.from({ length: 8 }, (_, i) => String(i + 10))]), ['1,2,10,11,12,13,14,15', '16,17']);
  assert.deepEqual(idGroups(undefined), []);
});
