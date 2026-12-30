// Product page, sign-in and registration in Chrome. The website is built into a temporary folder and every API answer
// comes from this file, so no server, database or .env file is involved. Needs Playwright (PLAYWRIGHT_MODULE) and Chrome.
// SCREENSHOT_DIR=/path also saves pictures of the full-screen viewer and the form states.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url)), outDir = await mkdtemp(join(tmpdir(), 'matjari-shopfront-'));
for (const name of Object.keys(process.env)) if (name.startsWith('VITE_')) delete process.env[name];
process.env.VITE_API_URL = '/';
await build({ root, envDir: false, logLevel: 'error', build: { outDir, emptyOutDir: true } });
const server = await preview({ root, envDir: false, logLevel: 'error', build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const playwright = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { chromium } = playwright.chromium ? playwright : playwright.default;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const shots = process.env.SCREENSHOT_DIR;

// Local gallery files stand in for uploads: 800×600.
const files = await Promise.all([1, 2, 3].map(n => readFile(join(root, `public/product-images/ceramic-bowl-${n}-800.webp`))));
const uploads = (id, count) => Array.from({ length: count }, (_, i) => ({ id: String(i + 1), url: `/api/products/${id}/media/${i + 1}?v=1`, position: i }));
const make = (id, name, extra = {}) => {
  const images = uploads(id, extra.photos ?? 0);
  return { id: String(id), name, price: '153.00', currency: 'EUR', store: { slug: 'ember', name: 'Ember Audio' }, category: null, availability: 'IN_STOCK', description: 'Synthetic electronics catalogue listing', images, primaryImage: images[0] ?? null, ...extra };
};
const harbour = { slug: 'harbour', name: 'Harbour Audio' };
const products = [
  make(1, 'Headphones / Model 01'), make(2, 'Glazed bowl', { photos: 3, description: 'Thrown by hand.\nWritten by the merchant.' }), make(3, 'Wall hanging', { description: null }),
  make(4, 'USB cable / Model 04', { availability: 'OUT_OF_STOCK' }), make(5, 'Tea bowl', { photos: 1, availability: 'UNKNOWN' }),
  make(6, 'Headphones / Model 06', { store: harbour }), make(7, 'Wireless mouse / Model 07', { store: harbour }), make(8, 'Headphones / Model 08', { store: harbour, availability: 'OUT_OF_STOCK' }),
  make(9, 'Adjustable extra-long reclaimed-timber dining table with matching benches and a removable leaf', { price: '99999999999.99', description: 'word '.repeat(400) }),
];
const accounts = { customer: ['customer', []], merchant: ['customer', [{ id: '1', status: 'active', role: 'owner' }]], admin: ['platform_admin', []] };

async function open({ role, width = 1366, height = 900, theme = 'light', touch = false, options = {}, before } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, ...options });
  await context.addInitScript(([token, value]) => { if (location.protocol === 'about:') return; if (token) sessionStorage.setItem('matjari-token', token); localStorage.setItem('matjari-theme', value); }, [role ? `t-${role}` : '', theme]);
  if (before) await context.addInitScript(before);
  const page = await context.newPage(), state = { calls: [], sent: [], cart: [], answers: {} };
  page.setDefaultTimeout(8000);
  page.failures = []; page.on('pageerror', error => page.failures.push(error.message));
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.slice(4), key = `${request.method()} ${path}`;
    const reply = (json, status = 200) => route.fulfill({ status, json });
    const media = path.match(/^\/products\/\d+\/media\/(\d+)$/);
    if (media) return state.answers.media ? route.fulfill({ status: 404, body: '' }) : route.fulfill({ contentType: 'image/webp', body: files[(media[1] - 1) % 3] });
    state.calls.push(key + url.search);
    if (request.method() === 'POST') state.sent.push([path, request.postDataJSON()]);
    if (state.answers[key]) return state.answers[key](route, reply);
    if (path.startsWith('/auth/login')) return reply({ token: `t-${request.postDataJSON().email.split('@')[0]}` });
    if (path === '/auth/register') return reply({ message: 'Account created.' }, 201);
    if (path === '/auth/me') { const [platformRole, memberships] = accounts[request.headers().authorization?.slice(9)] ?? []; return platformRole ? reply({ user: { id: '1', fullName: 'Lina Qasem', email: 'x@example.test', platformRole }, memberships }) : reply({ error: 'No' }, 401); }
    if (path === '/store-categories') return reply({ categories: [{ id: '4', name: 'Electronics', slug: 'electronics' }], available: true });
    if (path === '/cart') return reply({ cart: { items: state.cart } });
    if (key === 'POST /cart/items') { state.cart = [{ ...request.postDataJSON(), name: 'x' }]; return reply({}, 201); }
    if (path === '/product-previews') return reply({ products: url.searchParams.has('ids') ? url.searchParams.get('ids').split(',').map(id => products.find(p => p.id === id)).filter(Boolean) : products.filter(p => p.availability === 'IN_STOCK') });
    if (path === '/stores/ember/preview') return reply({ store: { id: '9', slug: 'ember', name: 'Ember Audio', description: 'Sound for small rooms.', currency: 'EUR', categoryId: '4', category: 'Electronics', categorySlug: 'electronics' } });
    if (path === '/stores/ember/product-previews') return reply({ products: products.filter(p => p.store.slug === 'ember').slice(0, 5) });
    if (path === '/products') return reply({ products, nextCursor: null });
    const product = path.match(/^\/products\/(\d+)$/) && products.find(p => p.id === path.split('/')[2]);
    return product ? reply({ product }) : reply({ error: 'Not found' }, 404);
  });
  const visit = async path => { await page.goto(origin + path); await page.locator('h1').first().waitFor(); };
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  return { page, state, visit, button, done: async () => { assert.deepEqual(page.failures, []); await context.close(); } };
}
const scaleOf = locator => locator.evaluate(node => { const value = getComputedStyle(node).transform; return value === 'none' ? 1 : new DOMMatrix(value).a; });
const until = async (check, text) => { for (let i = 0; i < 80; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); } assert.fail(text); };
const noOverflow = async (page, width, label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width, `${label} is wider than ${width}px`);

