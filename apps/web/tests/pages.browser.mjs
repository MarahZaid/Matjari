// Coming back to a page of results in Chrome: from a product, with Back and Forward, after a reload, and when the search
// behind the page has ended. Like home.browser.mjs it builds the website into a temporary folder and answers every API
// request itself. Needs Playwright (PLAYWRIGHT_MODULE) and Chrome.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url)), outDir = await mkdtemp(join(tmpdir(), 'matjari-pages-'));
for (const name of Object.keys(process.env)) if (name.startsWith('VITE_')) delete process.env[name];
process.env.VITE_API_URL = '/'; process.env.VITE_PRODUCT_SEARCH_ENABLED = '1';
await build({ root, envDir: false, logLevel: 'error', build: { outDir, emptyOutDir: true } });
const server = await preview({ root, envDir: false, logLevel: 'error', build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const playwright = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { chromium } = playwright.chromium ? playwright : playwright.default;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });

const store = { id: '1', name: 'Store 1', slug: 'store-1', description: null, currency: 'EUR', categoryId: '1', category: 'Beauty', categorySlug: 'beauty' };
const stores = Array.from({ length: 40 }, (_, i) => ({ ...store, id: String(i + 1), name: `Store ${i + 1}`, slug: `store-${i + 1}` }));
const kinds = ['Desk lamp', 'Headphones', 'Canvas bag', 'Notebook', 'Umbrella', 'Olive oil'];
const catalogue = Array.from({ length: 260 }, (_, i) => ({ id: String(i + 1), name: `${kinds[i % 6]} / Model ${i + 1}`, price: '12.50', currency: 'EUR', store, category: null, availability: i % 2 ? 'OUT_OF_STOCK' : 'IN_STOCK', images: [], primaryImage: null, description: 'x' }));

// Like the API: a cursor belongs to one set of filters, only the first page brings the total, and a search by text
// gives ranked cursors, which end.
async function open({ width = 1366, height = 768, delay = 60, options = {} } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, ...options });
  const page = await context.newPage(), state = { calls: [], ended: 0, products: catalogue, previews: 200 }; page.setDefaultTimeout(8000);
  const failures = []; page.on('pageerror', error => failures.push(error.message));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname.slice(4), query = url.searchParams, reply = (json, status = 200) => route.fulfill({ status, json });
    state.calls.push(path + url.search);
    await new Promise(resolve => setTimeout(resolve, delay));
    if (path === '/store-categories') return reply({ categories: [{ id: '1', name: 'Beauty', slug: 'beauty' }] });
    if (path === '/product-previews') return state.previews === 200 ? reply({ products: (query.get('ids') || '').split(',').map(id => state.products.find(product => product.id === id)).filter(Boolean) }) : reply({ error: 'x' }, state.previews);
    if (path === '/store-directory') { const from = (Number(query.get('page')) - 1) * 12; return reply({ stores: stores.slice(from, from + 12), total: 40 }); }
    if (path === '/stores/store-1' || path === '/stores/store-1/preview') return reply({ store });
    if (path === '/stores/store-1/product-categories') return reply({ categories: [], nextCursor: null });
    if (path === '/products' || path === '/stores/store-1/products') {
      const cursor = query.get('cursor'), scope = [path, ...['q', 'availability', 'sort', 'currency', 'minPrice', 'maxPrice', 'storeCategoryId'].map(name => query.get(name))].join('|');
      const saved = cursor && JSON.parse(Buffer.from(cursor.split('.')[0], 'base64url'));
      if (saved && saved[0] !== scope) return reply({ error: 'Invalid catalogue parameters' }, 400);
      if (saved && state.ended) return reply({ error: state.ended === 410 ? 'Search page expired. Restart your search.' : 'Not available' }, state.ended);
      const found = state.products.filter(product => product.name.toLowerCase().includes((query.get('q') || '').toLowerCase()) && (!query.get('availability') || product.availability === query.get('availability')));
      const rest = saved ? found.filter(product => Number(product.id) > saved[1]) : found, shown = rest.slice(0, 20);
      const nextCursor = rest.length > 20 ? Buffer.from(JSON.stringify([scope, Number(shown.at(-1).id)])).toString('base64url') + (query.get('q') ? '.signed' : '') : null;
      return reply({ products: shown, nextCursor, ...(!saved && { total: found.length }), ...(query.get('q') && { matching: 'ranked' }) });
    }
    const product = path.match(/^\/products\/\d+$/) && state.products.find(item => item.id === path.split('/')[2]);
    return product ? reply({ product }) : reply({ error: 'Not found' }, 404);
  });
  const names = () => page.locator('.catalog-layout .product-name').allTextContents(), y = () => page.evaluate(() => scrollY);
  const ready = async number => { await page.locator('.seller-pager').getByText(`Page ${number}`, { exact: true }).waitFor(); await page.locator('.catalog-layout .product-name').first().waitFor(); };
  return {
    page, state, names, y, ready,
    visit: async path => { await page.goto(origin + path); await page.locator('h1').first().waitFor(); await page.waitForLoadState('networkidle'); },
    turn: async (name, number) => { await page.getByRole('button', { name, exact: true }).click(); await ready(number); },
    scroll: async to => { await page.evaluate(top => window.scrollTo(0, top), to); await page.waitForTimeout(150); },
    // Clicked from the page itself: Playwright would scroll the card into its preferred place first.
    product: async index => { await page.locator('.catalog-layout .product-name').nth(index).evaluate(node => node.click()); await page.locator('.detail-copy h1').waitFor(); },
    lists: () => state.calls.filter(call => /^(\/stores\/store-1)?\/products(\?|$)/.test(call)),
    near: async to => { for (let i = 0; i < 60; i++) { if (Math.abs(await y() - to) < 60) return; await page.waitForTimeout(50); } assert.fail(`scrolled to ${await y()}, not ${to}`); },
    done: async () => { assert.deepEqual(failures, []); await context.close(); },
  };
}

