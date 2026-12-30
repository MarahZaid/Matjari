// Browser check of the connected site (API mode). It creates and changes records.
// Run it only against a disposable database: both addresses must be loopback and
// LIVE_DISPOSABLE=yes must be set. tests/live.stack.sh starts such a stack and runs this file. The API needs MySQL, Redis and a monitoring account. LIVE_GROUPS=guest,admin limits the run.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { missingImagesReplaced } from './missing-images.mjs';

const { WEB_URL: web = 'http://127.0.0.1:5180', API_URL: api, LIVE_PASSWORD: password } = process.env;
const email = role => process.env[`LIVE_${role.toUpperCase()}_EMAIL`] || `${role}@example.test`;
const loopback = value => /^(127\.0\.0\.1|localhost|\[::1\])$/.test(new URL(value).hostname);
if (process.env.LIVE_DISPOSABLE !== 'yes' || !api || !password || !loopback(web) || !loopback(api)) {
  console.error('Refusing to run: set LIVE_DISPOSABLE=yes, LIVE_PASSWORD and a loopback WEB_URL and API_URL.');
  process.exit(2);
}
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const stamp = Date.now().toString(36);
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
const tokens = {};
let passed = 0;
const pass = text => { passed++; console.log(`PASS ${text}`); };

async function send(method, path, token, body) {
  const file = Buffer.isBuffer(body);
  const response = await fetch(`${api}/api${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': file ? 'image/png' : 'application/json' } : {}) }, ...(body ? { body: file ? body : JSON.stringify(body) } : {}) });
  return { status: response.status, body: response.status === 204 ? null : await response.json().catch(() => null) };
}
async function call(path, token) {
  const response = await fetch(`${api}/api${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  assert.ok(response.ok, `${path}: ${response.status}`);
  return response.json();
}
async function open({ role, width = 1280, theme = 'light' } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  await context.addInitScript(([token, value]) => {
    if (token && !sessionStorage.getItem('live-test')) { sessionStorage.setItem('matjari-token', token); sessionStorage.setItem('live-test', '1'); }
    localStorage.setItem('matjari-theme', value);
  }, [role ? tokens[role] : '', theme]);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.failures = []; page.calls = [];
  page.on('pageerror', error => page.failures.push(error.message));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/') && request.method() === 'GET' && !/\/(media|cover)\b/.test(url.pathname)) page.calls.push(url.pathname + url.search);
  });
  page.visit = async path => { page.calls.length = 0; await page.goto(web + path); await page.locator('h1').first().waitFor(); };
  page.button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  page.heading = name => page.getByRole('heading', { name, exact: true }).first().waitFor();
  return page;
}
const path = page => new URL(page.url()).pathname;
async function finish(page) { assert.deepEqual(page.failures, []); await page.context().close(); }

async function guest() {
  const page = await open();
  await page.visit('/products');
  const cards = page.locator('.product-card');
  await cards.first().waitFor();
  const first = await cards.first().textContent();
  assert.equal(await page.button('Previous').isDisabled(), true);
  await page.button('Next').click();
  await page.waitForFunction(text => document.querySelector('.product-card') && document.querySelector('.product-card').textContent !== text, first);
  await page.button('Previous').click();
  await page.waitForFunction(text => document.querySelector('.product-card')?.textContent === text, first);
  pass('guest: catalogue moves forward and back');

  await page.getByRole('radio', { name: 'Out of stock' }).click();
  await page.waitForURL(/availability=OUT_OF_STOCK/);
  await page.getByRole('button', { name: 'Remove filter: Out of stock' }).waitFor();
  await page.waitForFunction(() => { const list = [...document.querySelectorAll('.product-card')]; return list.length && list.every(card => /Out of stock/.test(card.textContent)); });
  await page.button('Clear filters').click();
  await page.waitForURL(url => !url.search);
  await page.getByLabel('Currency').selectOption('USD');
  await page.locator('.sort-label select').selectOption('price-asc');
  await page.waitForURL(/sort=price-asc/);
  await cards.first().waitFor();
  const prices = async () => (await page.locator('.product-bottom strong').allTextContents()).map(text => { assert.match(text, /USD/); return parseFloat(text); });
  await page.waitForFunction(() => { const n = [...document.querySelectorAll('.product-bottom strong')].map(e => parseFloat(e.textContent)); return n.length && n.every((v, i) => !i || v >= n[i - 1]); });
  assert.ok((await prices()).length);
  await page.reload();
  await cards.first().waitFor();
  assert.match(page.url(), /currency=USD/);
  pass('guest: filters, sorting and price order survive a reload');

  const word = (await cards.first().locator('.product-name').textContent()).split(' ')[0];
  await page.getByRole('search').first().getByRole('textbox').fill(word);
  await page.keyboard.press('Enter');
  await page.waitForURL(new RegExp(`search=${word}`));
  await page.heading(`Results for “${word}”`);
  await page.waitForFunction(value => { const list = [...document.querySelectorAll('.product-name')]; return list.length && list.every(e => e.textContent.toLowerCase().includes(value)); }, word.toLowerCase());
  await page.visit('/products?search=zzzznothing');
  await page.getByText('No products found').waitFor();
  pass('guest: header search and the empty result');

  await page.visit('/stores');
  await page.locator('.store-card').first().waitFor();
  const count = await page.locator('.store-card').count();
  await page.locator('.store-card h3 a').first().click();
  await page.waitForURL('**/stores/*');
  await cards.first().waitFor();
  assert.ok(count > 0);
  await cards.first().locator('.product-name').click();
  await page.waitForURL('**/products/*');
  await page.button('Add to cart').click();
  await page.waitForURL(/\/login\?next=/);
  pass('guest: store, product, then sign-in when adding to the cart');
  for (const target of ['/cart', '/checkout', '/account/orders', '/seller/orders', '/admin/users']) {
    await page.goto(web + target);
    await page.waitForURL(url => url.pathname === '/login' && url.searchParams.get('next') === target);
  }
  await page.visit('/stores/does-not-exist'); await page.getByText(/not found/i).first().waitFor();
  await page.visit('/products/99999999'); await page.getByText(/no longer available|not found/i).first().waitFor();
  await page.visit('/nope'); await page.heading('Page not found');
  await page.visit('/sell'); await page.heading('Open your business');
  assert.equal(await page.locator('aside').getByRole('link', { name: 'Create an account' }).getAttribute('href'), '/register?next=/sell');
  pass('guest: protected pages ask for sign-in; missing pages say so; /sell starts with an account');

  const { categories } = await call('/store-categories');
  const { products: any } = await call('/products?limit=100');
  const category = categories.find(entry => entry.slug === 'books') || categories[0];
  const inCategory = await call(`/products?storeCategoryId=${category.id}&limit=20`);
  await page.visit('/products');
  const all = await call('/products?limit=20');
  await page.locator('.results-count').getByText(`${all.total.toLocaleString('en-US')} products`).waitFor();
  assert.ok(all.total > 20 && inCategory.total < all.total && any.length > 20);
  await page.button('Next').click(); await page.button('Previous').isEnabled();
  await page.waitForFunction(() => !document.querySelector('nav[aria-label="Result pages"] button')?.disabled);
  await page.locator('.results-count').getByText(`${all.total.toLocaleString('en-US')} products`).waitFor();
  await page.locator('.filter-panel').getByLabel('Category').selectOption(String(category.id));
  await page.waitForURL(new RegExp(`storeCategoryId=${category.id}`));
  await page.locator('.results-count').getByText(`${inCategory.total} products`).waitFor();
  const names = await page.locator('.product-card .product-name').allTextContents();
  assert.deepEqual(names, inCategory.products.map(entry => entry.name));
  await page.getByRole('button', { name: `Remove filter: ${category.name}` }).click(); await page.waitForURL(url => !url.search);
  pass('guest: the category filter and the total come from the server and survive paging');
  await finish(page);
}

