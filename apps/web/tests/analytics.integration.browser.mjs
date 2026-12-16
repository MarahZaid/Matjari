// Browser side of the disposable test. Importing this module never starts a browser.
import assert from 'node:assert/strict';
import { access, constants, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const prefix = '/dashboard-test/api';
const analytics = prefix + '/admin/analytics/';
const sections = ['overview', 'events', 'trends'];
const first = '2026-02-01', last = '2026-02-05';
const day = 86400000;
const date = ms => new Date(ms).toISOString().slice(0, 10);
const launch = { headless: true, chromiumSandbox: true, timeout: 15000,
  handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
  args: ['--disable-background-networking', '--disable-component-update', '--no-proxy-server'] };

export async function prepareBrowser() {
  assert(!process.env.DEBUG && !process.env.PWDEBUG && !process.env.NODE_DEBUG,
    'Disable debug logging before the private dashboard run');
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
    await access(chromium.executablePath(), constants.X_OK);
    const probe = await chromium.launch(launch);
    await probe.close();
  } catch {
    throw Error('Dashboard preflight requires Playwright and its sandboxed Linux Chromium. No MySQL started.');
  }
  const { build } = await import('vite');
  const { default: react } = await import('@vitejs/plugin-react');
  const bundle = await build({
    root, configFile: false, envDir: false, envPrefix: 'DASHBOARD_UNUSED_', publicDir: false,
    logLevel: 'silent', define: { 'import.meta.env.VITE_API_URL': JSON.stringify('/dashboard-test') },
    plugins: [react(), {
      name: 'offline-fonts', enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/src/index.css')) return code.replace(/^@import url\("https:\/\/fonts\.googleapis\.com[^"]+"\);/m, '');
      }
    }],
    build: { write: false, emptyOutDir: false, sourcemap: false }
  });
  const assets = new Map();
  const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml',
    png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', woff2: 'font/woff2' };
  for (const { output } of [bundle].flat()) {
    for (const file of output) {
      const type = types[file.fileName.split('.').at(-1)];
      if (type) assets.set('/' + file.fileName, { type, body: file.code ?? file.source });
    }
  }
  for (const file of ['favicon.svg', 'icons.svg']) {
    assets.set('/' + file, { type: types.svg, body: await readFile(resolve(root, 'public', file)) });
  }
  assert(assets.has('/index.html'));
  for (const path of ['/admin/analytics', '/login', '/products']) assets.set(path, assets.get('/index.html'));
  return { chromium, assets };
}

// Expected observations are independent of the application's response data.
export function expected(from, to) {
  const includes = value => from <= value && value <= to;
  const begin = includes(first), end = includes(last), mid = includes('2026-02-03');
  const statuses = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled']
    .filter(status => ['confirmed', 'shipped'].includes(status) ? end : begin);
  const salesByCurrency = [];
  if (end) salesByCurrency.push({ currency: 'ILS', totalSales: '250.75' });
  if (begin) salesByCurrency.push({ currency: 'USD', totalSales: '125.50' });
  const counts = [2, 0, 3, 0, 1];
  const dailyEvents = [];
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += day) {
    dailyEvents.push({ date: date(ms), count: counts[(ms - Date.parse(first)) / day] ?? 0 });
  }
  const totalEvents = dailyEvents.reduce((n, row) => n + row.count, 0);
  const eventsByType = [
    { eventType: 'add_to_cart', count: Number(begin) + Number(mid) },
    { eventType: 'product_view', count: Number(begin) + 2 * Number(mid) },
    { eventType: 'purchase', count: Number(end) }
  ].filter(row => row.count);
  return {
    overview: { totalCustomers: Number(begin), totalOrders: statuses.length,
      ordersByStatus: statuses.map(status => ({ status, count: 1 })), salesByCurrency },
    events: { totalEvents, eventsByType }, trends: { from, to, totalEvents, dailyEvents }
  };
}

export function stats(samples) {
  assert(samples.length === 10 && samples.every(n => Number.isFinite(n) && n >= 0));
  const sorted = [...samples].sort((a, b) => a - b);
  return { samples, min: sorted[0], median: (sorted[4] + sorted[5]) / 2, max: sorted[9], p95: sorted[9] };
}

export function safeError(message) {
  const code = /^Failed to load resource: the server responded with a status of (401|403|503)\b/.exec(message)?.[1];
  return code ? 'expected HTTP ' + code : 'unexpected browser error';
}

