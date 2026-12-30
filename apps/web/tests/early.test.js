import test from 'node:test';
import assert from 'node:assert/strict';
import { requestEarly, takeEarly } from '../src/services/early.js';
import { catalogueQuery, firstStoreRequests, withQuery } from '../src/services/products.js';

test('an early answer is taken once, and one that nobody took is forgotten with the page', async () => {
  const asked = [], request = path => { asked.push(path); return path === '/bad' ? Promise.reject(new Error('no')) : Promise.resolve(path); };
  const leave = requestEarly(['/a', '/b', '/bad'], request);
  requestEarly(['/a'], request); assert.deepEqual(asked, ['/a', '/b', '/bad'], 'a waiting request is not sent again');
  assert.equal(await takeEarly('/a'), '/a'); assert.equal(takeEarly('/a'), undefined);
  await assert.rejects(takeEarly('/bad'), /no/, 'the failure reaches whoever shows it');
  leave(); assert.equal(takeEarly('/b'), undefined);
  requestEarly(['/a'], request); leave(); assert.equal(await takeEarly('/a'), '/a', 'leaving a page forgets only its own requests');
});

test('the store page asks early for exactly what its catalogue asks for, and for nothing it would not use', () => {
  assert.deepEqual(firstStoreRequests('a b', '', null), ['/stores/a%20b/products?sort=newest', '/stores/a%20b/product-categories?limit=100']);
  const search = '?q=lamp&categoryId=7&availability=IN_STOCK', { filters } = catalogueQuery(new URLSearchParams(search), true);
  assert.equal(firstStoreRequests('a', search, null)[0], withQuery('/stores/a/products', { ...filters, cursor: '' }));
  for (const [query, state] of [['?sort=price-asc', null], ['?minPrice=5', null], ['', { results: { scope: 'x' } }]]) assert.deepEqual(firstStoreRequests('a', query, state), [], query);
});
