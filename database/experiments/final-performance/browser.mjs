// What a visitor waits for: a production build of the website in Chrome, on a disposable database (see target.mjs).
//   PERF_DB_SOCKET=… PERF_AUTHORIZATION=… PLAYWRIGHT_MODULE=<…/playwright-core/index.mjs> node browser.mjs --label=<name> --out=<folder>
//     [--samples=20] [--devices=desktop,mobile] [--pages=home,store,…] [--tree=<folder with apps/api and apps/web of another commit>]
// The time ends in the first frame in which the content that the page is for is on it, for example the products and not their grey
// placeholders. It is taken inside the page. "First visit" starts with an empty browser cache, "repeat visit" follows in the same browser.
// The phone is a small touch screen with a processor slowed down four times. Chrome, API and MySQL share one computer: the network is not measured.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { choose } from './api.mjs';
import { fillCart, setStock } from '../t01-t05/fixtures.mjs';
import { context, options, reserve, root } from './run.mjs';
import { recorded, serve } from './record.mjs';
import { summary, verdict } from './stats.mjs';
import { closeTarget, openTarget } from './target.mjs';

const require = createRequire(join(root, 'apps/api/package.json')), devices = { desktop: { viewport: { width: 1366, height: 768 }, slower: 1 }, mobile: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, slower: 4 } };
// ready() runs in the page, once in every frame.
const products = () => document.querySelectorAll('.product-card .product-name').length > 0, title = text => `[...document.querySelectorAll('h1,h2')].some(h => h.textContent.trim() === ${JSON.stringify(text)})`;
const pages = p => ({
  home: { name: 'Home page', path: '/', targetMs: 1000, ready: products },
  store: { name: 'Store page, large store', path: `/stores/${p.stores.large.slug}`, targetMs: 1000, ready: () => Boolean(document.querySelector('.public-store-identity h1')) && document.querySelectorAll('.product-card .product-name').length > 0 },
  product: { name: 'Product page', path: `/products/${p.product}`, targetMs: 1000, ready: () => Boolean(document.querySelector('h1[dir=auto]')) },
  search: { name: 'Search, common word', path: `/products?search=${encodeURIComponent(p.search.common)}`, targetMs: 2000, ready: products },
  overview: { name: 'Merchant overview, large store', path: '/seller/dashboard', user: p.stores.large.owner, targetMs: 2000, ready: () => document.querySelectorAll('.short-key tbody tr').length > 0 && !document.body.textContent.includes('…') },
  sales: { name: 'Merchant sales, large store, 30 days', path: '/seller/sales', user: p.stores.large.owner, targetMs: 2000, ready: `() => ${title('Best-selling products')}` },
  analytics: { name: 'Admin analytics, 30 days', path: '/admin/analytics', user: p.admin, targetMs: 2000, ready: `() => ${title('Sales by currency')} && ${title('Daily activity')} && ${title('Events by type')}` },
  checkout: { name: 'Checkout: from the press to the confirmation', path: '/checkout', targetMs: 1000, press: true, ready: `() => ${title('Thank you, your order is placed')}` },
});
async function main() {
  const o = options(process.argv.slice(2), { label: '', out: '', samples: 20, devices: 'desktop,mobile', pages: '', connections: 10, tree: root }), target = await openTarget(process.env, { connections: o.connections }); let browser, server, folder;
  try {
    const wantedDevices = o.devices.split(','); assert(wantedDevices.every(d => devices[d]), 'Devices: desktop, mobile');
    const save = reserve(o.out, `browser-${o.label}`), about = await context(target), chosen = await choose(target.admin), all = pages(chosen), wanted = o.pages ? o.pages.split(',') : Object.keys(all); assert(wanted.every(x => all[x]), `Pages: ${Object.keys(all).join(', ')}`);
    folder = await mkdtemp(join(tmpdir(), 'matjari-final-performance-'));
    for (const name of Object.keys(process.env)) if (name.startsWith('VITE_')) delete process.env[name]; Object.assign(process.env, { VITE_API_URL: '/', VITE_MERCHANT_SIGNUP: '1' });
    const { build } = await import(pathToFileURL(createRequire(join(o.tree, 'apps/web/package.json')).resolve('vite')));
    await build({ root: join(o.tree, 'apps/web'), envDir: false, logLevel: 'error', build: { outDir: join(folder, 'dist'), emptyOutDir: true } });
    // The API with visits recorded, and behind it the website exactly as the shared deployment serves it, with the same caching.
    const secret = `${randomUUID()}${randomUUID()}`, db = recorded(target.api), jwt = require('jsonwebtoken'), express = require('express'), { createApp } = await import(pathToFileURL(join(o.tree, 'apps/api/src/app.js'))), { createSharedApp } = await import(pathToFileURL(join(o.tree, 'apps/api/scripts/shared-api.mjs')));
    server = await serve(express().use(createApp({ db, jwtSecret: secret, publicEventsEnabled: true, logError: () => {} })).use(createSharedApp({ db, jwtSecret: secret, webRoot: join(folder, 'dist') })));
    const playwright = await import(process.env.PLAYWRIGHT_MODULE || 'playwright'), { chromium } = playwright.chromium ? playwright : playwright.default; browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
    const [[shopper]] = await target.admin.query("SELECT CAST(c.id AS CHAR) AS customerId, CAST(c.user_id AS CHAR) AS userId FROM customers c JOIN users u ON u.id=c.user_id AND u.status='active' JOIN customer_addresses a ON a.customer_id=c.id ORDER BY c.id LIMIT 1");
    const [basket] = await target.admin.query("SELECT CAST(MIN(p.id) AS CHAR) AS id FROM products p JOIN stores s ON s.id=p.store_id AND s.status='active' JOIN tenants t ON t.id=s.tenant_id AND t.status='active' JOIN inventory i ON i.product_id=p.id WHERE p.active=1 GROUP BY p.store_id ORDER BY p.store_id LIMIT 3"); for (const b of basket) await setStock(target.admin, b.id, 100000);
    const results = [];
    // Dates in the browser are moved to the last day of the data, so that the last 30 days are not empty.
    const shift = Date.parse(`${chosen.to}T12:00:00Z`) - Date.now(), workspace = { tenantId: chosen.stores.large.tenant, stores: { [chosen.stores.large.tenant]: chosen.stores.large.store } };
    for (const device of wantedDevices) for (const key of wanted) {
      const p = all[key], { slower, ...screen } = devices[device], user = p.press ? shopper.userId : p.user, first = [], repeat = [], failures = {}; let failed = 0;
      const look = async (page, seen) => {
        if (p.press) await fillCart(target.admin, shopper, basket.map(b => [b.id, 1]));
        seen.requests = 0; seen.api = 0; seen.bytes = 0; seen.problems = [];
        await page.goto(server.url + p.path, { waitUntil: 'commit' }); if (p.press) { const button = page.locator('.customer-checkout button.button:not([disabled])').last(); await button.waitFor(); await button.click(); }
        await page.waitForFunction(() => window.contentAt !== undefined, null, { timeout: 30000, polling: 50 }); await page.waitForLoadState('networkidle'); await sleep(200);
        if (seen.problems.length) throw new Error(seen.problems[0]);
        const v = await page.evaluate(() => ({ ms: window.contentAt - (window.pressedAt ?? 0), shift: window.shift, firstPaint: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null })); return { ...v, requests: seen.requests, api: seen.api, kiB: Math.round(seen.bytes / 1024) };
      };
      for (let i = 0; i < o.samples; i++) {
        const tab = await browser.newContext(screen);
        try {
          await tab.addInitScript(`(() => { if (location.protocol === 'about:') return; const Real = Date, by = ${p.user ? shift : 0}; if (by) { window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + by); } static now() { return Real.now() + by; } }; }
            ${user ? `sessionStorage.setItem('matjari-token', ${JSON.stringify(jwt.sign({}, secret, { subject: user, expiresIn: '6h' }))});` : ''} ${key === 'overview' || key === 'sales' ? `sessionStorage.setItem('matjari-workspace', ${JSON.stringify(JSON.stringify(workspace))});` : ''}
            window.shift = 0; new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.shift += e.value; }).observe({ type: 'layout-shift', buffered: true });
            ${p.press ? "addEventListener('click', () => { window.pressedAt ??= performance.now(); }, true);" : ''}
            const ready = ${String(p.ready)}; const frame = () => { if (document.body && ready()) window.contentAt = performance.now(); else requestAnimationFrame(frame); }; requestAnimationFrame(frame); })()`);
          const page = await tab.newPage(), seen = { problems: [] }, own = u => u.startsWith(server.url); if (slower > 1) await (await tab.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: slower });
          page.on('request', r => { if (own(r.url())) { seen.requests++; if (new URL(r.url()).pathname.startsWith('/api/')) seen.api++; } }); page.on('pageerror', e => seen.problems.push(`JavaScript error: ${e.message}`));
          // A store or category without its own picture answers 404 for it; that is how the site asks.
          page.on('response', async r => { if (own(r.url()) && r.status() >= 400 && !/\/cover$/.test(new URL(r.url()).pathname)) seen.problems.push(`HTTP ${r.status()} for ${new URL(r.url()).pathname}`); seen.bytes += Number(await r.headerValue('content-length').catch(() => 0) ?? 0); });
          page.on('requestfailed', r => { if (own(r.url()) && r.failure()?.errorText !== 'net::ERR_ABORTED') seen.problems.push(`${r.failure()?.errorText} for ${new URL(r.url()).pathname}`); });
          first.push(await look(page, seen)); if (!p.press) repeat.push(await look(page, seen));
        } catch (e) { failed++; const m = e.message.split('\n')[0]; failures[m] = (failures[m] ?? 0) + 1; } finally { await tab.close(); }
      }
      const times = summary(first.map(v => v.ms)), range = (list, k) => list.length ? { min: Math.min(...list.map(v => v[k])), max: Math.max(...list.map(v => v[k])) } : null;
      const r = { page: key, name: p.name, device, targetMs: p.targetMs, verdict: verdict(p.targetMs, times, failed), firstVisitMs: times, firstPaintMs: p.press ? null : summary(first.map(v => v.firstPaint).filter(Number.isFinite)), repeatVisitMs: p.press ? null : summary(repeat.map(v => v.ms)), requests: range(first, 'requests'), apiRequests: range(first, 'api'), kiBFirst: range(first, 'kiB'), layoutShift: first.length ? Number(Math.max(...first.map(v => v.shift)).toFixed(3)) : null, failed, failures };
      results.push(r); console.log(`${r.verdict.padEnd(15)} ${p.name}, ${device}: first visit median ${times.median} ms, p95 ${times.p95 ?? '-'}, repeat ${r.repeatVisitMs?.median ?? '-'}, requests ${r.requests?.max ?? '-'} (API ${r.apiRequests?.max ?? '-'}), shift ${r.layoutShift}, failed ${failed}`); for (const f of Object.keys(failures)) console.log(`                ${f}`);
    }
    save({ label: o.label, tree: o.tree, ...about, browser: browser.version(), chosen, finishedAt: new Date().toISOString(), results }); const bad = results.filter(r => r.verdict !== 'passed'); console.log(`${results.length - bad.length} of ${results.length} cases passed`); process.exitCode = bad.length ? 1 : 0;
  } finally { await browser?.close(); await server?.close(); if (folder) await rm(folder, { recursive: true, force: true }); await closeTarget(target); }
}
await main();