async function register() {
  const page = await open();
  await page.visit('/register');
  const field = name => page.locator(`form.auth-form input[name=${name}]`);
  await field('fullName').fill('Test Shopper'); await field('email').fill(`live-${stamp}@example.test`);
  await field('password').fill('short'); await field('passwordConfirmation').fill('short');
  await page.locator('.auth-submit').click(); await page.getByRole('alert').waitFor();
  await field('password').fill(`disposable ${stamp}`); await field('passwordConfirmation').fill(`disposable ${stamp}`);
  await page.locator('.auth-submit').click();
  await page.getByText('Your account is ready. Sign in to continue.').waitFor();
  await field('email').fill(`live-${stamp}@example.test`); await field('password').fill('wrong password here');
  await page.locator('.auth-submit').click(); await page.getByRole('alert').waitFor();
  await field('password').fill(`disposable ${stamp}`); await page.locator('.auth-submit').click();
  await page.waitForURL(url => url.pathname !== '/login');
  await page.visit('/cart'); await page.getByText(/empty/i).first().waitFor();
  await page.visit('/account/orders'); await page.getByText(/no orders/i).first().waitFor();
  await page.visit('/seller/dashboard'); await page.heading('Access denied');
  await page.visit('/admin/dashboard'); await page.heading('Access denied');
  pass('new customer: validation, registration, sign-in, empty states, no access to workspaces');

  await page.visit('/sell'); await page.heading('Tell us about your business');
  const input = name => page.locator(`form.auth-form [name=${name}]`), create = page.button('Create my business');
  const taken = (await call('/store-directory?pageSize=1')).stores[0].slug, slug = `shop-${stamp}`;
  await input('businessName').fill(`Business ${stamp}`); await input('storeName').fill(`Shop ${stamp}`);
  await input('storeSlug').fill('Not Valid'); await input('storeCategoryId').selectOption({ index: 2 }); await input('currency').fill('usd');
  await create.click(); assert.equal(await input('storeSlug').evaluate(field => field.validity.patternMismatch), true); assert.equal(path(page), '/sell');
  await input('storeSlug').fill(taken); await create.click(); await page.getByRole('alert').filter({ hasText: 'Store slug already exists' }).waitFor();
  await input('storeSlug').fill(slug); await create.click();
  await page.waitForURL('**/seller/dashboard'); await page.heading(`Shop ${stamp}`);
  await page.locator('#workspace-navigation').getByRole('link', { name: 'Sales' }).click(); await page.heading('Sales'); await page.getByText('No orders in this period').waitFor();
  await page.visit('/sell'); await page.heading('You already sell here');
  await page.visit(`/stores/${slug}`); await page.heading(`Shop ${stamp}`);
  pass('registration of a merchant: validation, taken address, new business, its workspace and public page');

  const own = await page.evaluate(() => sessionStorage.getItem('matjari-token'));
  const { memberships } = await call('/auth/me', own); assert.equal(memberships.length, 1); assert.equal(memberships[0].role, 'owner');
  const { stores } = await call(`/tenants/${memberships[0].id}/stores`, own); assert.equal(stores[0].currency, 'USD');
  const form = { businessName: 'Second', storeName: 'Second', storeSlug: `second-${stamp}`, currency: 'USD', storeCategoryId: null };
  assert.deepEqual(await send('POST', '/merchant/onboarding', own, form), { status: 409, body: { error: 'You already own a business' } });
  assert.equal((await send('POST', '/merchant/onboarding', own, { ...form, platformRole: 'platform_admin' })).status, 400);
  assert.equal((await send('POST', '/merchant/onboarding', tokens.admin, form)).status, 403);
  const foreign = (await call('/auth/me', tokens.merchant)).memberships.find(entry => entry.status === 'active');
  const other = (await call(`/tenants/${foreign.id}/stores`, tokens.merchant)).stores[0];
  for (const area of ['analytics/sales', 'orders', 'products', 'inventory']) {
    assert.equal((await send('GET', `/tenants/${foreign.id}/stores/${other.id}/${area}`, own)).status, 403, area);
    assert.equal((await send('GET', `/tenants/${memberships[0].id}/stores/${other.id}/${area}`, own)).status, 404, area);
  }
  assert.equal((await send('GET', '/admin/monitoring/summary', own)).status, 403);
  pass('tenant isolation: a new owner cannot read another business, or its store through their own');

  await page.visit('/'); await page.getByLabel('Account menu').click();
  const [ended] = await Promise.all([page.waitForResponse(response => response.url().endsWith('/api/auth/logout')), page.button('Sign out').click()]);
  assert.equal(ended.status(), 204);
  assert.deepEqual(await send('GET', '/auth/me', own), { status: 401, body: { error: 'Invalid session' } });
  await page.evaluate(token => sessionStorage.setItem('matjari-token', token), own);
  await page.goto(`${web}/seller/dashboard`); await page.waitForURL(/\/login\?next=/);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('matjari-token')), null);
  pass('sign-out: Redis revokes the token, the API refuses it and the site asks for sign-in again');
  await finish(page);
}

async function customer() {
  const page = await open({ role: 'customer' });
  const product = (await call('/products?availability=IN_STOCK&limit=1')).products[0];
  await page.visit(`/products/${product.id}`);
  const badge = page.locator('.cart-link .count'), number = async () => Number(await badge.textContent());
  await page.waitForFunction(() => !document.querySelector('.product-detail button.button')?.disabled);
  await sleep(500);
  const before = await number();
  await page.button('Add to cart').click();
  await page.waitForFunction(n => Number(document.querySelector('.cart-link .count').textContent) === n + 1, before);
  await page.visit('/cart');
  const line = page.locator('.cart-item').filter({ hasText: product.name }).first();
  await line.waitFor();
  const item = (await call('/cart', tokens.customer)).cart.items.find(entry => entry.productId === String(product.id));
  const stock = async () => (await call(`/tenants/${item.tenantId}/stores/${item.storeId}/products/${item.productId}/inventory`, tokens.merchant)).inventory.quantityOnHand;
  const stocked = await stock();
  if (item.primaryImage) await page.waitForFunction(([name, url]) => [...document.querySelectorAll('.cart-item')].find(entry => entry.textContent.includes(name))?.querySelector('.cart-image img')?.src.endsWith(url), [product.name, item.primaryImage.url]);
  assert.ok(!page.calls.some(entry => /\/stores\/[^/]+\/products/.test(entry)), 'the cart no longer looks photos up in the public lists');
  const start = await number();
  await line.getByRole('button', { name: /increase|more|add one/i }).first().click();
  await page.waitForFunction(n => Number(document.querySelector('.cart-link .count').textContent) === n + 1, start);
  const rows = await page.locator('.cart-item').count();
  if (rows > 1) { await page.locator('.cart-item .remove').last().click(); await page.waitForFunction(n => document.querySelectorAll('.cart-item').length === n - 1, rows); }
  await page.setViewportSize({ width: 375, height: 800 });
  await page.getByLabel('Account menu').click();
  const box = await page.getByRole('navigation', { name: 'Session' }).boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 375, 'the account menu stays on a phone screen');
  await page.keyboard.press('Escape'); assert.equal(await page.locator('.account-menu').getAttribute('open'), null);
  await page.setViewportSize({ width: 1280, height: 900 });
  pass('customer: add, change and remove cart items; account menu on a phone');

  const bought = (await call('/cart', tokens.customer)).cart.items.find(entry => entry.productId === item.productId)?.quantity ?? 0;
  await page.getByRole('link', { name: 'Continue to checkout' }).click();
  await page.waitForURL('**/checkout');
  await page.waitForFunction(() => document.querySelector('form.customer-checkout select')?.value);
  await page.button('Place order').click();
  await page.waitForURL('**/checkout/confirmation/**');
  await page.heading('Thank you, your order is placed');
  await page.waitForFunction(() => Number(document.querySelector('.cart-link .count').textContent) === 0); // the cart is read again after the confirmation is shown
  await page.locator('.order-row').first().waitFor();
  assert.equal(await stock(), stocked - bought, 'checkout takes exactly the bought quantity');
  await page.visit('/account/orders');
  const label = await page.locator('.order-row').first().getAttribute('aria-label');
  await page.locator('.order-row').first().click();
  const id = label.match(/\d+/)[0], placed = (await call(`/customer/orders/${id}`, tokens.customer)).order;
  const returned = placed.items.filter(entry => String(entry.productId) === item.productId).reduce((sum, entry) => sum + entry.quantity, 0);
  await page.heading(`Order #${id}`);
  await page.button('Cancel order').click();
  const dialog = page.getByRole('dialog');
  await page.button('Keep order', dialog).click(); await dialog.waitFor({ state: 'detached' });
  await page.button('Cancel order').click(); await page.button('Cancel order', page.getByRole('dialog')).click();
  await page.getByText('Your order was cancelled.').waitFor();
  assert.equal(await page.button('Cancel order').count(), 0);
  assert.equal(await stock(), stocked - bought + returned, 'cancellation returns the stock of that order');
  pass('customer: checkout, confirmation, order history and cancellation, with exact stock after each step');

  await page.visit('/account');
  await page.getByLabel('Phone number').fill('0599000111'); await page.button('Save phone').click();
  await page.getByRole('status').filter({ hasText: /saved|updated/i }).first().waitFor();
  await page.visit('/account/orders/99999999'); await page.getByText('Order not found').waitFor();
  await page.visit('/seller/dashboard'); await page.heading('Access denied');
  pass('customer: profile and a foreign order that stays hidden');
  await finish(page);
}