async function checkDom(panel, data) {
  await panel.getByText('Sales by currency', { exact: true }).waitFor();
  await panel.getByRole('status').waitFor({ state: 'hidden' });
  const { overview, events, trends } = data;
  const values = [overview.totalCustomers, overview.totalOrders, events.totalEvents].map(String);
  assert.deepEqual(await panel.locator('.seller-stat strong').allTextContents(), values);
  const pairs = await panel.locator('section dl').evaluateAll(lists => lists
    .filter(list => !list.closest('details')).flatMap(list => [...list.children].map(row =>
      [row.querySelector('dt').textContent, row.querySelector('dd').textContent])));
  assert.deepEqual(pairs, overview.salesByCurrency.map(row => [row.currency, row.totalSales]));
  await panel.getByText('Non-cancelled order amounts, not confirmed payments.', { exact: true }).waitFor();
  const bars = await panel.locator('.admin-bars > div').evaluateAll(rows =>
    rows.map(row => [row.querySelector('span').textContent, row.querySelector('strong').textContent]));
  assert.deepEqual(bars, [...overview.ordersByStatus, ...events.eventsByType].map(row =>
    [(row.status ?? row.eventType).replaceAll('_', ' '), String(row.count)]));
  if (events.totalEvents) {
    await panel.getByRole('img').waitFor();
    const points = await panel.locator('details dl > div').evaluateAll(rows =>
      rows.map(row => [row.querySelector('dt').textContent, row.querySelector('dd').textContent]));
    assert.deepEqual(points, trends.dailyEvents.map(row => [row.date, String(row.count)]));
  } else {
    await panel.getByText('No events recorded for these dates.').waitFor();
  }
  if (!overview.salesByCurrency.length) await panel.getByText('No non-cancelled orders in this period.').waitFor();
}

export function isLoginURL(url, origin) {
  return url.origin === origin && url.pathname === '/login' && !url.username && !url.password;
}

export async function verifyLogout(page, origin, progress) {
  progress('B16 account menu click');
  await page.getByLabel('Account menu').click();
  progress('B16 sign-out click');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();

  async function checkLogin(navigation) {
    const expectedPathname = '/login';
    progress(navigation, { expectedPathname });
    try {
      await page.waitForURL(url => isLoginURL(url, origin));
    } catch (error) {
      progress(navigation, { expectedPathname, observedPathname: new URL(page.url()).pathname });
      throw error;
    }
    progress('B16 login form');
    await page.locator('form.auth-form input[name=email]').waitFor({ state: 'visible' });
    await page.locator('form.auth-form input[name=password]').waitFor({ state: 'visible' });
    const current = new URL(page.url());
    progress(navigation, { expectedPathname, observedPathname: current.pathname });
    assert(isLoginURL(current, origin));
    progress('B16 session clearing');
    const tokenPresent = await page.evaluate(() => sessionStorage.getItem('matjari-token') !== null);
    progress('B16 session clearing', { tokenPresent });
    assert.equal(tokenPresent, false);
    progress('B16 dashboard absent');
    assert.equal(await page.locator('.api-analytics').count(), 0);
  }

  await checkLogin('B16 login navigation');
  progress('B16 direct navigation');
  await page.goto(origin + '/admin/analytics');
  await checkLogin('B16 protected redirect');
}

export async function authorizationProbe(page, status, progress) {
  assert(status === 401 || status === 403);
  const scenario = status === 401 ? 'B13' : 'B14';
  progress(scenario + ' session state');
  const tokenPresent = await page.evaluate(() => sessionStorage.getItem('matjari-token') !== null);
  progress(scenario + ' session state', { tokenPresent });
  assert.equal(tokenPresent, status === 403);
  const expectedStatuses = [status, status, status];
  progress(scenario + ' API responses', { tokenPresent, expectedStatuses });
  const observedStatuses = await page.evaluate(async ({ paths, authenticated }) => {
    const token = sessionStorage.getItem('matjari-token');
    if ((token !== null) !== authenticated) throw Error('Session changed');
    return Promise.all(paths.map(async path => (await fetch(path, {
      headers: authenticated ? { Authorization: 'Bearer ' + token } : {}
    })).status));
  }, { paths: sections.map(s => analytics + s), authenticated: status === 403 });
  progress(scenario + ' API responses', { tokenPresent, expectedStatuses, observedStatuses });
  assert.deepEqual(observedStatuses, expectedStatuses);
}

