import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { arrangeDepartments, collage, departmentSlug, kindLink, productPhoto, scenes, sellPhoto, uniqueLinks } from '../src/pages/home/content.js';
import { categories } from '../src/data/marketplace.js';
import { gridLayout } from '../src/components/gridLayout.js';
import { productPhotoCounts } from '../src/components/productGallery.js';
import { createScrollMemory, pageId } from '../src/services/scrollMemory.js';
import { most, stagger, step } from '../src/services/reveal.js';

const shipped = photo => [photo.src, ...(photo.srcSet?.split(', ').map(item => item.split(' ')[0]) ?? [])].every(path => existsSync(new URL(`../public${path}`, import.meta.url)));
const slugs = ['accessories', 'beauty', 'books', 'electronics', 'fashion', 'food-grocery', 'home-living', 'other', 'sports'];

test('every home page photo ships with the site and has a credit', () => {
  const credits = readFileSync(new URL('../public/product-images/README.md', import.meta.url), 'utf8');
  for (const name of [...collage.map(item => item.photo), ...scenes.flatMap(scene => [scene.photo, scene.detail])]) {
    assert.ok(shipped(productPhoto(name)), name);
    assert.ok(credits.includes(`\`${name}\``), `${name} is credited`);
  }
  for (const { photo, slug } of arrangeDepartments(slugs.map(slug => ({ slug })))) assert.ok(photo && shipped(photo), slug);
  assert.ok(shipped(sellPhoto));
});
test('links name kinds of product that the catalogue has', () => {
  for (const kind of [...collage.map(item => item.kind), ...scenes.flatMap(scene => scene.kinds)]) {
    assert.ok(Object.hasOwn(productPhotoCounts, kind[1].replaceAll(' ', '-')), kind[1]);
    assert.ok(categories.includes(kind[2]), `the demo has ${kind[2]}`);
  }
  assert.deepEqual(kindLink(['Desk lamps', 'desk lamp', 'Home & Living'], true), { label: 'Desk lamps', to: '/products?search=desk+lamp' });
  assert.deepEqual(kindLink(['Desk lamps', 'desk lamp', 'Home & Living'], false), { label: 'Home & Living', to: '/products?category=Home+%26+Living' });
  assert.equal(uniqueLinks([{ to: 'a' }, { to: 'b' }, { to: 'a' }]).length, 2);
});
test('departments keep a fixed order and unknown ones come last', () => {
  assert.deepEqual(arrangeDepartments([{ slug: 'garden' }, ...slugs.map(slug => ({ slug }))].slice(0, 8)).map(item => item.slug), ['home-living', 'fashion', 'electronics', 'accessories', 'beauty', 'books', 'food-grocery', 'garden']);
  assert.deepEqual(categories.map(departmentSlug).filter(slug => !arrangeDepartments([{ slug }])[0].photo), []);
});
test('a showcase needs seven products', () => {
  assert.equal(gridLayout(7, { showcase: true }), 'showcase');
  assert.equal(gridLayout(5, { showcase: true }), 'by-four');
  assert.equal(gridLayout(2, { showcase: true }), 'sparse');
  assert.equal(gridLayout(12, {}), '');
});
test('the last card of a long grid does not wait longer than the sixth', () => {
  assert.deepEqual([0, 1, most, 40].map(stagger), [0, step, most * step, most * step]);
  assert.ok(most * step <= 300);
});
test('scroll positions belong to one visit of one page, and old ones are dropped', () => {
  const memory = createScrollMemory(new Map());
  memory.set(pageId({ key: 'a', pathname: '/products' }), 812.4);
  assert.equal(memory.get('a:/products'), 812); assert.equal(memory.get('a:/stores'), 0);
  for (let i = 0; i < 50; i++) memory.set(`k${i}`, i);
  assert.equal(memory.get('a:/products'), 0); assert.equal(memory.get('k49'), 49);
});