// Signing out revokes the token that the other groups share, so this runs after them.
async function signOut() {
  const page = await open({ role: 'customer' });
  await page.visit('/');
  await page.getByLabel('Account menu').click(); await page.button('Sign out').click();
  await page.heading('Sign in to Matjari');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('matjari-token')), null);
  await page.goto(`${web}/account`); await page.waitForURL(/\/login/);
  for (const path of ['/cart', '/customer/orders']) assert.equal((await send('GET', path, tokens.customer)).status, 401);
  assert.equal((await send('GET', '/auth/me', tokens.merchant)).status, 200, 'other sessions stay valid');
  pass('customer: sign-out ends access, in the browser and at the API');
  await finish(page);
}

// Store covers: upload, preview, replace and remove, and what shoppers then see.
async function images() {
  const page = await open({ role: 'merchant' });
  await page.visit('/seller/stores');
  await page.locator('.seller-store').first().waitFor();
  const slug = `cover-${stamp}`, store = `Cover store ${stamp}`;
  const png = async (color, width = 1600, height = 900) => ({ name: `${color}.png`, mimeType: 'image/png', buffer: Buffer.from(await page.evaluate(([color, width, height]) => {
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d'); context.fillStyle = color; context.fillRect(0, 0, width, height);
    return canvas.toDataURL('image/png').split(',')[1];
  }, [color, width, height]), 'base64') });
  // "red", "blue" or "default": the picture that is really on screen, not just its address.
  const shown = (selector, expected) => page.waitForFunction(([selector, expected]) => {
    const image = document.querySelector(selector); if (!image?.complete || !image.naturalWidth) return false;
    if (expected === 'default') return image.getAttribute('src').startsWith('/store-covers/');
    if (!image.src.startsWith('blob:')) return false;
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d'); context.drawImage(image, 0, 0, 1, 1);
    const [r, , b] = context.getImageData(0, 0, 1, 1).data; return expected === 'red' ? r > 200 && b < 60 : b > 200 && r < 60;
  }, [selector, expected]);
  const inApp = to => page.evaluate(to => { history.pushState({ idx: 1 }, '', to); dispatchEvent(new PopStateEvent('popstate', { state: { idx: 1 } })); }, to);
  const dialog = page.getByRole('dialog'), input = dialog.locator('input[type=file]'), preview = 'dialog .cover-preview img', cover = '.public-store-cover img';
  const manage = async () => { await page.getByRole('button', { name: `Manage ${store}` }).click(); await dialog.waitFor(); };
  const save = async text => { await page.button('Save changes', dialog).click(); await page.getByText(text).waitFor(); assert.equal(await dialog.count(), 0); };

  await page.button('Add store').click();
  await dialog.getByLabel('Store name').fill(store); await dialog.getByLabel('Store address').fill(slug);
  await dialog.locator('select[name=storeCategoryId]').selectOption({ index: 1 });
  await page.button('Create store', dialog).click(); await page.getByText('Store created successfully.').waitFor();
  await inApp(`/stores/${slug}`); await shown(cover, 'default');
  await inApp('/seller/stores'); await manage();
  await dialog.getByText('Default cover', { exact: true }).waitFor(); assert.equal(await dialog.getByText('logo').count(), 0);
  assert.equal(await page.button('Remove image', dialog).count(), 0);
  pass('images: a new store shows the default cover and offers no removal');

  for (const [file, message] of [
    [{ name: 'a.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a') }, 'Choose a JPEG, PNG or WebP image.'],
    [{ name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(5 * 1024 * 1024 + 1) }, 'The limit is 5 MB'],
    [{ name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('not an image') }, 'could not be opened as an image'],
    [await png('red', 5000, 4001), 'The limit is 20 megapixels'],
  ]) { await input.setInputFiles(file); await dialog.getByRole('alert').filter({ hasText: message }).waitFor(); }
  pass('images: unusable files are refused with a reason');

  await input.setInputFiles(await png('red')); await shown(preview, 'red'); await dialog.getByText('New image, not saved yet').waitFor();
  await page.button('Discard new image', dialog).click(); await shown(preview, 'default');
  await input.setInputFiles(await png('red')); await shown(preview, 'red'); await save('Your new cover is live.');
  await inApp(`/stores/${slug}`); await shown(cover, 'red'); await page.reload(); await shown(cover, 'red');
  await inApp(`/stores?search=${encodeURIComponent(store)}`); await page.waitForFunction(name => document.querySelectorAll('.store-card').length === 1 && document.querySelector('.store-card').textContent.includes(name), store); await shown('.store-card .store-image img', 'red');
  pass('images: an upload replaces the default cover at once, on the storefront and in the directory');

  await inApp('/seller/stores'); await manage(); await dialog.getByText('Your image', { exact: true }).waitFor(); await shown(preview, 'red');
  await input.setInputFiles(await png('blue')); await shown(preview, 'blue');
  const refuse = '**/api/tenants/*/stores/*/cover';
  await page.route(refuse, route => route.request().method() === 'PUT' ? route.abort() : route.fallback());
  await page.button('Save changes', dialog).click(); await dialog.getByRole('alert').filter({ hasText: 'the cover was not changed: The connection was lost' }).waitFor(); await shown(preview, 'blue');
  await page.unroute(refuse); await save('Your new cover is live.');
  await inApp(`/stores/${slug}`); await shown(cover, 'blue');
  pass('images: replace, with a failed upload kept for a retry');

  await inApp('/seller/stores'); await manage(); await page.button('Remove image', dialog).click(); await shown(preview, 'default');
  await page.button('Keep my image', dialog).click(); await shown(preview, 'blue');
  await page.button('Remove image', dialog).click(); await page.button('Cancel', dialog).click();
  await inApp(`/stores/${slug}`); await shown(cover, 'blue');
  await inApp('/seller/stores'); await manage(); await page.button('Remove image', dialog).click(); await save('Your cover was removed');
  await inApp(`/stores/${slug}`); await shown(cover, 'default');
  pass('images: removal waits for Save, then the default cover returns');

  await photos(page, slug, png, shown);

  const { stores } = await call(`/store-directory?search=${encodeURIComponent(store)}`), own = stores.find(item => item.slug === slug);
  const { memberships } = await call('/auth/me', tokens.merchant);
  let tenantId; for (const { id } of memberships.filter(item => item.status === 'active')) if ((await call(`/tenants/${id}/stores`, tokens.merchant)).stores.some(item => String(item.id) === String(own.id))) tenantId = id;
  for (const [token, status] of [['', 401], [tokens.customer, 403], [tokens.admin, 403]]) for (const method of ['PUT', 'DELETE']) {
    const response = await fetch(`${api}/api/tenants/${tenantId}/stores/${own.id}/cover`, { method, headers: { 'content-type': 'image/png', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(method === 'PUT' ? { body: (await png('red')).buffer } : {}) });
    assert.equal(response.status, status, `${method} cover`);
  }
  pass('images: guests, customers and administrators cannot change a cover');
  await finish(page);
}

