// Home page, scroll reveals and card interactions in Chrome. Like shopfront.browser.mjs it builds the website into a
// temporary folder and answers every API request itself. Needs Playwright (PLAYWRIGHT_MODULE) and Chrome.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';
import { missingImagesReplaced } from './missing-images.mjs';

const root = fileURLToPath(new URL('../', import.meta.url)), outDir = await mkdtemp(join(tmpdir(), 'matjari-home-'));
for (const name of Object.keys(process.env)) if (name.startsWith('VITE_')) delete process.env[name];
process.env.VITE_API_URL = '/';
await build({ root, envDir: false, logLevel: 'error', build: { outDir, emptyOutDir: true } });
const server = await preview({ root, envDir: false, logLevel: 'error', build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const playwright = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { chromium } = playwright.chromium ? playwright : playwright.default;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });

const categories = [['1', 'Accessories'], ['2', 'Beauty'], ['3', 'Books'], ['4', 'Electronics'], ['5', 'Fashion'], ['6', 'Food & Grocery'], ['7', 'Home & Living'], ['8', 'Other'], ['9', 'Sports']]
  .map(([id, name]) => ({ id, name, slug: name.toLowerCase().replace(/[^a-z]+/g, '-') }));
const stores = Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1), name: `Store ${i + 1}`, slug: `store-${i + 1}`, description: i % 3 ? 'Goods for every day.' : null, currency: 'EUR', categoryId: String(i % 9 + 1), category: categories[i % 9].name, categorySlug: categories[i % 9].slug }));
const kinds = ['Desk lamp', 'Headphones', 'Canvas bag', 'Notebook', 'Umbrella', 'Olive oil'];
const products = Array.from({ length: 24 }, (_, i) => ({ id: String(i + 1), name: `${kinds[i % 6]} / Model ${i + 10}`, price: '99999999.50', currency: 'EUR', store: stores[i % 12], category: null, availability: i % 9 === 8 ? 'OUT_OF_STOCK' : 'IN_STOCK', images: [], primaryImage: null, description: 'x' }));

async function open({ customer, width = 1366, height = 768, theme = 'light', recent = [], delay = 0, options = {}, before } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, ...options });
  await context.addInitScript(([token, value, ids]) => {
    if (location.protocol === 'about:') return;
    if (token) sessionStorage.setItem('matjari-token', 't');
    localStorage.setItem('matjari-theme', value); if (ids.length) localStorage.setItem('matjari-recently-viewed', JSON.stringify(ids));
    window.shift = 0; new PerformanceObserver(list => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shift += entry.value; }).observe({ type: 'layout-shift', buffered: true });
  }, [customer, theme, recent]);
  if (before) await context.addInitScript(before);
  const page = await context.newPage(), state = { calls: [], cart: [], fail: false }; page.setDefaultTimeout(8000);
  const failures = []; page.on('pageerror', error => failures.push(error.message));
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.slice(4), reply = (json, status = 200) => route.fulfill({ status, json });
    state.calls.push(path + url.search);
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    if (path === '/auth/me') return reply({ user: { id: '1', fullName: 'Lina Qasem', email: 'x@example.test', platformRole: 'customer' }, memberships: [] });
    if (path === '/store-categories') return reply({ categories });
    if (path === '/cart') return reply({ cart: { items: state.cart } });
    if (path === '/cart/items') { if (state.fail) return reply({ error: 'Insufficient available stock' }, 409); state.cart = [...state.cart, { ...request.postDataJSON(), name: 'x' }]; return reply({}, 201); }
    if (path === '/product-previews') return reply({ products: products.filter(product => (url.searchParams.get('ids') || '').split(',').includes(product.id)) });
    if (path === '/products') return reply({ products: products.slice(0, Number(url.searchParams.get('limit')) || 24), nextCursor: null });
    if (path === '/store-directory') { const size = Number(url.searchParams.get('pageSize')); return reply({ stores: (state.stores || stores).slice(0, size), total: 30 }); }
    if (state.cover && /^\/stores\/[^/]+\/cover$/.test(path)) return route.fulfill({ contentType: 'image/png', body: state.cover });
    const product = path.match(/^\/products\/(\d+)$/) && products.find(item => item.id === path.split('/')[2]);
    return product ? reply({ product }) : reply({ error: 'Not found' }, 404);
  });
  const visit = async (path = '/') => { await page.goto(origin + path); await page.locator('h1').first().waitFor(); await page.waitForLoadState('networkidle'); };
  const through = async () => { for (let i = 0; i < 60; i++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(50); if (await page.evaluate(() => scrollY + innerHeight >= document.documentElement.scrollHeight - 2)) break; } await page.waitForTimeout(1300); };
  return { page, state, visit, through, waiting: () => page.locator('[data-reveal=wait]').count(), done: async () => { assert.deepEqual(failures, []); await context.close(); } };
}
const until = async (check, text) => { for (let i = 0; i < 80; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); } assert.fail(text); };
const views = state => state.calls.filter(call => !call.endsWith('/cover'));