export async function exerciseDashboard(chromium, origin, nonce, accounts, signal, progress = () => {}) {
  assert(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin));
  signal.throwIfAborted();
  const browser = await chromium.launch(launch);
  const abort = () => { void browser.close().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  const screenshots = new Map(), checks = [], requests = [], browserErrors = [];
  const samples = Object.fromEntries(sections.map(key => [key, []]));
  let gate, inject = false;
  try {
    signal.throwIfAborted();
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false,
      locale: 'en-US', viewport: { width: 1360, height: 950 } });
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        browserErrors.push('blocked external request');
        return route.abort();
      }
      if (url.pathname === analytics + 'events') {
        if (gate) await gate.promise;
        if (inject) {
          inject = false;
          return route.fulfill({ status: 503, json: { error: 'Controlled test failure' } });
        }
      }
      return route.continue({ headers: { ...route.request().headers(), 'x-dashboard-run': nonce } });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', () => browserErrors.push('uncaught page error'));
    page.on('console', msg => { if (msg.type() === 'error') browserErrors.push(safeError(msg.text())); });
    const panel = page.locator('.api-analytics');
    const fromField = panel.getByLabel('From'), through = panel.getByLabel('Through');
    const apply = panel.getByRole('button', { name: 'Apply' });
    async function screenshot(name) {
      assert.equal(new URL(page.url()).pathname, '/admin/analytics');
      assert.equal(await panel.locator('input[type=password],input[type=email]').count(), 0);
      screenshots.set('dashboard-' + name + '.png', await panel.screenshot({ animations: 'disabled' }));
    }
    async function login(account, next) {
      await page.goto(origin + '/login?next=' + encodeURIComponent(next));
      await page.locator('input[name=email]').fill(account.email);
      await page.locator('input[name=password]').fill(account.password);
      const [login, me] = await Promise.all([
        page.waitForResponse(origin + prefix + '/auth/login'),
        page.waitForResponse(origin + prefix + '/auth/me'),
        page.locator('button.auth-submit').click()
      ]);
      assert.equal(login.status(), 200);
      assert.equal(me.status(), 200);
      await page.waitForURL(origin + next);
    }
    async function range(from, to) {
      await fromField.fill(from);
      await through.fill(to);
    }
    async function batch(trigger, from, to, phase) {
      progress(phase);
      const replies = await Promise.all([...sections.map(key =>
        page.waitForResponse(res => new URL(res.url()).pathname === analytics + key)), trigger()]);
      if (!from) {
        const url = new URL(replies[0].url());
        from = url.searchParams.get('from');
        to = url.searchParams.get('to');
        assert.equal(Date.parse(to) - Date.parse(from), 29 * day);
        assert.equal(to, date(Date.now()));
      }
      const data = expected(from, to);
      for (const [index, key] of sections.entries()) {
        const res = replies[index];
        assert.equal(new URL(res.url()).search, '?from=' + from + '&to=' + to);
        const injected = phase === 'partial' && key === 'events';
        assert.equal(res.status(), injected ? 503 : 200);
        assert(!(await res.finished()));
        const elapsedMs = res.request().timing().responseEnd;
        requests.push({ key, from, to, phase, injected, status: res.status(), elapsedMs });
        if (!injected) assert.deepEqual(await res.json(), data[key]);
        if (phase === 'sample') samples[key].push(elapsedMs);
      }
      if (phase === 'partial') {
        await panel.getByText('Could not load Event types.').waitFor();
        await panel.getByText('125.50').waitFor();
        await panel.getByRole('img').waitFor();
      } else await checkDom(panel, data);
    }

    await batch(() => login(accounts[0], '/admin/analytics'), null, null, 'default');
    checks.push('B01', 'B02', 'B03');
    await range(first, last);
    gate = Promise.withResolvers();
    await batch(async () => {
      await apply.click();
      await panel.getByRole('status').waitFor();
      await screenshot('loading');
      gate.resolve();
      gate = undefined;
    }, first, last, 'loading');
    checks.push('B11');
    await batch(() => apply.click(), first, last, 'filtered');
    await screenshot('filtered');
    checks.push('B04', 'B05', 'B06');
    for (const [name, width] of [['desktop', 1360], ['mobile', 375]]) {
      await page.setViewportSize({ width, height: 900 });
      assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await screenshot(name);
    }
    await page.setViewportSize({ width: 1360, height: 950 });
    checks.push('B15');
    await range(last, last);
    await batch(() => apply.click(), last, last, 'single');
    checks.push('B07');
    await range('2026-02-06', '2026-02-06');
    await batch(() => apply.click(), '2026-02-06', '2026-02-06', 'empty');
    await screenshot('empty');
    checks.push('B08');
    await range('2026-01-01', '2026-03-31');
    await batch(() => apply.click(), '2026-01-01', '2026-03-31', 'maximum');
    checks.push('B09');
    for (const dates of [['2026-01-01', '2026-04-01'], [last, first]]) {
      await range(...dates);
      await panel.getByRole('alert').waitFor();
      assert(await apply.isDisabled());
    }
    checks.push('B10');
    await range(first, last);
    inject = true;
    await batch(() => apply.click(), first, last, 'partial');
    await screenshot('partial-error');
    await batch(() => panel.getByRole('button', { name: 'Retry' }).click(), first, last, 'retry');
    await screenshot('recovered');
    checks.push('B12');
    await batch(() => apply.click(), first, last, 'warmup');
    for (let i = 0; i < 10; i++) await batch(() => apply.click(), first, last, 'sample');

    await verifyLogout(page, origin, progress);
    checks.push('B16');
    await authorizationProbe(page, 401, progress);
    checks.push('B13');
    progress('B14 customer authorization');
    await login(accounts[1], '/products');
    await page.goto(origin + '/admin/analytics');
    await page.getByRole('heading', { name: 'Access denied' }).waitFor();
    assert.equal(await panel.count(), 0);
    await authorizationProbe(page, 403, progress);
    checks.push('B14');
    progress('browser checks');
    signal.throwIfAborted();
    assert(browserErrors.every(error => error.startsWith('expected HTTP ')));
    assert.equal(new Set(checks).size, 16);
    assert.equal(screenshots.size, 7);
    return { checks: checks.sort(), screenshots, browserErrors, requests, version: browser.version(),
      expected: expected(first, last), timingMs: Object.fromEntries(sections.map(key => [key, stats(samples[key])])) };
  } finally {
    gate?.resolve();
    signal.removeEventListener('abort', abort);
    await browser.close();
  }
}