// A replaced product image keeps its ID while browsers may cache it for five minutes, so its address has to change.
async function photos(page, slug, png, shown) {
  const name = `Photo lamp ${stamp}`;
  let base;
  for (const { id } of (await call('/auth/me', tokens.merchant)).memberships.filter(entry => entry.status === 'active')) {
    const entry = (await call(`/tenants/${id}/stores`, tokens.merchant)).stores.find(item => item.slug === slug);
    if (entry) base = `/tenants/${id}/stores/${entry.id}/products`;
  }
  const { product } = (await send('POST', base, tokens.merchant, { name, sku: `PHOTO-${stamp}`, price: '5.00', active: true, initialQuantity: 3 })).body;
  const { image } = (await send('POST', `${base}/${product.id}/media`, tokens.merchant, (await png('red')).buffer)).body;
  const first = (await call(`/products/${product.id}`)).product.primaryImage.url;
  const served = await fetch(api + first); assert.equal(served.headers.get('cache-control'), 'public, max-age=300'); assert.equal(served.headers.get('content-type'), 'image/webp');
  const color = (selector, wanted) => page.waitForFunction(async ([selector, wanted]) => {
    const image = document.querySelector(selector); if (!image?.complete || !image.naturalWidth) return false;
    const copy = await createImageBitmap(await (await fetch(image.src)).blob()), canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d'); context.drawImage(copy, 0, 0, 1, 1);
    const [r, , b] = context.getImageData(0, 0, 1, 1).data; return wanted === 'red' ? r > 200 && b < 60 : b > 200 && r < 60;
  }, [selector, wanted]);
  await page.visit(`/products/${product.id}`); await color('.detail-image img', 'red');
  assert.equal((await send('PUT', `${base}/${product.id}/media/${image.id}`, tokens.merchant, (await png('blue')).buffer)).status, 200);
  const second = (await call(`/products/${product.id}`)).product.primaryImage;
  assert.equal(second.id, image.id); assert.notEqual(second.url, first);
  await page.visit(`/products/${product.id}`); await color('.detail-image img', 'blue');
  await page.visit(`/stores/${slug}`); await color('.product-card img', 'blue');
  pass('product images: cached for five minutes, yet a replaced image appears at once');

  const row = 'main table tbody tr .seller-product-cell img';
  const open = async page => { const [, tenant, , storeId] = base.split('/').slice(1); await page.evaluate(([tenantId, storeId]) => sessionStorage.setItem('matjari-workspace', JSON.stringify({ tenantId, stores: { [tenantId]: storeId } })), [tenant, storeId]); };
  await open(page);
  await page.visit('/seller/products'); await color(row, 'blue'); assert.ok(!page.calls.some(entry => entry.startsWith('/api/stores/')));
  await page.visit('/seller/inventory'); await color(row, 'blue'); assert.ok(!page.calls.some(entry => entry.startsWith('/api/stores/')));
  assert.equal((await send('PATCH', `${base}/${product.id}`, tokens.merchant, { active: false })).status, 200);
  assert.equal((await fetch(api + second.url)).status, 404);
  await page.visit('/seller/products'); await color(row, 'blue');
  assert.match(await page.locator(row).getAttribute('src'), /^blob:/);
  pass('product images: merchants see them in both lists, also for a product that shoppers cannot open');
}