// Presses. Each one is what a hand does: move, press, hold, let go. Nothing is forced and nothing is tried again.
// The page notes which link every event reached and where that link was, so a lost click explains itself.
const held = 90;
const recorder = () => {
  window.events = [];
  for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'click']) window.addEventListener(type, event => {
    const link = event.target.closest?.('a, button'); window.events.push({ type, link: link?.getAttribute('href') ?? link?.ariaLabel ?? null, top: link && link.getBoundingClientRect().top, scroll: window.scrollY });
  }, true);
};
const tail = page => page.evaluate(() => window.events.splice(0));
async function press(page, { x, y }, touch) {
  if (!touch) { await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(held); return page.mouse.up(); }
  touch.session ||= await page.context().newCDPSession(page);
  await touch.session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await page.waitForTimeout(held);
  await touch.session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
// A wheel turn arrives some frames later. Aiming before the page has come to rest would test the aim, not the page.
async function turn(page, ...steps) {
  const from = await page.evaluate(() => window.scrollY); for (const step of steps) await page.mouse.wheel(0, step);
  await page.evaluate(([start, distance]) => new Promise(resolve => {
    const goal = Math.min(start + distance, document.documentElement.scrollHeight - innerHeight);
    const look = () => Math.abs(window.scrollY - goal) < 1 ? resolve() : requestAnimationFrame(look); look();
  }), [from, steps.reduce((sum, step) => sum + step, 0)]);
}
// A point at `height` of a product name that is on the screen and, if `moving`, still entering.
const nameOnScreen = (page, moving, timeout = 8000, height = .5) => page.waitForFunction(([want, part]) => {
  for (const node of document.querySelectorAll('.product-card .product-name')) {
    const box = node.getBoundingClientRect(), y = box.top + box.height * part, card = node.closest('.product-card');
    if (box.top < 0 || y > innerHeight || !node.contains(document.elementFromPoint(box.left + 12, y))) continue;
    const shift = parseFloat(getComputedStyle(card).translate.split(' ')[1]) || 0;
    if (!want || (card.dataset.reveal && shift > 3 && shift < 24)) return { x: box.left + 12, y, href: node.getAttribute('href'), shift };
  }
  return null;
}, [moving, height], { polling: 'raf', timeout }).then(handle => handle.jsonValue());
// Stops the entrance of a card at an exact moment, so the same press meets the same movement on every run.
const holdEntrance = (page, selector, timeout = 8000) => page.waitForFunction(wanted => {
  for (const node of document.querySelectorAll(wanted)) {
    const entrance = node.closest('[data-reveal=in], [data-reveal=enter]')?.getAnimations().find(item => item.animationName); if (!entrance) continue;
    entrance.pause(); entrance.currentTime = entrance.effect.getTiming().delay + 90;
    const box = node.getBoundingClientRect(), x = box.left + Math.min(12, box.width / 2), y = box.bottom - 3;
    if (box.top > 0 && node.contains(document.elementFromPoint(x, y))) { window.entrance = entrance; return { x, y, name: node.getAttribute('href') ?? node.ariaLabel }; }
    entrance.play();
  }
  return null;
}, selector, { polling: 'raf', timeout }).then(handle => handle.jsonValue());
async function scrollTo(find) { for (let i = 0; i < 40; i++) { const point = await find().catch(error => { if (error.name !== 'TimeoutError') throw error; }); if (point) return point; } assert.fail('nothing to press came into view'); }
const reach = (page, find) => scrollTo(async () => { await turn(page, 150); return find(page); });

const groups = {
  async requests() {
    const { page, state, visit, through, done } = await open({ recent: ['3', '777', '4'] });
    await visit();
    const first = ['/store-categories', '/products?sort=newest&limit=8&total=0', '/store-directory?sort=newest&page=1&pageSize=5'];
    assert.deepEqual(views(state).sort(), [...first].sort(), 'three requests for the page');
    await through();
    assert.deepEqual(views(state).sort(), [...first, '/product-previews?ids=3,777,4'].sort(), 'scrolling adds only the preview route, which records no visit');
    assert.ok(state.calls.length - 4 <= 5, 'one cover check for each shown store'); assert.equal(new Set(state.calls).size, state.calls.length);
    assert.equal(await page.locator('.recent-card').count(), 2); assert.equal(await page.evaluate(() => localStorage.getItem('matjari-recently-viewed')), '["3","4"]');
    assert.ok(await page.evaluate(() => window.shift) < .02, `layout shift ${await page.evaluate(() => window.shift)}`);
    await page.getByRole('button', { name: 'Clear', exact: true }).click(); await page.locator('.recent').waitFor({ state: 'hidden' });
    await done();
    const guest = await open(); await guest.visit(); await guest.through(); assert.equal(views(guest.state).length, 3); assert.equal(await guest.page.locator('.recent').count(), 0); await guest.done();
  },
  // Twelve stores on one page. Only a cover that may exist is asked for, so the console stays free of expected 404s.
  async covers() {
    const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const covers = state => state.calls.filter(call => call.endsWith('/cover')).sort();
    for (const [hasCover, asked, shown] of [[() => false, 0, 0], [i => i === 0, 1, 1], [() => undefined, 12, 0]]) {
      const { page, state, visit, through, done } = await open(), missing = [];
      page.on('console', message => { if (/404/.test(message.text())) missing.push(message.text()); });
      state.stores = stores.map((store, i) => ({ ...store, hasCover: hasCover(i) })); if (shown) state.cover = pixel;
      await visit('/stores'); await through();
      assert.equal(await page.locator('.store-card').count(), 12); assert.equal(covers(state).length, asked); if (asked === 1) assert.deepEqual(covers(state), ['/stores/store-1/cover']);
      assert.equal(missing.length, shown ? 0 : asked, 'one console error for each cover that is not there');
      await until(async () => await page.locator('.store-card .store-cover img[src^="blob:"]').count() === shown, 'the uploaded cover is shown');
      assert.equal(await page.locator('.store-card .store-cover img[src^="/store-covers/"]').count(), 12 - shown);
      await done();
    }
  },
  async links() {
    const { page, visit, done } = await open();
    await visit();
    const hrefs = selector => page.locator(selector).evaluateAll(nodes => nodes.map(node => node.getAttribute('href')));
    assert.deepEqual(await hrefs('.hero-links a'), ['/products', '/stores']);
    assert.deepEqual((await hrefs('.department')).slice(0, 2), ['/products?storeCategoryId=7', '/products?storeCategoryId=5']); assert.equal((await hrefs('.department')).length, 9);
    assert.ok((await hrefs('.collage a')).every(href => /^\/products\?search=/.test(href)));
    assert.equal((await page.locator('h1').textContent()).replace(/\s+/g, ' '), 'Many Stores. One Marketplace.');
    const covered = await page.locator('.collage a').evaluateAll(nodes => nodes.filter(node => { const box = node.querySelector('span').getBoundingClientRect(); return box.bottom < innerHeight && !node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)); }).map(node => node.textContent));
    assert.deepEqual(covered, [], 'no sign is hidden under another photo');
    await page.locator('.collage a').nth(1).click(); await page.waitForURL('**/products?search=desk+lamp'); await page.getByRole('heading', { level: 1, name: 'Results for “desk lamp”' }).waitFor();
    await done();
  },
  async reveals() {
    const { page, visit, through, waiting, done } = await open();
    await visit();
    assert.ok(await waiting() > 10, 'content below the fold waits');
    assert.equal(await page.locator('.hero [data-reveal]').count(), 0);
    const hidden = await page.locator('[data-reveal=wait]').evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().top < innerHeight * .9).length); assert.equal(hidden, 0, 'nothing on the first screen waits');
    await page.evaluate(() => { window.played = []; document.addEventListener('animationstart', event => { if (event.target.dataset?.reveal) window.played.push(event.target); }); });
    await through();
    assert.equal(await waiting(), 0); assert.equal(await page.locator('[data-reveal]').count(), 0, 'nothing is left behind');
    const played = await page.evaluate(() => [window.played.length, new Set(window.played).size]); assert.equal(played[0], played[1], 'each element enters once');
    for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -700); await page.waitForTimeout(40); }
    assert.equal(await page.evaluate(() => window.played.length), played[0], 'scrolling up repeats nothing');
    await done();
  },
  async keyboard() {
    const { page, visit, waiting, done } = await open();
    await visit(); assert.ok(await waiting() > 0);
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press('Tab');
      const state = await page.evaluate(() => { const node = document.activeElement; let opacity = 1; for (let at = node; at; at = at.parentElement) if (at.dataset?.reveal === 'wait') opacity = 0; return [opacity, node.textContent.slice(0, 40)]; });
      assert.equal(state[0], 1, `focus on hidden content: ${state[1]}`);
    }
    // Enter follows a card that the keyboard has just revealed.
    const link = page.locator('.product-card .product-name').last(); await link.focus(); assert.equal(await link.evaluate(node => node.closest('[data-reveal]')), null, 'the focused card is in place at once');
    const href = await link.getAttribute('href'); await page.keyboard.press('Enter'); await page.waitForURL(origin + href);
    await done();
  },
  async fallbacks() {
    const calm = await open({ options: { reducedMotion: 'reduce' } }); await calm.visit(); assert.equal(await calm.waiting(), 0);
    assert.equal(await calm.page.locator('.collage li').first().evaluate(node => getComputedStyle(node).animationName), 'none');
    await calm.page.mouse.move(900, 400); await calm.page.waitForTimeout(100); assert.equal(await calm.page.locator('.hero').evaluate(node => node.style.getPropertyValue('--lean-x')), ''); await calm.done();
    const old = await open({ before: () => { delete window.IntersectionObserver; } }); await old.visit(); assert.equal(await old.waiting(), 0, 'visible without IntersectionObserver');
    assert.ok(await old.page.locator('.product-card').count() >= 7); await old.done();
  },
  async back() {
    const { page, visit, done } = await open({ delay: 120 });
    await visit('/products');
    await page.evaluate(() => window.scrollTo(0, 1100)); await page.waitForTimeout(200);
    // Clicked from the page itself: Playwright would scroll the card into its preferred place first.
    await page.locator('.product-name').nth(12).evaluate(node => node.click()); await page.locator('.detail-copy h1').waitFor(); assert.ok(await page.evaluate(() => scrollY) < 5, 'a new page starts at the top');
    await page.goBack(); await page.locator('.product-card .product-name').first().waitFor();
    await until(async () => Math.abs(await page.evaluate(() => scrollY) - 1100) < 40, 'Back returns to the same place');
    assert.equal(await page.locator('[data-reveal]').count(), 0, 'and shows it as it was');
    await page.reload(); await until(async () => Math.abs(await page.evaluate(() => scrollY) - 1100) < 40, 'so does a reload');
    await page.goto(`${origin}/products`); await page.locator('.product-card .product-name').first().waitFor(); await page.waitForTimeout(300); assert.ok(await page.evaluate(() => scrollY) < 5, 'a typed address starts at the top');
    await page.getByRole('radio', { name: 'In stock', exact: true }).click(); await page.waitForTimeout(400); assert.ok(await page.evaluate(() => scrollY) < 200, 'filters move nothing');
    await done();
  },
  async cards() {
    const { page, state, visit, done } = await open({ customer: true });
    await visit('/products');
    const button = page.locator('.add-button').first(), width = async () => (await button.boundingBox()).width, before = await width();
    await button.click(); await page.locator('.add-button.added').waitFor(); assert.equal(await width(), before, 'the button keeps its size');
    await page.getByRole('link', { name: 'Shopping cart, 1 item' }).waitFor(); await page.getByRole('status').filter({ hasText: '1 item added to your cart' }).waitFor();
    await until(async () => await page.locator('.add-button.added').count() === 0, 'the confirmation passes');
    state.fail = true; await button.click(); await page.getByRole('status').filter({ hasText: 'Insufficient available stock' }).waitFor(); assert.equal(await page.locator('.add-button.added').count(), 0, 'a failure is not confirmed');
    const top = page.getByRole('button', { name: 'Back to top' }); assert.equal(await top.count(), 0, 'hidden near the top');
    await page.evaluate(() => window.scrollTo(0, 1600)); await top.waitFor(); await top.click(); await until(async () => await page.evaluate(() => scrollY) === 0, 'scrolls up');
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1'); await top.waitFor({ state: 'hidden' });
    await done();
  },
  // The movement is stopped at one moment, resumed and pressed at once: the press itself must not move the card.
  async press() {
    for (const [path, selector, touch] of [['/', '.product-name'], ['/', '.product-image'], ['/products', '.product-name'], ['/', '.product-name', {}], ['/', '.store-card h3 a']]) {
      const { page, visit, done } = await open({ options: touch ? { hasTouch: true, isMobile: true } : {}, width: touch ? 390 : 1366, before: recorder }), label = `${path} ${selector}${touch ? ' touch' : ''}`;
      if (path === '/') await visit(path); else await page.goto(origin + path);
      const point = path === '/' ? await reach(page, () => holdEntrance(page, selector, 250)) : await holdEntrance(page, selector);
      await page.evaluate(() => window.entrance.play());
      await press(page, point, touch);
      await page.waitForURL(origin + point.name, { timeout: 1500 }).catch(() => {});
      const events = await tail(page), down = events.find(item => item.type === 'pointerdown'), up = events.find(item => item.type === 'pointerup');
      assert.equal(down.link, point.name, `${label}: the press meets the link`);
      assert.ok(up.link && Math.abs(up.top - down.top) < .5, `${label}: the link moved during the press ${JSON.stringify(events)}`);
      assert.equal(new URL(page.url()).pathname, point.name, `${label}: the click is not lost ${JSON.stringify(events)}`);
      await done();
    }
    // A press that stays on the page, or turns into something else, lets the entrance finish.
    const { page, state, visit, done } = await open({ customer: true, before: recorder }); await visit();
    let point = await reach(page, () => holdEntrance(page, '.add-button:enabled', 250)); await page.evaluate(() => window.entrance.play());
    await press(page, point); await page.locator('.add-button.added').waitFor(); assert.equal(state.cart.length, 1);
    await until(async () => await page.locator('[data-reveal=in]').count() === 0, 'the entrance ends after the press');
    point = await reach(page, () => holdEntrance(page, '.store-card h3 a', 250)); await page.evaluate(() => window.entrance.play());
    await page.mouse.move(point.x, point.y); await page.mouse.down(); await page.mouse.move(4, 300, { steps: 4 }); await page.mouse.up();
    await until(async () => await page.locator('[data-reveal=in]').count() === 0, 'so it does after a drag'); assert.equal(new URL(page.url()).pathname, '/');
    await done();
  },
  // Cards lift under a mouse. The strip they leave must still belong to them.
  async edges() {
    for (const theme of ['light', 'dark']) {
      const { page, visit, done } = await open({ theme, before: recorder });
      for (const [path, selector, link] of [['/products', '.product-image', '.product-image'], ['/stores', '.store-card', '.store-card h3 a']]) for (const settled of [false, true]) {
        await visit(path); await until(async () => await page.locator('[data-reveal]').evaluateAll(all => all.filter(node => node.dataset.reveal !== 'wait').length) === 0, 'entrances end');
        const box = await page.locator(selector).first().boundingBox(), href = await page.locator(link).first().getAttribute('href');
        const point = { x: box.x + box.width / 2, y: box.y + box.height - 1.5 }, still = async () => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('a')?.getAttribute('href') ?? null, point);
        await page.mouse.move(2, 300);
        if (settled) { await page.mouse.move(point.x, point.y); await page.waitForFunction(name => document.querySelector(name).closest('.product-card, .store-card').getAnimations({ subtree: true }).every(item => item.playState === 'finished'), selector); assert.equal(await still(), href, `${path}: the lifted card keeps its edge`); }
        await press(page, point); await page.waitForURL(origin + href, { timeout: 1500 }).catch(() => {});
        assert.equal(new URL(page.url()).pathname, href, `${path} ${theme} ${settled ? 'lifted' : 'lifting'}: ${JSON.stringify(await tail(page))}`);
      }
      await done();
    }
  },
  // Several missing photos, the last one replaced later: the moment that made the faults group of live.browser.mjs fail.
  async images() {
    const uploaded = products.slice(0, 8).map((product, i) => ({ ...product, primaryImage: i % 2 ? null : { url: `/api/products/${product.id}/media/1` } }));
    const late = () => window.addEventListener('error', event => {
      if (!event.target.src?.endsWith('/products/7/media/1') || window.delivered) return;
      event.stopImmediatePropagation(); window.deliver = () => { window.delivered = true; event.target.dispatchEvent(new Event('error')); };
    }, true);
    const { page, done } = await open({ before: late });
    await page.route('**/api/products?*', route => route.fulfill({ json: { products: uploaded, total: 8, nextCursor: null } })); await page.route('**/media/*', route => route.fulfill({ status: 404, body: '' }));
    await page.goto(`${origin}/products`);
    await page.waitForFunction(() => document.querySelector('.product-card .image-fallback') && window.deliver);
    assert.equal(await page.locator('.product-card img').evaluateAll(all => all.filter(img => img.complete && !img.naturalWidth).length), 1, 'one photo is replaced while another is still broken');
    await assert.rejects(missingImagesReplaced(page, uploaded, { timeout: 400 }), { name: 'TimeoutError' }, 'a photo that stays broken is a failure');
    const replaced = missingImagesReplaced(page, uploaded); await page.evaluate(() => window.deliver()); assert.equal(await replaced, 4);
    await done();
  },
  // The same situations as a visitor meets them, without stopping anything. CLICK_ROUNDS repeats them.
  async clicks() {
    const phone = { hasTouch: true, isMobile: true }, modes = { light: {}, dark: { theme: 'dark' }, 'phone light': { width: 390, height: 844, options: phone }, 'phone dark': { width: 390, height: 844, theme: 'dark', options: phone }, calm: { options: { reducedMotion: 'reduce' } } };
    const jobs = Array.from({ length: Number(process.env.CLICK_ROUNDS) || 2 }, (_, round) => Object.keys(modes).flatMap(mode => ['reveal', 'loading', 'hover', 'rapid'].map(scene => [mode, scene, [.7, .5, .3][round % 3]]))).flat();
    const results = {}, lost = [];
    await Promise.all([1, 2, 3].map(async () => { for (let job = jobs.shift(); job; job = jobs.shift()) {
      const [mode, scene, height] = job, { page, visit, done } = await open({ ...modes[mode], before: recorder, delay: scene === 'loading' ? 60 : 0 }), moving = mode !== 'calm';
      let point;
      if (scene === 'loading') { await page.goto(`${origin}/products`, { waitUntil: 'commit' }); point = await nameOnScreen(page, false, 8000, height); }
      else await visit(scene === 'hover' ? '/products' : '/');
      if (scene === 'reveal') point = await reach(page, () => nameOnScreen(page, moving, 250, height));
      if (scene === 'hover') { await nameOnScreen(page); const box = await page.locator('.product-image').nth(1).boundingBox(); point = { x: box.x + box.width / 2, y: box.y + box.height - 2, href: await page.locator('.product-image').nth(1).getAttribute('href') }; }
      if (scene === 'rapid') { await turn(page, 450, 450, 450, 450); point = await nameOnScreen(page, false, 8000, height); }
      await press(page, point, mode.startsWith('phone') ? {} : null);
      await page.waitForURL(/\/products\/\d+$/, { timeout: 1500 }).catch(() => {});
      const events = await tail(page), down = events.find(item => item.type === 'pointerdown'), key = `${mode} / ${scene}`, went = new URL(page.url()).pathname;
      const tally = results[key] ||= { pressed: 0, opened: 0 }; tally.pressed++;
      if (/^\/products\/\d+$/.test(went) && went === down?.link) tally.opened++; else lost.push({ key, point, went, events });
      await done();
    } }));
    const total = Object.values(results).reduce((sum, item) => [sum[0] + item.opened, sum[1] + item.pressed], [0, 0]);
    console.log(`clicks: ${total[0]} of ${total[1]} presses opened the product under the pointer`); if (process.env.CLICK_ROUNDS) console.table(results);
    assert.deepEqual(lost.map(item => JSON.stringify(item)), [], 'no click is lost');
  },
  async layouts() {
    const jobs = [320, 390, 768, 1366, 1920].flatMap(width => ['light', 'dark'].map(theme => [width, theme]));
    await Promise.all([1, 2, 3].map(async () => { for (let job = jobs.shift(); job; job = jobs.shift()) {
      const [width, theme] = job, { page, visit, done } = await open({ width, theme, height: 900, recent: ['1', '2'], options: width < 768 ? { hasTouch: true, isMobile: true } : {} });
      for (const path of ['/', '/products', '/stores']) {
        await visit(path); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width, `${path} ${theme} is wider than ${width}px`);
        const clipped = await page.locator('main button:visible, main .button:visible, main h1, main h2').evaluateAll(nodes => nodes.filter(node => { const box = node.getBoundingClientRect(); return box.left < -1 || box.right > innerWidth + 1; }).map(node => node.textContent));
        assert.deepEqual(clipped, [], `${path} ${width}`);
        const unnamed = await page.locator('main button, main a').evaluateAll(nodes => nodes.filter(node => !node.closest('[aria-hidden=true]') && !(node.ariaLabel || node.textContent.trim())).length); assert.equal(unnamed, 0);
      }
      await done();
    } }));
  },
};

let failed = 0;
const queue = Object.keys(groups).filter(name => !process.env.GROUPS_ONLY || process.env.GROUPS_ONLY.split(',').includes(name));
try {
  await Promise.all([1, 2, 3].map(async () => { for (let name = queue.shift(); name; name = queue.shift()) try { await groups[name](); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}: ${error.stack}`); } }));
} finally { await browser.close(); await server.close(); await rm(outDir, { recursive: true, force: true }); }
process.exitCode = failed ? 1 : 0;
