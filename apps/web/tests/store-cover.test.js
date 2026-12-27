import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fallbackStoreCover, storeCoverGallery } from '../src/components/storeCoverGallery.js';

const galleries = Object.entries(storeCoverGallery);
const pick = (id, categorySlug) => fallbackStoreCover({ id: String(id), categorySlug });

test('the gallery holds 144 different local covers, 16 for each of the nine categories', () => {
  assert.equal(galleries.length, 9);
  const contents = new Set();
  for (const [category, gallery] of galleries) {
    assert.equal(new Set(gallery).size, 16, category);
    for (const path of gallery) {
      assert.match(path, /^\/store-covers\/[a-z-]+-\d+\.webp$/);
      const file = readFileSync(new URL(`../public${path}`, import.meta.url));
      assert.equal(file.toString('latin1', 8, 16), 'WEBPVP8 ', path);
      assert.deepEqual([file.readUInt16LE(26) & 0x3fff, file.readUInt16LE(28) & 0x3fff], [960, 540], path);
      assert.ok(file.length <= 92 * 1024, `${path} is ${file.length} bytes`);
      contents.add(createHash('sha256').update(file).digest('hex'));
    }
  }
  assert.equal(contents.size, 144);
});

test('a store keeps its cover between visits, whatever its name or address becomes', () => {
  for (const [category] of galleries) {
    assert.equal(pick(123, category), fallbackStoreCover({ id: 123, slug: 'renamed', name: 'New name', categorySlug: category }));
    assert.equal(pick('store-a', category), pick('store-a', category));
  }
  // Pinned: a change here would reassign every default cover.
  assert.deepEqual([1, 2, 1001, 98765].map(id => pick(id, 'books')), ['/store-covers/books-10.webp', '/store-covers/books-4.webp', '/store-covers/books-6.webp', '/store-covers/books-13.webp']);
  assert.equal(pick('abc', 'home-living'), fallbackStoreCover({ id: 'abc', category: 'Home & Living' }));
  assert.equal(pick(1, 'unknown'), '');
});

test('covers are shared evenly and neighbouring stores of a category rarely match', () => {
  for (const [category, gallery] of galleries) {
    // Same-category stores usually sit a fixed distance apart; nine is the gap when categories rotate.
    for (let gap = 1; gap <= 24; gap++) {
      const covers = Array.from({ length: 1600 }, (_, i) => pick(1001 + i * gap, category));
      const counts = gallery.map(path => covers.filter(cover => cover === path).length);
      assert.ok(Math.min(...counts) >= 85 && Math.max(...counts) <= 115, `${category}, gap ${gap}: ${counts}`);
      for (let i = 0; i + 12 <= covers.length; i++) {
        const page = new Set(covers.slice(i, i + 12)).size;
        assert.ok(page >= (gap === 9 ? 12 : 7), `${category}, gap ${gap}: ${page} covers on a page of 12`);
      }
    }
    const named = new Set(Array.from({ length: 200 }, (_, i) => pick(`store-${i}`, category)));
    assert.equal(named.size, 16, category);
  }
});
