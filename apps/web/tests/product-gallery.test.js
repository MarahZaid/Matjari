import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { defaultProductPhoto, productPhotoCounts } from '../src/components/productGallery.js';

const root = new URL('../', import.meta.url);
const server = await createServer({ root: root.pathname, server: { middlewareMode: true, watch: null, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true }, appType: 'custom', logLevel: 'error' });
after(() => server.close());
const { PublicProductImage } = await server.ssrLoadModule('/src/components/ProductControls.jsx');
const { ProductThumb } = await server.ssrLoadModule('/src/components/ProductThumb.jsx');
const render = (component, props) => renderToStaticMarkup(createElement(component, props));

// The generator is the source of the shared catalogue: 200 stores with 60 products each.
const generator = readFileSync(new URL('../../database/completion/generate.py', root), 'utf8');
const catalogue = [...generator.match(/CATALOGUE = \(([\s\S]*?)\n\)/)[1].matchAll(/\("[^"]+", \(([^)]*)\)\)/g)].map(([, names]) => [...names.matchAll(/"([^"]+)"/g)].map(match => match[1]));
const products = Array.from({ length: 12000 }, (_, i) => {
  const slot = i % 60, names = catalogue[Math.floor(i / 60) % catalogue.length];
  return { id: String(i + 3), type: names[slot % 4], name: `${names[slot % 4]} / Model ${String(slot + 1).padStart(2, '0')}` };
});
const headphones = { id: '182', name: 'Headphones / Model 60' };
const uploaded = '/api/products/182/media/7?v=20261228101500123';

test('the gallery covers every generated product type and nothing else', () => {
  const slugs = catalogue.flat().map(name => name.toLowerCase().replaceAll(' ', '-'));
  assert.equal(slugs.length, 36);
  assert.deepEqual(Object.keys(productPhotoCounts).sort(), slugs.sort());
  for (const product of products) assert.ok(defaultProductPhoto(product).src.startsWith(`/product-images/${product.type.toLowerCase().replaceAll(' ', '-')}-`), product.name);
  assert.deepEqual(products.find(product => product.id === '182'), { ...headphones, type: 'Headphones' });
});

test('each type has 6 to 12 different WebP photos in two sizes, and no file is unused', () => {
  const expected = new Set(['README.md']), contents = new Set();
  for (const [slug, count] of Object.entries(productPhotoCounts)) {
    assert.ok(count >= 6 && count <= 12, slug);
    for (let n = 1; n <= count; n++) for (const [width, height, limit] of [[400, 300, 40], [800, 600, 122]]) {
      const name = `${slug}-${n}-${width}.webp`, file = readFileSync(new URL(`public/product-images/${name}`, root));
      assert.equal(file.toString('latin1', 8, 16), 'WEBPVP8 ', name);
      assert.deepEqual([file.readUInt16LE(26) & 0x3fff, file.readUInt16LE(28) & 0x3fff], [width, height], name);
      assert.ok(file.length <= limit * 1024, `${name} is ${file.length} bytes`);
      expected.add(name); contents.add(createHash('sha256').update(file).digest('hex'));
    }
  }
  assert.equal(contents.size, expected.size - 1);
  assert.deepEqual(readdirSync(new URL('public/product-images/', root)).sort(), [...expected].sort());
});

test('a product keeps its photo on every page, whatever the type of its ID', () => {
  assert.equal(defaultProductPhoto(headphones).src, defaultProductPhoto({ ...headphones, id: 182, sku: 'x' }).src);
  // Pinned: a change here would reassign the default photos.
  assert.deepEqual([182, 186, 722].map(id => defaultProductPhoto({ ...headphones, id }).src), ['/product-images/headphones-1-400.webp', '/product-images/headphones-2-400.webp', '/product-images/headphones-8-400.webp']);
});

test('products next to each other rarely share a photo', () => {
  const src = product => defaultProductPhoto(product).src, newest = products.toReversed();
  for (let i = 0; i + 20 <= newest.length; i += 20) assert.equal(new Set(newest.slice(i, i + 20).map(src)).size, 20);
  for (const type of catalogue.flat()) {
    const same = newest.filter(product => product.type === type);
    for (let i = 0; i + 4 <= same.length; i += 4) assert.ok(new Set(same.slice(i, i + 4).map(src)).size >= 3, type);
    assert.equal(new Set(same.map(src)).size, productPhotoCounts[type.toLowerCase().replaceAll(' ', '-')], type);
  }
});

test('names that are not generated never receive a stock photo', () => {
  for (const name of ['Headphones', 'PI-TEST Wireless Bluetooth Headphones Aurora', 'Orders Integration Test Product', 'Laptop / Model 01',
    'Headphones / Model', 'Headphones / Model 60 refurbished', 'constructor / Model 01', '', undefined]) assert.equal(defaultProductPhoto({ id: '1', name }), null, name);
  assert.equal(defaultProductPhoto(null), null);
  assert.equal(defaultProductPhoto({ name: 'Headphones / Model 60' }), null);
});

test('an uploaded photo always wins; the default one is labelled, lazy and sized', () => {
  const own = render(PublicProductImage, { path: uploaded, product: headphones, alt: headphones.name });
  assert.match(own, /\/api\/products\/182\/media\/7\?v=/);
  assert.doesNotMatch(own, /product-images|Illustrative/);
  const fallback = render(PublicProductImage, { product: headphones, alt: headphones.name });
  assert.match(fallback, /product-images\/headphones-\d+-400\.webp/);
  assert.match(fallback, /alt="Illustrative photo of headphones, not supplied by the store"/);
  assert.match(fallback, /<span class="photo-label"[^>]*>Illustrative photo</);
  assert.match(fallback, /width="800" height="600"/);
  assert.match(fallback, /loading="lazy"/);
  assert.match(render(PublicProductImage, { product: { id: '1', name: 'Hand-made mug' }, alt: 'Hand-made mug' }), /No photo yet/);
});

test('thumbnails follow the same order, also for photos that only members can open', () => {
  const own = render(ProductThumb, { image: { id: '7', url: uploaded }, product: headphones });
  assert.match(own, /\/media\/7/); assert.doesNotMatch(own, /product-images/);
  for (const token of ['member', undefined]) assert.doesNotMatch(render(ProductThumb, { image: { id: '7', url: '/api/tenants/1/stores/2/products/182/media/7' }, token, product: headphones }), /product-images/);
  assert.match(render(ProductThumb, { image: null, product: headphones }), /product-images\/headphones/);
  assert.match(render(ProductThumb, { image: null, product: { id: '1', name: 'Hand-made mug' } }), /product-tile/);
});
