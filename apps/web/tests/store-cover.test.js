import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fallbackStoreCover, storeCoverGallery } from '../src/components/storeCoverGallery.js';

test('category covers are local, distinct and stable even for repeating seed categories', () => {
  for (const [category, gallery] of Object.entries(storeCoverGallery)) {
    assert.ok(new Set(gallery).size === gallery.length);
    assert.ok(gallery.every(path => path.startsWith('/store-covers/') && path.endsWith('.webp') && existsSync(new URL(`../public${path}`, import.meta.url))));
    assert.equal(fallbackStoreCover({id:'123', categorySlug:category}), fallbackStoreCover({id:'123', slug:'renamed', categorySlug:category}));
    const selection = new Set(Array.from({length: 100}, (_, i) => fallbackStoreCover({id:String(1001 + i * 9), categorySlug:category})));
    assert.equal(selection.size, gallery.length, `${category} should vary for same-category seed IDs`);
  }
  assert.equal(fallbackStoreCover({id:'1',categorySlug:'unknown'}), '');
});