async function merchant() {
  const page = await open({ role: 'merchant' });
  await page.visit('/seller/stores');
  await page.locator('.seller-store').first().waitFor();
  const slug = `live-${stamp}`, store = `Live store ${stamp}`;
  await page.button('Add store').click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Store name').fill(store); await dialog.getByLabel('Store address').fill(slug);
  await dialog.locator('select[name=storeCategoryId]').selectOption({ index: 1 });
  await page.button('Create store', dialog).click();
  await page.getByText('Store created successfully.').waitFor();
  const card = page.locator('.seller-store').filter({ hasText: store });
  await page.getByRole('button', { name: `Manage ${store}` }).click();
  await page.getByRole('dialog').getByLabel('Description').fill('Updated description');
  await page.button('Save changes', page.getByRole('dialog')).click();
  await card.getByText('Updated description').waitFor();
  await page.button(`Switch to store ${store}`, card).click(); await card.getByText('Current store').waitFor();
  pass('merchant: create, edit and select a store');
  await page.visit(`/stores/${slug}`); await page.getByText('This store has no products yet').waitFor();
  await page.visit(`/stores/${slug}?q=nothing`); await page.getByText('No products found').waitFor();
  pass('storefront: an empty store and a search without matches say different things');
  await page.visit('/seller/stores'); await page.locator('.seller-store.current').filter({ hasText: store }).waitFor();

  await page.locator('#workspace-navigation').getByRole('link', { name: 'Products' }).click();
  await page.heading('Products');
  await page.button('Categories').click(); await page.button('Add category').first().click();
  dialog = page.getByRole('dialog'); await dialog.getByLabel('Name', { exact: true }).fill('Lamps'); await page.button('Save category', dialog).click();
  await page.getByText('Category created.').waitFor(); await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.button('Products').click(); await page.button('Add product').first().click();
  dialog = page.getByRole('dialog');
  await dialog.locator('[name=name]').fill('Paper lamp'); await dialog.locator('[name=sku]').fill(`LAMP-${stamp}`);
  await dialog.locator('[name=categoryId]').selectOption({ label: 'Lamps' });
  await dialog.locator('[name=price]').fill('19.5'); await dialog.locator('[name=initialQuantity]').fill('8'); await dialog.locator('[name=active]').check();
  await page.button('Save product', dialog).click();
  await page.getByRole('heading', { name: 'Images of Paper lamp' }).waitFor();
  await page.locator('dialog, [role=dialog]').locator('input[type=file]').first().setInputFiles({ name: 'lamp.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
  await page.getByText(/^1 of 5 images/).waitFor();
  await page.keyboard.press('Escape'); await page.getByRole('dialog').waitFor({ state: 'detached' });
  const row = page.getByRole('row').filter({ hasText: 'Paper lamp' }); await row.waitFor();
  pass('merchant: product category, product and image dialog');

  await page.locator('#workspace-navigation').getByRole('link', { name: 'Inventory' }).click(); await page.heading('Inventory');
  await page.getByRole('row').filter({ hasText: 'Paper lamp' }).getByRole('button').first().click();
  dialog = page.getByRole('dialog'); await dialog.locator('[name=quantity]').fill('4'); await page.button('Apply adjustment', dialog).click();
  await dialog.getByText('Stock updated.').waitFor();
  assert.equal(await dialog.locator('.inventory-balances dd').first().textContent(), '12');
  await page.keyboard.press('Escape');
  pass('merchant: stock adjustment and history');

  await page.locator('#workspace-navigation').getByRole('link', { name: 'Sales' }).click(); await page.heading('Sales');
  await page.getByText('No orders in this period').waitFor();

  const me = await call('/auth/me', tokens.merchant);
  let found;
  for (const { id: tenantId } of me.memberships.filter(entry => entry.status === 'active')) {
    if (found) break;
    const { stores } = await call(`/tenants/${tenantId}/stores`, tokens.merchant).catch(() => ({ stores: [] }));
    for (const entry of stores) {
      const { orders } = await call(`/tenants/${tenantId}/stores/${entry.id}/orders?status=pending&limit=1`, tokens.merchant).catch(() => ({ orders: [] }));
      if (orders.length) { found = { tenantId: String(tenantId), storeId: String(entry.id), id: orders[0].id }; break; }
    }
  }
  assert.ok(found, 'the fixture needs one pending order');
  await page.locator('#seller-business').selectOption(found.tenantId);
  await page.waitForFunction(id => [...document.querySelectorAll('#seller-store option')].some(option => option.value === id), found.storeId);
  await page.getByLabel('Active store').selectOption(found.storeId);
  await page.locator('#workspace-navigation').getByRole('link', { name: 'Orders' }).click();
  await page.getByRole('link', { name: `View details of order ${found.id}`, exact: true }).click();
  await page.button('Mark confirmed').click(); await page.getByText('Order is now confirmed.').waitFor();
  await page.button('Mark processing').click(); await page.getByText('Order is now processing.').waitFor();
  await page.button('Mark shipped').click(); await page.getByText('Order is now shipped.').waitFor();
  await page.button('Mark delivered').click(); await page.button('Mark delivered', page.getByRole('dialog')).click();
  await page.getByText('Order is now delivered.').waitFor(); await page.getByText('This order is finished.').waitFor();
  pass('merchant: an order from confirmed to delivered');

  // Expected figures come from the order list, not from the report itself.
  const scope = `/tenants/${found.tenantId}/stores/${found.storeId}`, orders = [];
  for (let cursor = ''; cursor !== null;) { const list = await call(`${scope}/orders?limit=100${cursor && `&cursor=${encodeURIComponent(cursor)}`}`, tokens.merchant); orders.push(...list.orders); cursor = list.nextCursor ?? null; }
  const cents = value => Math.round(Number(value) * 100), sum = list => (list.reduce((total, entry) => total + cents(entry.total), 0) / 100).toFixed(2);
  const local = value => { const date = new Date(value); return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-'); };
  await page.locator('#workspace-navigation').getByRole('link', { name: 'Sales' }).click(); await page.heading('Sales');
  const figures = async () => { await page.locator('.seller-stat').first().waitFor(); return Object.fromEntries(await page.locator('.seller-stat').evaluateAll(list => list.map(card => [card.querySelector('p, span')?.textContent.trim(), card.querySelector('strong').textContent.trim()]))); };
  const currencies = [...new Set(orders.map(entry => entry.currency))].sort();
  for (const currency of currencies) {
    if (currencies.length > 1) await page.button(currency).click();
    const mine = orders.filter(entry => entry.currency === currency), kept = mine.filter(entry => entry.status !== 'cancelled'), shown = await figures();
    assert.equal(shown[`Order value (${currency})`], sum(kept)); assert.equal(shown[`Paid (${currency})`], sum(mine.filter(entry => entry.paymentStatus === 'paid'))); assert.equal(shown.Orders, String(mine.length));
  }
  assert.ok(orders.some(entry => entry.paymentStatus === 'paid'), 'the delivered cash order counts as paid');
  await page.getByRole('img', { name: /Order value per day/ }).waitFor();
  const best = (await call(`${scope}/analytics/sales`, tokens.merchant)).topProducts;
  assert.ok(best.length && best.every((entry, i) => !i || entry.units <= best[i - 1].units)); await page.getByRole('cell', { name: best[0].name, exact: true }).first().waitFor();
  const last = local(orders.map(entry => entry.placedAt).sort().at(-1)), thatDay = orders.filter(entry => local(entry.placedAt) === last);
  await page.getByLabel('From').fill(last); await page.getByLabel('Through').fill(last); await page.button('Apply').click();
  await page.waitForFunction(count => [...document.querySelectorAll('.seller-stat')].some(card => /^Orders/.test(card.textContent.trim()) && card.querySelector('strong').textContent.trim() === count), String(thatDay.filter(entry => entry.currency === [...new Set(thatDay.map(entry => entry.currency))].sort()[0]).length));
  await page.getByLabel('From').fill('2020-01-01'); await page.getByLabel('Through').fill('2020-01-31'); await page.button('Apply').click(); await page.getByText('No orders in this period').waitFor();
  await page.getByLabel('Through').fill('2021-02-01'); await page.getByText('Choose up to 366 days, including both dates.').waitFor(); assert.equal(await page.button('Apply').isDisabled(), true);
  pass('merchant: sales equal the store\'s own orders, per currency and per period');
  await page.visit('/admin/dashboard'); await page.heading('Access denied');
  await finish(page);
}

async function admin() {
  const page = await open({ role: 'admin' });
  for (const kind of ['stores', 'tenants']) {
    const data = await call(`/admin/${kind}`, tokens.admin);
    const target = data[kind].filter(entry => entry.status === 'active').at(-1);
    await page.visit(`/admin/${kind}`);
    await page.getByLabel(`Search ${kind} by name`).fill(target.name);
    for (const [verb, state] of [['Suspend', 'suspended'], ['Activate', 'active']]) {
      await page.getByRole('row').filter({ hasText: target.slug }).getByRole('button', { name: `${verb} ${target.name}`, exact: true }).click();
      await page.button(verb, page.getByRole('dialog')).click();
      await page.getByText(`${target.name} is now ${state}.`).waitFor();
    }
  }
  pass('admin: suspend and activate a store and a tenant');

  const newest = await call('/admin/stores?page=1&pageSize=5&sort=id&direction=desc', tokens.admin);
  await page.visit('/admin/stores');
  await page.getByLabel('Rows per page').selectOption('5'); await page.getByLabel('Sort records').selectOption('id'); await page.getByRole('button', { name: /Ascending/ }).click();
  await page.waitForFunction(id => document.querySelector('tbody td')?.textContent === id && document.querySelectorAll('tbody tr').length === 5, String(newest.stores[0].id));
  assert.ok(page.calls.every(entry => !/^\/api\/admin\/(stores|tenants)(\?(?!.*page=)|$)/.test(entry)), 'no unpaged list');
  assert.ok(page.calls.some(entry => /sort=id/.test(entry) && /direction=desc/.test(entry) && /pageSize=5/.test(entry)));
  await page.button('Next').click();
  const following = await call('/admin/stores?page=2&pageSize=5&sort=id&direction=desc', tokens.admin);
  await page.waitForFunction(id => document.querySelector('tbody td')?.textContent === id, String(following.stores[0].id));
  const tenant = following.stores[0]; await page.getByLabel('Filter by tenant').selectOption(String(tenant.tenantId));
  const theirs = await call(`/admin/stores?page=1&pageSize=5&tenantId=${tenant.tenantId}&sort=id&direction=desc`, tokens.admin);
  await page.locator('.admin-count').getByText(new RegExp(`^${theirs.total} result`)).waitFor();
  await page.waitForFunction(name => [...document.querySelectorAll('tbody tr')].every(row => row.children[2].textContent === name), tenant.tenantName);
  await page.getByLabel('Filter by status').selectOption('suspended'); await page.getByLabel('Search stores by name').fill('no such store'); await page.getByText('No records match').waitFor();
  pass('admin: the server sorts, filters, searches and pages the lists');
  const person = (await call('/admin/users?pageSize=50', tokens.admin)).users.find(user => user.platformRole === 'customer' && !user.memberships.length && user.email !== email('customer'));
  await page.visit('/admin/users');
  await page.getByLabel('Search users').fill(person.email);
  const row = page.getByRole('row').filter({ hasText: person.email });
  await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1);
  await page.button('Manage', row).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Search tenants').fill('e');
  await page.waitForFunction(() => document.querySelectorAll('[role=dialog] .admin-add-row option, dialog .admin-add-row option').length > 3);
  await dialog.locator('.admin-add-row select').first().selectOption({ index: 1 }); await page.button('Add', dialog).click();
  await dialog.locator('.admin-membership').waitFor();
  await page.button('Remove', dialog).click(); await page.button('Remove membership', dialog).click();
  await dialog.getByText('No tenant memberships yet.').waitFor(); await page.button('Done', dialog).click();
  pass('admin: search users, add and remove a membership');
  await page.visit('/admin/audit-logs'); await page.locator('main table tbody tr, main .admin-audit-row, main article').first().waitFor();
  await page.visit('/admin/monitoring'); await page.getByText('API is responding').waitFor(); assert.equal(await page.locator('.health-tile').getByText('Reachable').count(), 2);
  const card = name => page.locator('.seller-stat').filter({ hasText: name }).locator('strong');
  await page.waitForFunction(() => { const card = [...document.querySelectorAll('.seller-stat')].find(entry => entry.textContent.includes('Queries per second')); return card && /^[\d.,]+$/.test(card.querySelector('strong').textContent.trim()); });
  for (const name of ['Connections', 'Lock waits', 'Deadlocks']) assert.match((await card(name).textContent()).trim(), /^[\d.,]+$/, name);
  await page.getByRole('heading', { name: 'Alerts', exact: true }).waitFor(); assert.equal(await page.getByText(/not (connected|configured)/).count(), 0);
  pass('admin: audit log, live health, and MySQL figures measured by the API');

  const { eventsByType, totalEvents } = await call('/admin/analytics/events', tokens.admin);
  assert.ok(['page_view', 'search', 'product_view'].every(type => eventsByType.some(entry => entry.eventType === type)));
  await page.visit('/admin/analytics'); await page.getByText('Events by type').waitFor(); assert.ok(totalEvents > 0);
  await page.getByLabel('From').fill('2020-01-01'); await page.getByLabel('Through').fill('2020-01-02'); await page.button('Apply').click(); await page.getByText('No events recorded for these dates.').waitFor();
  pass('admin: analytics count recorded events and follow the dates');
  await finish(page);
}

// Runs after the workflows: every change they made must be readable in the audit log.
async function audit() {
  const page = await open({ role: 'admin' });
  await page.visit('/admin/audit-logs');
  for (const [action, text] of [['order_status_changed', /shipped.*delivered/], ['order_status_changed', /pending.*cancelled/], ['inventory_adjusted', /Stock \+4 \(8 to 12\)\. Store #\d+/], ['product_created', /Starting stock 8/], ['store_updated', /Changed: description/], ['status_changed', /active.*suspended/], ['tenant_created', /./]]) {
    await page.getByLabel('Action', { exact: true }).fill(action);
    await page.waitForFunction(action => { const rows = [...document.querySelectorAll('tbody tr')]; return rows.length && rows.every(row => row.children[4].textContent.replaceAll(' ', '_').toLowerCase() === action); }, action);
    await page.locator('tbody tr').filter({ hasText: text }).first().waitFor();
  }
  pass('audit log: orders, stock, products, stores, status changes and the new business, with safe details');
  await finish(page);
}

async function faults() {
  const page = await open();
  let broken = true;
  await page.route('**/api/products?*', route => broken ? route.fulfill({ status: 503, headers: cors, json: { message: 'Unavailable' } }) : route.continue());
  await page.route('**/media/*', route => route.fulfill({ status: 404, headers: cors, body: '' }));
  await page.visit('/products');
  await page.getByText('Unable to load the latest data.').waitFor();
  broken = false; const answered = page.waitForResponse(response => new URL(response.url()).pathname === '/api/products' && response.ok());
  await page.button('Retry').click();
  await missingImagesReplaced(page, (await (await answered).json()).products);
  await finish(page);
  const signed = await open({ role: 'customer' });
  await signed.route('**/api/auth/me', route => route.fulfill({ status: 401, headers: cors, json: { message: 'Expired' } }));
  await signed.goto(`${web}/account/orders`); await signed.waitForURL(/\/login\?next=/);
  await finish(signed);
  const slow = await open({ role: 'admin' });
  await slow.route('**/api/admin/overview', async route => { await sleep(700); await route.fulfill({ status: 500, headers: cors, json: { message: 'Failed' } }); });
  await slow.goto(`${web}/admin/dashboard`); await slow.getByRole('status').first().waitFor(); await slow.getByRole('alert').first().waitFor();
  await finish(slow);
  // An outage: a 503 names the failed service, and older answers must not stay on screen.
  const outage = await open({ role: 'admin' });
  await outage.visit('/admin/monitoring'); await outage.getByText('API is responding').waitFor();
  await outage.route('**/api/health', route => route.fulfill({ status: 503, headers: cors, json: { success: false, error: 'Service unavailable', status: 'degraded', checks: { mysql: 'up', redis: 'down', search: 'disabled' } } }));
  await outage.button('Check now').click(); await outage.getByText('A service is down').waitFor();
  await outage.getByRole('region', { name: 'Redis' }).getByText('Unreachable').waitFor(); await outage.getByRole('region', { name: 'MySQL' }).getByText('Reachable').waitFor();
  await outage.route('**/monitoring/alerts?*', route => route.fulfill({ status: 503, headers: cors, json: { error: 'Session service unavailable' } }));
  await outage.getByText('Alerts could not be refreshed: Session service unavailable').waitFor(); assert.equal(await outage.getByText('Nothing is firing now').count(), 0, 'an old alert answer is not shown as current');
  await finish(outage);
  const locked = await open({ role: 'merchant' });
  await locked.route('**/api/auth/me', route => route.fulfill({ status: 503, headers: cors, json: { error: 'Session service unavailable' } }));
  await locked.goto(`${web}/seller/dashboard`); await locked.getByText('Could not verify session: Session service unavailable').waitFor();
  assert.ok(await locked.evaluate(() => sessionStorage.getItem('matjari-token')), 'an outage does not end the session');
  await finish(locked);
  // A deployment with an older API: the pages say so and show no figures.
  const older = await open({ role: 'merchant' });
  await older.route('**/analytics/sales?*', route => route.fulfill({ status: 404, headers: cors, contentType: 'text/html', body: 'Cannot GET' }));
  await older.visit('/seller/sales'); await older.getByText('Sales reports are not connected yet').waitFor(); assert.equal(await older.locator('.seller-stat').count(), 0);
  await finish(older);
  // Rare answers that test data does not produce reliably.
  const today = new Date().toISOString().slice(0, 10), answer = json => route => route.fulfill({ json, headers: cors });
  const seller = await open({ role: 'merchant' });
  await seller.route('**/analytics/sales?*', answer({ from: today, to: today, totals: [{ currency: 'USD', orders: 120, cancelledOrders: 4, grossSales: '5400.00', paidSales: '3100.00', averageOrder: '46.55' }, { currency: 'EUR', orders: 1, cancelledOrders: 0, grossSales: '9.00', paidSales: '0.00', averageOrder: '9.00' }],
    ordersByStatus: [{ status: 'pending', count: 12 }], daily: [{ date: today, currency: 'USD', orders: 5, grossSales: '230.00' }], topProducts: [{ productId: '42', name: 'Desk lamp', currency: 'USD', units: 31, grossSales: '620.00' }] }));
  await seller.visit('/seller/sales');
  await seller.getByText('5400.00').first().waitFor(); await seller.getByText('Desk lamp').waitFor();
  await seller.button('EUR').click(); await seller.getByText('9.00').first().waitFor(); assert.equal(await seller.getByText('5400.00').count(), 0);
  await finish(seller);
  const watcher = await open({ role: 'admin' });
  await watcher.route('**/monitoring/summary', answer({ sampledAt: new Date().toISOString(), intervalSeconds: 5, database: { available: true, queriesPerSecond: 42.1, latencyP95Ms: null, threadsConnected: 14, maxConnections: 300, lockWaits: 0 }, api: { requestsPerSecond: 8.2 }, history: [] }));
  await watcher.route('**/monitoring/alerts?*', answer({ alerts: [{ id: '7', rule: 'lock_waits', severity: 'warning', state: 'firing', value: 1, threshold: 1, condition: 'At least 1 lock wait', openedAt: new Date().toISOString(), resolvedAt: null, runbook: 'Check blocking transactions.' }], firing: 1, total: 1, page: 1, pageSize: 20 }));
  await watcher.visit('/admin/monitoring');
  await watcher.getByText('42.1').waitFor(); await watcher.getByText('Not measured').first().waitFor(); await watcher.getByText('Check blocking transactions.').waitFor();
  await finish(watcher);
  const stale = await open();
  await stale.visit('/');
  let gone = 1;
  await stale.route('**/assets/Stores-*.js', route => gone-- > 0 ? route.fulfill({ status: 404, body: '' }) : route.continue());
  await stale.getByRole('link', { name: 'Stores', exact: true }).first().click();
  await stale.waitForURL('**/stores'); await stale.heading('All stores');
  await stale.context().close();
  const lost = await open();
  await lost.visit('/');
  await lost.route('**/assets/Stores-*.js', route => route.fulfill({ status: 404, body: '' }));
  await lost.getByRole('link', { name: 'Stores', exact: true }).first().click();
  await lost.heading('This page could not be opened');
  await lost.context().close();
  pass('faults: failed request with retry, missing images, expired session, service outages, an older API, loading then error, outdated page files, rare sales and monitoring answers');
}

// The fixture's oldest order: a withdrawn product with a photo, two generated products and a plain one.
async function orderImages() {
  const list = (await call('/customer/orders?limit=100', tokens.customer)).orders;
  const placed = list.find(order => order.itemPreview.some(item => item.name === 'Withdrawn with a photo'));
  assert.equal(placed.itemCount, 4);
  assert.deepEqual(placed.itemPreview.map(item => item.name), ['Withdrawn with a photo', 'Headphones / Model 60', 'Umbrella / Model 02']);
  assert.ok(list.every(order => order.itemCount > 0 && order.itemPreview.length === Math.min(3, order.itemCount)));
  const { order } = await call(`/customer/orders/${placed.id}`, tokens.customer);
  assert.deepEqual(order.items.map(item => [item.quantity, item.unitPrice, item.lineTotal]), [[1, '10.00', '10.00'], [2, '10.00', '20.00'], [3, '10.00', '30.00'], [4, '10.00', '40.00']]);
  assert.equal(order.total, '100.00');
  const [mine, ...others] = order.items.map(item => item.primaryImage);
  assert.deepEqual(others, [null, null, null]);
  const own = mine.url.replace(/^\/api/, ''), raw = (path, token) => fetch(`${api}/api${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  assert.match(own, new RegExp(`^/customer/orders/${order.id}/products/${order.items[0].productId}/media/`));
  const image = await raw(own, tokens.customer);
  assert.equal(image.status, 200); assert.equal(image.headers.get('content-type'), 'image/webp'); assert.match(image.headers.get('cache-control'), /private/);
  assert.equal((await raw(own)).status, 401);
  assert.equal((await raw(own, tokens.merchant)).status, 404, 'only the buyer');
  assert.equal((await raw(own.replace(/orders\/\d+/, `orders/${list.find(entry => entry.id !== order.id).id}`), tokens.customer)).status, 404, 'only through an order with this product');
  assert.equal((await raw(own.replace(/products\/\d+/, `products/${order.items[1].productId}`), tokens.customer)).status, 404);
  const scope = `/tenants/${order.tenantId}/stores/${order.storeId}`, theirs = (await call(`${scope}/orders/${order.id}`, tokens.merchant)).order;
  assert.match(theirs.items[0].primaryImage.url, new RegExp(`^/api${scope}/products/`));
  assert.equal((await send('GET', `${scope}/orders/${order.id}`, tokens.customer)).status, 403);

  for (const [role, details, row] of [['customer', `/account/orders/${order.id}`, '.order-line'], ['merchant', `/seller/orders/${order.id}?storeId=${order.storeId}`, '.seller-table-wrap tbody tr']]) {
    const page = await open({ role });
    if (role === 'merchant') await page.addInitScript(value => sessionStorage.setItem('matjari-workspace', value), JSON.stringify({ tenantId: order.tenantId, stores: { [order.tenantId]: order.storeId } }));
    await page.visit(details); await page.locator(row).nth(3).waitFor();
    const thumb = n => page.locator(row).nth(n);
    await thumb(0).locator('img[src^="blob:"]').waitFor();
    for (const [n, type] of [[1, 'headphones'], [2, 'umbrella']]) assert.match(await thumb(n).locator('img').getAttribute('src'), new RegExp(`/product-images/${type}-`));
    assert.equal(await thumb(3).locator('img').count(), 0); await thumb(3).locator('.product-tile').waitFor();
    const files = await page.locator(row).locator('img.default-photo').evaluateAll(all => all.map(img => img.getAttribute('src')));
    await page.visit(role === 'customer' ? '/account/orders' : '/seller/orders');
    const entry = page.locator(role === 'customer' ? `.order-row[href$="/${order.id}"]` : `tr:has(a[href*="/orders/${order.id}?"])`);
    for (let pages = 0; pages < 9 && !await entry.waitFor({ timeout: 1500 }).then(() => true, () => false); pages++) await page.button('Next').click();
    await entry.scrollIntoViewIfNeeded(); await entry.locator('.order-thumbs img[src^="blob:"]').waitFor();
    assert.deepEqual(await entry.locator('.order-thumbs img.default-photo').evaluateAll(all => all.map(img => img.getAttribute('src'))), files, 'same photos in the list and the details');
    assert.ok(!page.calls.some(path => /\/orders\/\d+$/.test(path)), 'the list asks for no single order');
    await finish(page);
  }
  pass('order photos: uploaded first, also after the product is withdrawn, then illustrative, then a tile; private to the buyer and the business');
}

const routes = {
  guest: ['/', '/products', '/products/:product', '/stores', '/stores/:store', '/login', '/register', '/sell'],
  customer: ['/', '/cart', '/checkout', '/account', '/account/orders'],
  merchant: ['/seller/dashboard', '/seller/orders', '/seller/products', '/seller/inventory', '/seller/sales', '/seller/stores'],
  admin: ['/admin/dashboard', '/admin/tenants', '/admin/stores', '/admin/users', '/admin/audit-logs', '/admin/analytics', '/admin/monitoring'],
};
async function layout(width, theme) {
  const product = (await call('/products?limit=1')).products[0];
  for (const [role, list] of Object.entries(routes)) {
    const page = await open({ role: role === 'guest' ? undefined : role, width, theme });
    for (const route of list) {
      const target = route.replace(':product', product.id).replace(':store', product.store.slug);
      await page.visit(target); await page.waitForLoadState('networkidle').catch(() => { throw new Error(`${role} ${target} at ${width}px never becomes idle: ${page.calls.slice(-6)}`); });
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(wide <= 0, `${role} ${target} overflows by ${wide}px at ${width}px`);
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
      assert.match(await page.title(), /\| Matjari$/);
      const repeated = page.calls.filter((entry, i) => page.calls.indexOf(entry) !== i && !/health|monitoring/.test(entry));
      assert.deepEqual(repeated, [], `${target} repeats requests`);
      assert.ok(!page.calls.includes('/api/stores'), `${target} downloads the whole store list`);
    }
    await finish(page);
  }
  pass(`layout ${width}px ${theme}: 26 pages, no overflow, no repeated requests`);
}

// Runs alone, because it compares the exact number of recorded events before and after each step.
async function previews() {
  const counts = async () => Object.fromEntries((await call('/admin/analytics/events', tokens.admin)).eventsByType.map(entry => [entry.eventType, Number(entry.count)]));
  let before = await counts();
  const recorded = async (expected, text) => {
    const now = await counts(), change = Object.fromEntries(Object.entries(now).map(([type, count]) => [type, count - (before[type] || 0)]).filter(([, count]) => count));
    assert.deepEqual(change, expected, text); before = now;
  };
  const batch = async ids => (await call(`/product-previews?ids=${ids.join()}`)).products;
  const { products } = await call('/products?limit=100');
  const seller = await call('/auth/me', tokens.merchant), owned = (await Promise.all(seller.memberships.filter(entry => entry.status === 'active').map(async ({ id }) => (await call(`/tenants/${id}/stores`, tokens.merchant)).stores.map(store => ({ ...store, tenantId: id }))))).flat();
  // A product on sale in a store the merchant owns, which sells something else too.
  const shelves = await Promise.all(owned.map(async store => ({ store, items: (await send('GET', `/stores/${store.slug}/products`)).body?.products ?? [] })));
  const { store, items } = shelves.find(entry => entry.items.length > 1 && entry.items.some(item => item.availability === 'IN_STOCK')), main = items.find(item => item.availability === 'IN_STOCK');
  const seen = products.filter(entry => entry.id !== main.id).slice(0, 4);
  before = await counts();

  const cards = await batch([...seen.map(entry => entry.id), main.id]);
  assert.deepEqual(cards, [...seen, main], 'the batch shows what the catalogue shows: price, stock, store and first photo, in the requested order');
  const { store: shown } = await call(`/stores/${store.slug}/preview`);
  assert.deepEqual(Object.keys(shown).sort(), ['category', 'categoryId', 'description', 'id', 'name', 'slug']);
  assert.ok((await call(`/stores/${store.slug}/product-previews`)).products.every(entry => entry.store.slug === store.slug));
  const similar = (await call(`/product-previews?storeCategoryId=${shown.categoryId}`)).products;
  assert.ok(similar.length && similar.every(entry => entry.availability === 'IN_STOCK'));
  const alike = (await call(`/product-previews?storeCategoryId=${shown.categoryId}&like=${main.id}`)).products;
  assert.ok(alike.length && alike.length <= 24 && alike.every(entry => entry.id !== main.id && similar.some(other => other.id === entry.id)), 'the products beside one come from the same list, without itself');
  await recorded({}, 'previews record nothing');
  await call(`/products/${main.id}?preview=1`); await recorded({ product_view: 1 }, 'a parameter does not hide a visit');

  const page = await open();
  await page.addInitScript(ids => { if (!localStorage.getItem('matjari-recently-viewed')) localStorage.setItem('matjari-recently-viewed', JSON.stringify(ids)); }, seen.map(entry => entry.id));
  await page.visit(`/products/${main.id}`);
  const recent = page.locator('section.section').filter({ has: page.getByRole('heading', { name: 'Recently viewed', exact: true }) });
  for (let i = 0; i < 40 && !await recent.count(); i++) { await page.mouse.wheel(0, 700); await sleep(100); }
  await recent.waitFor(); await page.waitForLoadState('networkidle');
  assert.deepEqual(await recent.locator('.product-name').allTextContents(), seen.map(entry => entry.name));
  await page.getByRole('heading', { name: `More from ${main.store.name}` }).waitFor();
  assert.equal(page.calls.filter(entry => entry.includes('ids=')).length, 1, 'one request for all of them');
  assert.deepEqual(page.calls.filter(entry => /^\/api\/(products|stores)/.test(entry) && !/preview/.test(entry)), [`/api/products/${main.id}`]);
  await recorded({ product_view: 1 }, 'opening a product is one product view, whatever is shown around it');
  await recent.locator('.product-name').first().click(); await page.heading(seen[0].name); await page.waitForLoadState('networkidle');
  await recorded({ product_view: 1 }, 'opening a preview is a visit');
  // The server answers after it has recorded the event, so the counts are read once both answers are here.
  const visited = `/api/stores/${seen[0].store.slug}`, answers = [visited, `${visited}/products`].map(end => page.waitForResponse(response => new URL(response.url()).pathname === end));
  await page.locator('.store-callout').getByRole('link', { name: 'Visit store' }).click(); await Promise.all(answers); await page.heading(seen[0].store.name);
  await recorded({ page_view: 2 }, 'visiting a store still counts: the store and its product list');
  await finish(page);

  const path = `/tenants/${store.tenantId}/stores/${store.id}/products/${main.id}`;
  assert.equal((await send('PATCH', path, tokens.merchant, { active: false })).status, 200);
  assert.deepEqual((await batch([main.id, seen[0].id])).map(entry => entry.id), [seen[0].id], 'a withdrawn product is not previewed');
  assert.ok(!(await call(`/stores/${store.slug}/product-previews`)).products.some(entry => entry.id === main.id));
  assert.equal((await send('PATCH', path, tokens.merchant, { active: true })).status, 200);
  const status = async value => assert.equal((await send('PATCH', `/admin/stores/${store.id}/status`, tokens.admin, { status: value })).status, 200);
  await status('suspended');
  try {
    assert.deepEqual(await batch([main.id]), [], 'nor one from a suspended store');
    for (const end of ['preview', 'product-previews']) assert.equal((await send('GET', `/stores/${store.slug}/${end}`)).status, 404);
    assert.ok(!(await call(`/product-previews?storeCategoryId=${shown.categoryId}`)).products.some(entry => entry.store.slug === store.slug));
  } finally { await status('active'); }
  await recorded({}, 'none of these checks was a visit');
  pass('previews: no events, one batch, only visible products; product and store visits are still counted');
}

const matrix = [[320, 'light'], [390, 'dark'], [768, 'light'], [1024, 'dark'], [1280, 'light'], [1440, 'dark'], [1920, 'light'], [1920, 'dark']];
const groups = { guest, register, customer, merchant, images, orderImages, admin, faults, layout: () => Promise.all([0, 1].map(async lane => { for (const [width, theme] of matrix.filter((_, i) => i % 2 === lane)) await layout(width, theme); })) };
const chosen = process.env.LIVE_GROUPS ? process.env.LIVE_GROUPS.split(',') : [...Object.keys(groups), 'previews'];
let failed = 0;
try {
  for (const role of ['customer', 'merchant', 'admin']) {
    const page = await open();
    await page.visit('/login');
    await page.locator('input[name=email]').fill(email(role)); await page.locator('input[name=password]').fill(password);
    await page.locator('.auth-submit').click(); await page.waitForURL(url => url.pathname !== '/login');
    tokens[role] = await page.evaluate(() => sessionStorage.getItem('matjari-token'));
    assert.ok(tokens[role]); await page.context().close();
  }
  pass('sign-in form for the three roles');
  // Layout reads only; the workflows use separate records, so groups can overlap.
  const queue = chosen.filter(name => name !== 'previews');
  await Promise.all([1, 2, 3].map(async () => {
    while (queue.length) {
      const name = queue.shift();
      try { await groups[name](); } catch (error) { failed++; console.error(`FAIL ${name}: ${error.stack}`); }
    }
  }));
  const last = [...(chosen.includes('previews') ? [previews] : []), ...(['register', 'customer', 'merchant', 'admin'].every(name => chosen.includes(name)) ? [audit] : []), ...(chosen.includes('customer') ? [signOut] : [])];
  for (const check of last) try { await check(); } catch (error) { failed++; console.error(`FAIL ${check.name}: ${error.stack}`); }
} finally { await browser.close(); }
console.log(`${passed} live checks passed, ${failed} groups failed`);
process.exitCode = failed ? 1 : 0;