const groups = {
  async photos() {
    const { page, visit, button, done } = await open();
    await visit('/products/2');
    const main = page.locator('.detail-image img'), source = () => main.getAttribute('src');
    assert.match(await source(), /media\/1\?/); assert.equal(await page.locator('.product-thumbnails button').count(), 3);
    assert.equal(await page.locator('.product-gallery').getByText(/Illustrative/).count(), 0, 'no stock photo beside uploads');
    await button('Next photo').click(); assert.match(await source(), /media\/2\?/);
    await button('Show image 3').click(); assert.match(await source(), /media\/3\?/);
    await button('Next photo').click(); assert.match(await source(), /media\/1\?/);
    const box = await page.locator('.detail-image').boundingBox();
    await until(() => main.evaluate(node => node.complete && node.naturalWidth > 0), 'photo loads');
    await page.mouse.move(box.x + box.width * .3, box.y + box.height * .6); await page.mouse.move(box.x + box.width * .32, box.y + box.height * .62);
    await until(async () => await scaleOf(main) > 1.8, 'magnifies under the cursor');
    await until(async () => (await main.evaluate(node => parseFloat(node.style.transformOrigin))) < 35, 'follows the cursor');
    if (shots) await page.screenshot({ path: `${shots}/product-hover-zoom.png` });
    await page.mouse.move(5, 5); await until(async () => await scaleOf(main) === 1, 'returns to normal');
    await page.route('**/media/1?*', route => route.fulfill({ status: 404, body: '' })); await visit('/products/2');
    await until(async () => await page.locator('.product-thumbnails button').count() === 2, 'a broken photo leaves the gallery');
    await visit('/products/3'); await page.getByText('No photo yet').first().waitFor(); assert.equal(await button('View photo full screen').count(), 0);
    await visit('/products/1'); assert.equal(await page.locator('.product-thumbnails').count(), 0); await page.getByText('Illustrative photo, not supplied by the store. The product may look different.').waitFor();
    await done();
  },
  async viewer() {
    const { page, visit, button, done } = await open();
    await visit('/products/2');
    const opener = button('View photo full screen'), dialog = page.getByRole('dialog'), image = dialog.locator('.viewer-stage img');
    await opener.focus(); await page.keyboard.press('Enter'); await dialog.waitFor();
    await until(async () => (await image.boundingBox())?.width > 500, 'photo is laid out');
    const level = dialog.getByLabel('Zoom level');
    assert.equal(await button('Zoom out', dialog).isDisabled(), true);
    await button('Zoom in', dialog).click(); assert.equal(await level.textContent(), '140%');
    await until(async () => Math.abs(await scaleOf(image) - 1.4) < .01, 'zooms in');
    const stage = await dialog.locator('.viewer-stage').boundingBox(), x = stage.x + stage.width / 2, y = stage.y + stage.height / 2;
    const left = (await image.boundingBox()).x;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x - 60, y, { steps: 4 }); await page.mouse.up();
    const moved = (await image.boundingBox()).x; assert.ok(moved <= left, 'drags');
    for (let i = 0; i < 20; i++) await page.mouse.wheel(0, -200);
    await until(async () => await button('Zoom in', dialog).isDisabled(), 'stops at the sharpness limit');
    if (shots) await page.screenshot({ path: `${shots}/viewer-desktop-zoomed.png` });
    const edge = async () => image.boundingBox();
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 3000, y, { steps: 5 }); await page.mouse.up();
    await until(async () => (await edge()).x <= stage.x + 1, 'the edge cannot be dragged into the stage');
    await button('Reset zoom', dialog).click(); assert.equal(await level.textContent(), '100%');
    if (shots) { await page.waitForTimeout(300); await page.screenshot({ path: `${shots}/viewer-desktop.png` }); }
    await page.keyboard.press('ArrowRight'); await dialog.getByText('Photo 2 of 3').waitFor();
    await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft'); await dialog.getByText('Photo 3 of 3').waitFor();
    await page.keyboard.press('+'); assert.equal(await level.textContent(), '140%'); await page.keyboard.press('ArrowRight'); await dialog.getByText('Photo 3 of 3').waitFor();
    await page.keyboard.press('0'); assert.equal(await level.textContent(), '100%');
    for (let i = 0; i < 14; i++) { await page.keyboard.press('Tab'); assert.ok(await page.evaluate(() => document.activeElement === document.body || Boolean(document.activeElement.closest('dialog'))), 'focus stays in the viewer'); }
    await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
    assert.equal(await opener.evaluate(node => node === document.activeElement), true, 'focus returns'); assert.equal(await page.evaluate(() => document.documentElement.style.overflow), '');
    assert.equal(await button('Show image 3').getAttribute('aria-pressed'), 'true', 'the page shows the photo last seen');
    await opener.click(); await dialog.waitFor(); await button('Close photo').click(); await dialog.waitFor({ state: 'hidden' });
    await done();
  },
  async touch() {
    const { page, visit, button, done } = await open({ width: 390, height: 844, touch: true });
    await visit('/products/2');
    await page.locator('.detail-image').tap({ position: { x: 100, y: 120 } });
    const dialog = page.getByRole('dialog'); await dialog.waitFor();
    const image = dialog.locator('.viewer-stage img'), level = dialog.getByLabel('Zoom level');
    await until(async () => (await image.boundingBox())?.width > 300, 'photo is laid out');
    const client = await page.context().newCDPSession(page);
    const touch = (type, ...points) => client.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    await touch('touchStart', [300, 400]); for (const x of [250, 180, 100]) await touch('touchMove', [x, 402]); await touch('touchEnd');
    await dialog.getByText('Photo 2 of 3').waitFor();
    await touch('touchStart', [170, 400], [220, 400]); for (const d of [30, 60, 90]) await touch('touchMove', [170 - d, 400], [220 + d, 400]); await touch('touchEnd');
    await until(async () => parseInt(await level.textContent()) > 200, 'pinch zooms');
    if (shots) await page.screenshot({ path: `${shots}/viewer-mobile-zoomed.png` });
    const before = (await image.boundingBox()).x;
    await touch('touchStart', [200, 400]); for (const x of [180, 150, 120]) await touch('touchMove', [x, 400]); await touch('touchEnd');
    assert.ok((await image.boundingBox()).x < before, 'one finger pans'); await dialog.getByText('Photo 2 of 3').waitFor();
    await page.touchscreen.tap(195, 400); await page.touchscreen.tap(195, 400);
    await until(async () => await level.textContent() === '100%', 'double tap resets');
    if (shots) { await page.waitForTimeout(300); await page.screenshot({ path: `${shots}/viewer-mobile.png` }); }
    await button('Close photo').tap(); await dialog.waitFor({ state: 'hidden' });
    await done();
  },
  async purchase() {
    const { page, state, visit, button, done } = await open({ role: 'customer' });
    await visit('/products/1');
    await page.getByText('Headphones for music, films and podcasts.').waitFor(); assert.equal(await page.getByText(/Synthetic/).count(), 0);
    assert.equal(await page.locator('.detail-facts > div').filter({ hasText: 'Product reference' }).locator('dd').textContent(), '1');
    await button('Increase quantity').click();
    let release; state.answers['POST /cart/items'] = async (_route, reply) => { await new Promise(resolve => { release = resolve; }); state.cart = [{ productId: '1', quantity: 2 }]; await reply({}, 201); };
    await button('Add to cart').click(); await button('Adding…').waitFor(); assert.equal(await button('Adding…').isDisabled(), true);
    await until(() => release, 'request sent'); release(); await button('Added to cart').waitFor(); await page.getByText('2 in your cart.').waitFor();
    assert.deepEqual(state.sent, [['/cart/items', { productId: '1', quantity: 2 }]]);
    await button('Add to cart').waitFor();
    state.answers['POST /cart/items'] = (_route, reply) => reply({ error: 'Insufficient available stock' }, 409);
    await button('Add to cart').click(); await page.locator('.purchase-note.problem').getByText('Insufficient available stock').waitFor(); await button('Add to cart').waitFor();
    for (const [id, label, note] of [[4, 'Out of stock', 'This product is out of stock right now.'], [5, 'Unavailable', 'The store has not listed any stock for this product.']]) {
      await visit(`/products/${id}`); assert.equal(await button(label).isDisabled(), true); await page.getByText(note).waitFor(); assert.equal(await page.getByRole('group', { name: 'Quantity' }).count(), 0);
    }
    await visit('/products/2'); assert.equal(await page.locator('.description').textContent(), products[1].description, 'merchant text is untouched');
    await visit('/products/999'); await page.getByRole('heading', { name: 'Product not found' }).waitFor();
    await done();
  },
  async phoneBar() {
    const { page, state, visit, done } = await open({ role: 'customer', width: 390, height: 844, touch: true });
    await visit('/products/1'); const bar = page.getByRole('region', { name: 'Quick purchase' });
    await page.locator('.purchase-row').scrollIntoViewIfNeeded(); await bar.waitFor({ state: 'hidden' });
    for (let i = 0; i < 8; i++) { await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await page.waitForTimeout(80); }
    await bar.waitFor();
    const [box, foot] = [await bar.boundingBox(), await page.locator('.footer-credits').boundingBox()];
    assert.ok(foot.y + foot.height <= box.y, 'the bar does not cover the footer');
    if (shots) await page.screenshot({ path: `${shots}/product-mobile-bar.png` });
    await bar.getByRole('button', { name: 'Add to cart' }).tap(); await until(() => state.sent.length === 1, 'adds from the bar');
    await done();
  },
  async share() {
    const copied = await open({ options: { permissions: ['clipboard-read', 'clipboard-write'] }, before: () => { Object.defineProperty(navigator, 'share', { value: undefined }); } });
    await copied.visit('/products/1'); await copied.button('Share').click(); await copied.button('Link copied').waitFor();
    assert.equal(await copied.page.evaluate(() => navigator.clipboard.readText()), `${origin}/products/1`); await copied.done();
    const native = await open({ before: () => { Object.defineProperty(navigator, 'share', { value: async data => { window.shared = data; } }); } });
    await native.visit('/products/1'); await native.button('Share').click(); await until(() => native.page.evaluate(() => Boolean(window.shared)), 'uses the share sheet');
    assert.deepEqual(await native.page.evaluate(() => window.shared), { title: 'Headphones / Model 01', url: `${origin}/products/1` }); await native.done();
    const blocked = await open({ before: () => { Object.defineProperty(navigator, 'share', { value: undefined }); Object.defineProperty(navigator, 'clipboard', { value: undefined }); } });
    await blocked.visit('/products/1'); await blocked.button('Share').click(); assert.equal(await blocked.page.getByLabel('Copy this link').inputValue(), `${origin}/products/1`); await blocked.done();
  },
  async discovery() {
    const { page, state, visit, button, done } = await open();
    const section = name => page.locator('section.section').filter({ has: page.getByRole('heading', { name, exact: true }) });
    const names = name => section(name).locator('.product-name').allTextContents();
    const bottom = async () => { for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, 700); await page.waitForTimeout(60); } };
    await visit('/products/1'); await bottom();
    await section('Similar products from other stores').waitFor();
    assert.deepEqual(await names('Similar products from other stores'), ['Headphones / Model 06', 'Wireless mouse / Model 07'], 'on sale, elsewhere, most alike first');
    assert.ok(!(await names('More from Ember Audio')).includes('Headphones / Model 01')); assert.equal(await section('Recently viewed').count(), 0);
    assert.equal(new Set(state.calls).size, state.calls.length, `repeated: ${state.calls}`);
    assert.ok(state.calls.length <= 5, `${state.calls}`);
    assert.ok(state.calls.includes('GET /product-previews?storeCategoryId=4&like=1'), 'only the products most like this one are asked for');
    // Following a link keeps what is known in memory.
    await page.evaluate(() => window.scrollTo(0, 0)); state.calls.length = 0;
    await section('More from Ember Audio').locator('.product-name').first().click(); await page.getByRole('heading', { level: 1, name: 'Glazed bowl' }).waitFor(); await bottom(); await section('Recently viewed').waitFor();
    assert.deepEqual(await names('Recently viewed'), ['Headphones / Model 01']); assert.ok(!state.calls.includes('GET /products/1') && !state.calls.includes('GET /stores/ember/preview'), `${state.calls}`);
    assert.ok(state.calls.includes('GET /product-previews?ids=1'), 'previews use the route that records no visit');
    // A withdrawn product disappears, also from the list, and four are asked for at most.
    await page.evaluate(() => localStorage.setItem('matjari-recently-viewed', '["2","777","5","4","3","6","7"]')); state.calls.length = 0;
    await visit('/products/2'); await bottom(); await section('Recently viewed').waitFor();
    assert.deepEqual(await names('Recently viewed'), ['Tea bowl', 'USB cable / Model 04', 'Wall hanging']);
    assert.deepEqual(state.calls.filter(call => /^GET \/(products|stores)/.test(call) && !/preview/.test(call)), ['GET /products/2'], 'only the visited product is requested as a visit');
    assert.deepEqual(state.calls.filter(call => call.includes('ids=')), ['GET /product-previews?ids=777,5,4,3'], 'one request for all');
    assert.equal(await page.evaluate(() => localStorage.getItem('matjari-recently-viewed')), '["2","5","4","3","6","7"]');
    await button('Clear', section('Recently viewed')).click(); await section('Recently viewed').waitFor({ state: 'hidden' }); assert.equal(await page.evaluate(() => localStorage.getItem('matjari-recently-viewed')), null);
    await done();
    const alone = await open();
    for (const path of ['GET /stores/ember/preview', 'GET /stores/ember/product-previews', 'GET /product-previews']) alone.state.answers[path] = (_route, reply) => reply({ error: 'x' }, 503);
    await alone.page.addInitScript(() => localStorage.setItem('matjari-recently-viewed', '["3","4"]')); await alone.visit('/products/1'); await alone.page.mouse.wheel(0, 4000); await alone.page.waitForTimeout(400);
    assert.equal(await alone.page.locator('section.section').count(), 0, 'sections without data stay away'); assert.equal(await alone.page.evaluate(() => localStorage.getItem('matjari-recently-viewed')), '["1","3","4"]', 'an outage forgets nothing'); await alone.done();
  },
  async signIn() {
    for (const [role, home] of [['customer', '/account'], ['merchant', '/seller/dashboard'], ['admin', '/admin/dashboard']]) {
      const { page, visit, done } = await open();
      await visit('/login'); await page.getByLabel('Email address').fill(`${role}@example.test`); await page.getByLabel('Password', { exact: true }).fill('any old one'); await page.keyboard.press('Enter');
      await page.waitForURL(url => url.pathname === home); await page.goBack().catch(() => {}); await done();
    }
    const { page, state, visit, button, done } = await open();
    await visit('/login?next=/products/2'); await page.getByText('Sign in to continue.').waitFor();
    const email = page.getByLabel('Email address'), password = page.getByLabel('Password', { exact: true });
    await button('Sign in').click(); await page.getByRole('alert').waitFor(); assert.equal(state.sent.length, 0);
    assert.equal(await email.getAttribute('aria-invalid'), 'true'); assert.equal(await email.evaluate(node => node === document.activeElement), true);
    assert.match(await email.evaluate(node => document.getElementById(node.getAttribute('aria-describedby')).textContent), /Enter your email/);
    if (shots) await page.screenshot({ path: `${shots}/login-errors.png` });
    await email.fill('customer@example.test'); assert.equal(await email.getAttribute('aria-invalid'), null);
    assert.deepEqual([await email.getAttribute('autocomplete'), await password.getAttribute('autocomplete')], ['username', 'current-password']);
    await password.fill('secret words'); await button('Show password').click(); assert.equal(await password.getAttribute('type'), 'text'); await button('Hide password').click(); assert.equal(await password.getAttribute('type'), 'password');
    for (const [answer, text] of [[(_r, reply) => reply({ error: 'Invalid credentials' }, 401), /do not match/], [(_r, reply) => reply({ error: 'Too many login attempts. Please try again later.' }, 429), /Too many/], [route => route.abort(), /could not be reached/]]) {
      state.answers['POST /auth/login'] = answer; await button('Sign in').click(); await page.getByRole('alert').filter({ hasText: text }).waitFor(); assert.equal(await password.inputValue(), 'secret words');
    }
    let release; state.sent.length = 0;
    state.answers['POST /auth/login'] = async (_r, reply) => { await new Promise(resolve => { release = resolve; }); await reply({ token: 't-customer' }); };
    await button('Sign in').click(); await button('Signing in…').waitFor(); await password.press('Enter'); await password.press('Enter');
    await until(() => release, 'sent'); assert.equal(state.sent.length, 1, 'one request'); release();
    await page.waitForURL(`${origin}/products/2`); await done();
  },
  async register() {
    const { page, state, visit, button, done } = await open();
    await visit('/register?next=/sell');
    const field = name => page.locator(`input[name=${name}]`), described = name => field(name).evaluate(node => (node.getAttribute('aria-describedby') || '').split(' ').filter(Boolean).map(id => document.getElementById(id).textContent).join(' '));
    await field('fullName').fill('Lina Qasem'); await field('email').fill('lina@nowhere'); await field('password').click(); assert.match(await described('email'), /name@example\.com/);
    await field('email').fill('lina@example.test'); assert.equal(await described('email'), '');
    const level = () => page.locator('.strength').getAttribute('data-level');
    await field('password').fill('short'); assert.equal(await level(), '0'); await field('passwordConfirmation').click(); assert.match(await described('password'), /at least 12 characters/);
    await field('password').fill('passwordpassword'); assert.equal(await level(), '1'); assert.match(await described('password'), /done.*Easy to guess/);
    await field('password').fill('Quiet river, 7 boats'); assert.equal(await level(), '3');
    await field('passwordConfirmation').fill('Quiet river'); await button('Create account').click(); assert.match(await described('passwordConfirmation'), /do not match/); assert.equal(state.sent.length, 0);
    if (shots) await page.screenshot({ path: `${shots}/register-errors.png` });
    await field('passwordConfirmation').fill('Quiet river, 7 boats'); await page.getByText('Passwords match').waitFor();
    state.answers['POST /auth/register'] = (_r, reply) => reply({ error: 'An account with this email already exists.' }, 409);
    await button('Create account').click(); await page.getByRole('link', { name: 'Sign in instead' }).waitFor(); assert.equal(await field('email').getAttribute('aria-invalid'), 'true');
    assert.equal(await page.getByRole('link', { name: 'Sign in instead' }).getAttribute('href'), '/login?next=/sell');
    delete state.answers['POST /auth/register']; state.sent.length = 0; await button('Create account').click();
    await page.getByText('Your account is ready. Sign in to continue.').waitFor(); assert.equal(new URL(page.url()).search, '?next=/sell'); assert.equal(await field('email').inputValue(), 'lina@example.test'); assert.equal(await field('password').inputValue(), '');
    assert.deepEqual(state.sent, [['/auth/register', { fullName: 'Lina Qasem', email: 'lina@example.test', password: 'Quiet river, 7 boats', passwordConfirmation: 'Quiet river, 7 boats' }]]);
    await done();
  },
  async layouts() {
    const jobs = [320, 390, 768, 1366, 1920].flatMap(width => ['light', 'dark'].map(theme => [width, theme]));
    await Promise.all([1, 2, 3].map(async () => { for (let job = jobs.shift(); job; job = jobs.shift()) {
      const [width, theme] = job, { page, visit, done } = await open({ width, theme, height: width === 1366 ? 768 : 1000, touch: width < 768 });
      for (const path of ['/products/1', '/products/2', '/products/3', '/products/4', '/products/9', '/login', '/register']) {
        await visit(path); await page.waitForLoadState('networkidle'); await noOverflow(page, width, `${path} ${theme}`);
        const small = await page.locator('main button:visible, main .button:visible').evaluateAll(nodes => nodes.map(node => [node.textContent || node.ariaLabel, node.getBoundingClientRect()]).filter(([, box]) => box.width < 40 || box.height < 38 || box.left < -1 || box.right > innerWidth + 1).map(([name]) => name));
        assert.deepEqual(small, [], `small or clipped controls: ${path} ${width}`);
        const unnamed = await page.locator('main button, main input, main a').evaluateAll(nodes => nodes.filter(node => !node.closest('[aria-hidden=true]') && !(node.ariaLabel || node.textContent.trim() || node.labels?.length)).length);
        assert.equal(unnamed, 0, `controls without a name: ${path}`);
        if (path === '/login' || (path === '/register' && width === 1366)) assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), `${path} scrolls at ${width}px`);
      }
      await done();
    } }));
  },
  async calm() {
    const { page, visit, done } = await open({ options: { reducedMotion: 'reduce' } });
    await visit('/login'); assert.equal(await page.locator('.auth-window span').first().evaluate(node => getComputedStyle(node).animationName), 'none'); await done();
    const phone = await open({ width: 390, height: 844, touch: true }), files = [];
    phone.page.on('request', request => { if (request.url().includes('/product-images/')) files.push(request.url()); });
    await phone.visit('/login'); await phone.page.waitForLoadState('networkidle'); assert.equal(files.length, 4, 'a phone loads its own four photos only'); await phone.done();
  },
};

let failed = 0;
const queue = Object.keys(groups).filter(name => !process.env.GROUPS_ONLY || process.env.GROUPS_ONLY.split(',').includes(name));
try {
  await Promise.all([1, 2, 3].map(async () => { for (let name = queue.shift(); name; name = queue.shift()) try { await groups[name](); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}: ${error.stack}`); } }));
} finally { await browser.close(); await server.close(); await rm(outDir, { recursive: true, force: true }); }
process.exitCode = failed ? 1 : 0;