const groups = {
  async filtered() {
    const { page, state, names, ready, visit, turn, scroll, product, lists, near, done } = await open();
    await visit('/products?availability=IN_STOCK&sort=name-asc&currency=EUR&maxPrice=50');
    for (const number of [2, 3, 4, 5]) await turn('Next', number);
    const address = page.url(), before = await names(), count = await page.locator('.results-count').textContent(); assert.equal(before.length, 20); assert.match(count, /130/);
    assert.ok(!/cursor|page/.test(address), 'the address holds only the filters');
    await scroll(900); await product(9); state.calls.length = 0;
    await page.goBack(); await ready(5); await near(900);
    assert.equal(page.url(), address); assert.deepEqual(await names(), before); assert.equal(await page.locator('.results-count').textContent(), count);
    assert.equal(lists().length, 1, 'one request, whatever the page'); assert.match(lists()[0], /cursor=/, 'a continued page, which the API does not record as a visit');
    assert.ok(await page.getByRole('radio', { name: 'In stock', exact: true }).isChecked()); assert.equal(await page.getByLabel('Sort products').inputValue(), 'name-asc'); assert.equal(await page.getByLabel('Maximum').inputValue(), '50');
    assert.equal(await page.locator('[data-reveal]').count(), 0, 'shown as it was left');
    await page.goForward(); await page.locator('.detail-copy h1').waitFor(); await page.goBack(); await ready(5); await near(900); assert.deepEqual(await names(), before, 'Forward and Back again');
    await page.reload(); await ready(5); await near(900); assert.deepEqual(await names(), before, 'and after a reload');
    state.calls.length = 0; await turn('Previous', 4); assert.equal(lists().length, 1); assert.notDeepEqual(await names(), before); await turn('Next', 5); assert.deepEqual(await names(), before);
    await page.getByRole('radio', { name: 'Out of stock', exact: true }).click(); await ready(1); assert.ok(!lists().at(-1).includes('cursor'), 'another filter starts at its first page');
    await page.goBack(); await ready(5); assert.deepEqual(await names(), before, 'and Back leaves it again');
    await done();
  },
  async history() {
    const { page, names, ready, y, visit, turn, scroll, near, done } = await open();
    await visit('/products'); const pages = [await names()];
    await scroll(700); await turn('Next', 2); assert.ok(await y() < 200, 'a new page starts at its first products'); pages.push(await names());
    await scroll(1000); await turn('Next', 3); pages.push(await names()); await scroll(500);
    await page.goBack(); await ready(2); assert.deepEqual(await names(), pages[1]); const second = await y(); assert.ok(second > 700, `page 2 returns to where Next was pressed, not ${second}`);
    await page.goBack(); await ready(1); assert.deepEqual(await names(), pages[0]);
    await page.goForward(); await ready(2); assert.deepEqual(await names(), pages[1]); await near(second);
    await page.goForward(); await ready(3); assert.deepEqual(await names(), pages[2]); await near(500);
    await visit('/'); await visit('/products'); await ready(1); assert.deepEqual(await names(), pages[0], 'arriving anew starts at the first page');
    await done();
  },
  async ranked() {
    const { page, state, names, ready, visit, turn, scroll, product, lists, near, done } = await open();
    await visit('/products?q=lamp&availability=IN_STOCK'); await turn('Next', 2);
    const address = page.url(), before = await names(); await scroll(600); await product(6);
    state.calls.length = 0; await page.goBack(); await ready(2); await near(600); assert.deepEqual(await names(), before); assert.equal(lists().length, 1); assert.ok(!state.calls.some(call => call.startsWith('/product-previews')));
    await product(6); state.ended = 410; state.products = catalogue.filter(item => !before[0].endsWith(` ${item.id}`)).map(item => ({ ...item, price: '9.75' })); state.calls.length = 0;
    await page.goBack(); await ready(2); await near(600);
    assert.equal(page.url(), address); assert.deepEqual(await names(), before.slice(1), 'the same products in the same order, without the one no longer sold');
    assert.match(await page.locator('.product-bottom').first().textContent(), /9[.,]75/, 'at the price of now');
    assert.ok(lists().every(call => call.includes('cursor=')), 'no search is recorded again');
    // The product page may still have been asking for its own previews when it was left.
    assert.equal(state.calls.slice(state.calls.indexOf(lists()[0]) + 1).filter(call => call.startsWith('/product-previews?ids=')).length, 3, 'twenty products in groups of eight');
    await page.getByText('These are the products you were looking at.').waitFor(); assert.ok(await page.getByRole('button', { name: 'Next', exact: true }).isDisabled());
    await page.reload(); await ready(2); assert.deepEqual(await names(), before.slice(1), 'a reload still knows them');
    await page.getByRole('button', { name: 'Restart search' }).click(); await ready(1); assert.equal(page.url(), address, 'with the same filters'); assert.ok(!lists().at(-1).includes('cursor'));
    await done();
  },
  async unavailable() {
    for (const status of [400, 410, 503]) {
      const { page, state, ready, visit, turn, product, done } = await open();
      await visit('/products?q=lamp'); await turn('Next', 2); await product(2); state.ended = status; state.previews = 500;
      await page.goBack(); await page.getByRole('alert').waitFor(); const address = page.url();
      await page.getByRole('button', { name: 'Restart search' }).click(); await ready(1); assert.equal(page.url(), address); assert.equal(await page.getByRole('alert').count(), 0);
      await done();
    }
    // The next page of a search that ended while the first was being read: there is nothing to bring back.
    const { page, state, ready, visit, done } = await open();
    await visit('/products?q=lamp'); state.ended = 410; await page.getByRole('button', { name: 'Next', exact: true }).click();
    await page.getByText('Search page expired. Restart your search.').waitFor(); await page.goBack(); await ready(1); await done();
    // A failure of the connection keeps the page and offers to try again.
    const other = await open(); await other.visit('/products'); await other.turn('Next', 2); const before = await other.names(); await other.product(2); other.state.ended = 500;
    await other.page.goBack(); await other.page.getByRole('alert').waitFor(); other.state.ended = 0; await other.page.getByRole('button', { name: 'Retry' }).click(); await other.ready(2); assert.deepEqual(await other.names(), before); await other.done();
  },
  async changed() {
    const { page, state, ready, visit, turn, product, done } = await open();
    await visit('/products?availability=OUT_OF_STOCK'); await turn('Next', 2); await turn('Next', 3); await product(1); state.products = catalogue.slice(0, 60);
    await page.goBack(); await page.getByRole('heading', { name: 'Nothing left on this page' }).waitFor(); await page.getByRole('button', { name: 'Go to the first page' }).click(); await ready(1);
    await page.evaluate(() => { const { usr, ...rest } = history.state; history.replaceState({ ...rest, usr: { results: { scope: 'other', trail: [{ cursor: '' }, { cursor: 'x' }] } } }, ''); return usr; }); await page.reload(); await ready(1);
    await done();
  },
  async stores() {
    const { page, state, names, ready, y, visit, turn, scroll, product, near, done } = await open();
    await visit('/stores/store-1?availability=IN_STOCK'); await turn('Next', 2); await turn('Next', 3); const address = page.url(), before = await names();
    await scroll(1000); await product(8); state.calls.length = 0; await page.goBack(); await ready(3); await near(1000); assert.equal(page.url(), address); assert.deepEqual(await names(), before);
    assert.equal(state.calls.filter(call => call.startsWith('/stores/store-1/products')).length, 1);
    await visit('/stores?sort=newest'); await scroll(500); await page.locator('.directory-pagination button').last().evaluate(node => node.click()); await page.getByText('Page 2 of 4').waitFor(); await page.waitForLoadState('networkidle'); assert.ok(await y() < 5);
    await scroll(300); await page.locator('.store-card a').nth(4).evaluate(node => node.click()); await page.waitForURL('**/stores/store-*'); await page.goBack(); await page.getByText('Page 2 of 4').waitFor(); await near(300); assert.match(page.url(), /sort=newest&page=2/);
    await page.goBack(); await page.getByText('Page 1 of 4').waitFor(); await near(500);
    await done();
  },
  async phone() {
    const { page, names, ready, visit, turn, scroll, product, near, done } = await open({ width: 390, height: 844, options: { hasTouch: true, isMobile: true } });
    await visit('/products?q=bag'); await turn('Next', 2); const before = await names(); await scroll(1400); await product(9);
    await page.goBack(); await ready(2); await near(1400); assert.deepEqual(await names(), before); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390);
    await done();
  },
  async reveals() {
    const shown = page => page.evaluate(() => [...document.querySelectorAll('[data-reveal]')].filter(node => { const box = node.getBoundingClientRect(); return box.height && box.bottom > 0 && box.top < innerHeight * .9 && Number(getComputedStyle(node).opacity) < .5; }).length);
    const { page, visit, scroll, done } = await open(); await visit('/');
    for (const share of [1, .25, .6, .1, .8]) {
      await page.evaluate(part => window.scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * part), share); await page.waitForTimeout(500);
      assert.equal(await shown(page), 0, `nothing on the screen is blank half a second after a jump to ${share}`);
    }
    await page.evaluate(() => { window.played = 0; document.addEventListener('animationstart', event => { if (event.target.dataset?.reveal) window.played++; }); });
    await scroll(0); await scroll(3000); await scroll(0); assert.equal(await page.evaluate(() => window.played), 0, 'a section seen before does not enter again'); await done();
    const calm = await open({ options: { reducedMotion: 'reduce' } }); await calm.visit('/products'); await calm.turn('Next', 2); assert.equal(await calm.page.locator('[data-reveal]').count(), 0);
    await calm.scroll(800); await calm.product(8); await calm.page.goBack(); await calm.ready(2); await calm.near(800); await calm.done();
  },
};

let failed = 0;
const queue = Object.keys(groups).filter(name => !process.env.GROUPS_ONLY || process.env.GROUPS_ONLY.split(',').includes(name));
try {
  await Promise.all([1, 2, 3, 4].map(async () => { for (let name = queue.shift(); name; name = queue.shift()) try { await groups[name](); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}: ${error.stack}`); } }));
} finally { await browser.close(); await server.close(); await rm(outDir, { recursive: true, force: true }); }
process.exitCode = failed ? 1 : 0;
