import test from 'node:test';
import assert from 'node:assert/strict';
import { closestProducts } from '../src/related.js';
import { pickRelated } from '../../web/src/services/relatedProducts.js';

const newest = 100, sent = 24; // previewLimit in public-catalogue.js

// The catalogue of database/completion/generate.py: 200 stores, 60 products each, all listed at the same moment.
const types = [['Cotton shirt', 'Linen trousers', 'Wool jacket', 'Everyday scarf'], ['Desk lamp', 'Ceramic bowl', 'Cotton towel', 'Oak shelf'], ['USB cable', 'Wireless mouse', 'Phone stand', 'Headphones'],
  ['Hand cream', 'Face cleanser', 'Hair brush', 'Soap bar'], ['Notebook', 'Travel journal', 'History book', 'Sketch pad'], ['Canvas bag', 'Leather belt', 'Key holder', 'Watch strap'],
  ['Yoga mat', 'Water bottle', 'Training gloves', 'Jump rope'], ['Olive oil', 'Coffee beans', 'Date syrup', 'Herbal tea'], ['Storage box', 'Reusable cup', 'Umbrella', 'Desk organizer']];
const catalogue = Array.from({ length: 12000 }, (_, i) => {
  const store = Math.floor(i / 60) + 1, slot = i % 60, id = i + 1;
  return { id: String(id), name: `${types[(store - 1) % 9][slot % 4]} / Model ${String(slot + 1).padStart(2, '0')}`, price: ((500 + id * 7919 % 29500) / 100).toFixed(2),
    currency: ['USD', 'ILS', 'JOD'][store % 3], availability: 'IN_STOCK', primaryImage: null, store: { slug: `store-${store}` }, department: (store - 1) % 9 };
});

test('the short list leads the website to the same similar products, with the same photos, as all candidates', () => {
  const departments = Array.from({ length: 9 }, (_, d) => catalogue.filter(product => product.department === d).reverse().slice(0, newest));
  let compared = 0, bytesAll = 0, bytesSent = 0;
  // Every product of the stores the candidates come from, and a sample of the others.
  for (const product of catalogue.filter((entry, i) => i % 7 === 0 || i >= 12000 - 18 * 60)) {
    const all = departments[product.department], short = closestProducts(product, all, sent);
    assert.ok(short.length <= sent);
    assert.deepEqual(pickRelated(product, short).map(entry => entry.id), pickRelated(product, all).map(entry => entry.id), `product ${product.id}`);
    compared++; bytesAll += JSON.stringify(all).length; bytesSent += JSON.stringify(short).length;
  }
  assert.ok(compared > 2000); assert.ok(bytesSent < bytesAll * 0.3);
});

test('neither the product itself nor its store is proposed, and equal names are ordered by price in the same currency', () => {
  const item = (id, name, price, store, currency = 'USD') => ({ id, name, price, currency, store: { slug: store } }), main = item('1', 'Desk lamp / Model 01', '50.00', 'a');
  const list = [main, item('2', 'Desk lamp / Model 02', '50.00', 'a'), item('3', 'Oak shelf / Model 03', '50.00', 'b'), item('4', 'Desk lamp / Model 04', '50.00', 'b', 'EUR'), item('5', 'Desk lamp / Model 05', '70.00', 'b'), item('6', 'Desk lamp / Model 06', '55.00', 'c')];
  assert.deepEqual(closestProducts(main, list, 10).map(entry => entry.id), ['6', '5', '4', '3']);
  assert.deepEqual(closestProducts(main, list, 2).map(entry => entry.id), ['6', '5']); assert.deepEqual(closestProducts(main, [], 2), []);
});
