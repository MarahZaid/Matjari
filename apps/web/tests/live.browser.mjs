// Browser check of the connected site (API mode). It creates and changes records.
// Run it only against a disposable database: both addresses must be loopback and
// LIVE_DISPOSABLE=yes must be set. LIVE_GROUPS=guest,admin limits the run.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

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
  await page.visit('/sell'); await page.getByText('Applying online is not available yet.').waitFor();
  pass('guest: protected pages ask for sign-in; missing pages say so; /sell states what is unavailable');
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

  await page.getByRole('link', { name: 'Continue to checkout' }).click();
  await page.waitForURL('**/checkout');
  await page.waitForFunction(() => document.querySelector('form.customer-checkout select')?.value);
  await page.button('Place order').click();
  await page.waitForURL('**/checkout/confirmation/**');
  await page.heading('Thank you, your order is placed');
  assert.equal(await number(), 0);
  await page.visit('/account/orders');
  const label = await page.locator('.order-row').first().getAttribute('aria-label');
  await page.locator('.order-row').first().click();
  const id = label.match(/\d+/)[0];
  await page.heading(`Order #${id}`);
  await page.button('Cancel order').click();
  const dialog = page.getByRole('dialog');
  await page.button('Keep order', dialog).click(); await dialog.waitFor({ state: 'detached' });
  await page.button('Cancel order').click(); await page.button('Cancel order', page.getByRole('dialog')).click();
  await page.getByText('Your order was cancelled.').waitFor();
  assert.equal(await page.button('Cancel order').count(), 0);
  pass('customer: checkout, confirmation, order history and cancellation');

  await page.visit('/account');
  await page.getByLabel('Phone number').fill('0599000111'); await page.button('Save phone').click();
  await page.getByRole('status').filter({ hasText: /saved|updated/i }).first().waitFor();
  await page.visit('/account/orders/99999999'); await page.getByText('Order not found').waitFor();
  await page.visit('/seller/dashboard'); await page.heading('Access denied');
  await page.visit('/');
  await page.getByLabel('Account menu').click(); await page.button('Sign out').click();
  await page.heading('Sign in to Matjari');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('matjari-token')), null);
  await page.goto(`${web}/account`); await page.waitForURL(/\/login/);
  pass('customer: profile, foreign order hidden, sign-out ends access');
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
  await page.getByText(/not (connected|available)/i).first().waitFor();
  pass('merchant: sales page states that its endpoint is missing');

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
  await page.visit('/admin/monitoring'); await page.getByText('API is responding').waitFor(); await page.getByText('Metrics and alerts are not connected yet').waitFor();
  pass('admin: audit log, live health and an honest pending state for metrics');
  await finish(page);
}

async function faults() {
  const page = await open();
  let broken = true;
  await page.route('**/api/products?*', route => broken ? route.fulfill({ status: 503, headers: cors, json: { message: 'Unavailable' } }) : route.continue());
  await page.route('**/media/*', route => route.fulfill({ status: 404, headers: cors, body: '' }));
  await page.visit('/products');
  await page.getByText('Unable to load the latest data.').waitFor();
  broken = false; await page.button('Retry').click();
  await page.locator('.product-card').first().waitFor();
  await page.waitForFunction(() => document.querySelector('.product-card .image-fallback'));
  assert.equal(await page.locator('.product-card img').evaluateAll(list => list.filter(img => img.complete && !img.naturalWidth).length), 0);
  await finish(page);
  const signed = await open({ role: 'customer' });
  await signed.route('**/api/auth/me', route => route.fulfill({ status: 401, headers: cors, json: { message: 'Expired' } }));
  await signed.goto(`${web}/account/orders`); await signed.waitForURL(/\/login\?next=/);
  await finish(signed);
  const slow = await open({ role: 'admin' });
  await slow.route('**/api/admin/overview', async route => { await sleep(700); await route.fulfill({ status: 500, headers: cors, json: { message: 'Failed' } }); });
  await slow.goto(`${web}/admin/dashboard`); await slow.getByRole('status').first().waitFor(); await slow.getByRole('alert').first().waitFor();
  await finish(slow);
  // The pages for contracts that the API does not have yet must read their documented answers.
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
  pass('faults: failed request with retry, missing images, expired session, loading then error, outdated page files, documented sales and monitoring answers');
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
      await page.visit(target); await page.waitForLoadState('networkidle');
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(wide <= 0, `${role} ${target} overflows by ${wide}px at ${width}px`);
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
      assert.match(await page.title(), /\| Matjari$/);
      const repeated = page.calls.filter((entry, i) => page.calls.indexOf(entry) !== i && !/health/.test(entry));
      assert.deepEqual(repeated, [], `${target} repeats requests`);
      assert.ok(!page.calls.includes('/api/stores'), `${target} downloads the whole store list`);
    }
    await finish(page);
  }
  pass(`layout ${width}px ${theme}: 26 pages, no overflow, no repeated requests`);
}

const matrix = [[320, 'light'], [390, 'dark'], [768, 'light'], [1024, 'dark'], [1280, 'light'], [1440, 'dark'], [1920, 'light'], [1920, 'dark']];
const groups = { guest, register, customer, merchant, images, admin, faults, layout: () => Promise.all([0, 1].map(async lane => { for (const [width, theme] of matrix.filter((_, i) => i % 2 === lane)) await layout(width, theme); })) };
const chosen = process.env.LIVE_GROUPS ? process.env.LIVE_GROUPS.split(',') : Object.keys(groups);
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
  const queue = [...chosen];
  await Promise.all([1, 2, 3].map(async () => {
    while (queue.length) {
      const name = queue.shift();
      try { await groups[name](); } catch (error) { failed++; console.error(`FAIL ${name}: ${error.stack}`); }
    }
  }));
} finally { await browser.close(); }
console.log(`${passed} live checks passed, ${failed} groups failed`);
process.exitCode = failed ? 1 : 0;
