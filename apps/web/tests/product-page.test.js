import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultProductPhoto, productPhotoCounts } from '../src/components/productGallery.js';
import { productDescription } from '../src/components/productCopy.js';
import { productPhotos } from '../src/components/productPhotos.js';
import { clampView, fitSize, hoverScale, maxScale, zoomAround } from '../src/components/zoom.js';
import { clearRecent, forgetProduct, readRecent, RECENT_KEY, rememberProduct } from '../src/services/recentlyViewed.js';
import { pickRelated } from '../src/services/relatedProducts.js';
import { remembered } from '../src/services/remembered.js';

const placeholder = 'Synthetic home catalogue listing';
const image = (id, product = 5) => ({ id: String(id), url: `/api/products/${product}/media/${id}?v=1` });

test('every generated type has its own copy, free of facts the catalogue does not hold', () => {
  const seen = new Set();
  for (const slug of Object.keys(productPhotoCounts)) {
    const text = productDescription({ name: `${slug.replaceAll('-', ' ')} / Model 07`, description: placeholder });
    assert.match(text, /^[A-Z].*\.$/, slug);
    assert.ok(text.length < 90 && !/synthetic|\d|warrant|deliver|ship|free|discount|best|premium|waterproof|organic/i.test(text), text);
    seen.add(text);
  }
  assert.equal(seen.size, 36);
});

test('a description is replaced only when both the name and the text are generated', () => {
  const name = 'Desk lamp / Model 05';
  for (const description of ['Hand-made in Nablus.', `${placeholder}, but I edited it`, 'Synthetic leather wallet']) assert.equal(productDescription({ name, description }), description);
  assert.equal(productDescription({ name: 'Desk lamp', description: placeholder }), placeholder);
  assert.equal(productDescription({ name: 'Rocket / Model 05', description: placeholder }), placeholder);
  for (const description of [null, undefined, '']) assert.equal(productDescription({ name, description }), '');
});

test('uploaded photos come first and in order; a stock photo stands alone', () => {
  const name = 'Headphones / Model 60', id = '182';
  const uploaded = productPhotos({ id, name, images: [image(9), image(4)], primaryImage: image(9) });
  assert.deepEqual(uploaded.map(photo => [photo.key, Boolean(photo.illustrative)]), [['9', false], ['4', false]]);
  assert.equal(productPhotos({ id, name, images: [], primaryImage: image(3) }).length, 1);
  const stock = productPhotos({ id, name, images: [], primaryImage: null });
  assert.equal(stock.length, 1);
  assert.equal(stock[0].illustrative, true);
  assert.match(stock[0].alt, /not supplied by the store/);
  assert.match(stock[0].full, /-800\.webp$/);
  assert.deepEqual(productPhotos({ id, name: 'Headphones', images: [], primaryImage: null }), []);
  assert.deepEqual(productPhotos({ id, name, images: [{ id: '1', url: 'https://elsewhere.test/x.png' }], primaryImage: null }), []);
});

test('zoom follows the resolution of the file and keeps the photo on the stage', () => {
  assert.equal(hoverScale(300, 700), 1, 'nothing to magnify in a small file');
  assert.ok(hoverScale(800, 660) > 2 && hoverScale(4000, 600) === 2.5 && hoverScale(800, 0) === 1);
  const stage = { width: 1000, height: 800 }, fit = fitSize({ width: 800, height: 600 }, stage), max = maxScale(800, fit.width);
  assert.ok(fit.width <= 1000 && fit.height <= 800 && Math.abs(fit.width / fit.height - 4 / 3) < 1e-9);
  assert.deepEqual(fitSize({ width: 30, height: 30 }, stage), { width: 40, height: 40 });
  assert.deepEqual(fitSize({ width: 0, height: 0 }, stage), { width: 0, height: 0 });
  assert.deepEqual(clampView({ scale: .2, x: 500, y: -500 }, fit, stage, max), { scale: 1, x: 0, y: 0 });
  assert.equal(clampView({ scale: 99, x: 0, y: 0 }, fit, stage, max).scale, max);
  const edge = clampView({ scale: 2, x: 9999, y: 0 }, fit, stage, 2);
  assert.equal(edge.x, (fit.width * 2 - stage.width) / 2);
  const at = { x: 100, y: 50 }, view = zoomAround({ scale: 1.5, x: 0, y: 0 }, 2, at, fit, stage, 2);
  assert.ok(Math.abs((at.x - view.x) / 2 - at.x / 1.5) < 1e-9, 'the point under the cursor stays there');
});

const memory = () => { const values = new Map(); return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }; };
test('recently viewed keeps eight IDs, newest first, and survives damaged or blocked storage', () => {
  const store = memory();
  for (let id = 1; id <= 10; id++) rememberProduct(id, store);
  rememberProduct('5', store);
  assert.deepEqual(readRecent(store), ['5', '10', '9', '8', '7', '6', '4', '3']);
  assert.equal(store.getItem(RECENT_KEY), '["5","10","9","8","7","6","4","3"]', 'nothing but IDs');
  assert.ok(!forgetProduct('10', store).includes('10'));
  clearRecent(store); assert.equal(store.getItem(RECENT_KEY), null);
  for (const damaged of ['{', '{}', 'null', '[1,"x","../7","7","7"]']) { store.setItem(RECENT_KEY, damaged); assert.deepEqual(readRecent(store), damaged.startsWith('[') ? ['7'] : []); }
  const blocked = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); }, removeItem() { throw Error('blocked'); } };
  assert.deepEqual(readRecent(blocked), []); rememberProduct('1', blocked); clearRecent(blocked); assert.deepEqual(readRecent(undefined), []);
});

const item = (id, name, store, price, extra = {}) => ({ id, name, price, currency: 'USD', availability: 'IN_STOCK', primaryImage: { id, url: 'x' }, store: { slug: store }, ...extra });
test('related products: on sale, from other stores, most alike first, without repeats', () => {
  const product = item('1', 'Headphones / Model 01', 'a', '50.00');
  const list = [item('1', 'Headphones / Model 01', 'z', '50.00'), item('2', 'Headphones / Model 02', 'a', '50.00'), item('3', 'Headphones / Model 03', 'b', '50.00', { availability: 'OUT_OF_STOCK' }),
    item('4', 'USB cable / Model 04', 'b', '50.00'), item('5', 'Headphones / Model 05', 'b', '90.00'), item('6', 'Headphones / Model 06', 'b', '55.00'), item('6', 'Headphones / Model 06', 'b', '55.00'),
    item('7', 'Headphones / Model 07', 'b', '51.00', { currency: 'EUR' }), item('8', 'Headphones / Model 08', 'c', '300.00')];
  assert.deepEqual(pickRelated(product, list).map(entry => entry.id), ['6', '5', '8', '7']);
  assert.deepEqual(pickRelated(product, []), []);
});

test('related products show different stock photos, none of them the main one, while similarity comes first', () => {
  const stock = (id, store = `s${id}`, name = 'Headphones') => item(String(id), `${name} / Model 01`, store, '50.00', { primaryImage: null }), src = entry => defaultProductPhoto(entry).src;
  const main = stock(1, 'a'), many = Array.from({ length: 60 }, (_, i) => stock(i + 2)), photos = pickRelated(main, many).map(src);
  assert.equal(new Set([src(main), ...photos]).size, 5);
  const twins = many.filter(entry => src(entry) === src(main)).slice(0, 2), fresh = many.find(entry => src(entry) !== src(main)), other = stock(900, 'z', 'USB cable');
  assert.ok(twins.length === 2 && fresh);
  assert.deepEqual(pickRelated(main, [...twins, other, fresh]).map(entry => entry.id), [fresh.id, twins[0].id, twins[1].id, other.id], 'a repeated photo of the same type still beats another type');
  const uploaded = { ...twins[0], primaryImage: { id: '1', url: 'x' } };
  assert.equal(pickRelated(main, [uploaded, fresh])[0], uploaded, 'a photo from the merchant is never a repetition');
});

test('an answer is shared for its lifetime, and a failure is asked for again', async () => {
  let calls = 0, time = 0;
  const get = remembered(async key => { calls++; if (key === 'bad') throw Error('no'); return key; }, 100, () => time);
  await Promise.all([get('a'), get('a')]); assert.equal(calls, 1);
  time = 101; await get('a'); assert.equal(calls, 2);
  await assert.rejects(get('bad')); await assert.rejects(get('bad')); assert.equal(calls, 4);
});
