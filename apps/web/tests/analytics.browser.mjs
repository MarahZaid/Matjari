// Run from apps/web with Playwright and Chromium available. No API server is needed.
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { existsSync } from 'node:fs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const executablePath = process.env.CHROME_PATH ||
  (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
const browser = await chromium.launch({ executablePath, headless: true });

async function checkDashboard(apiMode) {
  const server = await createServer({
    envDir: false,
    define: { 'import.meta.env.VITE_API_URL': JSON.stringify(apiMode ? '/mock' : '') },
    server: { host: '127.0.0.1', port: 0, hmr: false, ws: false }
  });
  const page = await browser.newPage({ viewport: { width: 1360, height: 950 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(15000);
  const requests = [];
  let failure = 503;
  const loading = Promise.withResolvers();
  try {
    await server.listen();
    const base = server.resolvedUrls.local[0];
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== new URL(base).origin) return route.abort();
      if (!url.pathname.startsWith('/mock/api/')) {
        if (['fetch', 'xhr'].includes(request.resourceType())) return route.abort();
        return route.continue();
      }
      const path = url.pathname.slice('/mock/api'.length);
      if (path === '/stores') return route.fulfill({ json: { stores: [] } });
      if (path === '/auth/me') return route.fulfill({ json: {
        user: { id: '1', fullName: 'Test Admin', platformRole: 'platform_admin' }, memberships: []
      } });
      if (!path.startsWith('/admin/analytics/')) return route.abort();
      requests.push({ path, search: url.search, auth: request.headers().authorization });
      await loading.promise;
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      const empty = from === to;
      if (path.endsWith('/events') && failure) return route.fulfill({ status: failure, json: { error: 'Unavailable' } });
      const responses = {
        overview: { totalCustomers: empty ? 0 : 17, totalOrders: empty ? 0 : 2,
          ordersByStatus: empty ? [] : [{ status: 'pending', count: 2 }],
          salesByCurrency: empty ? [] : [{ currency: 'ILS', totalSales: '9007199254740993.01' }] },
        events: { totalEvents: empty ? 0 : 3, eventsByType: empty ? [] : [{ eventType: 'cart_view', count: 3 }] },
        trends: { from, to, totalEvents: empty ? 0 : 3, dailyEvents: empty
          ? [{ date: from, count: 0 }] : [{ date: from, count: 0 }, { date: to, count: 3 }] }
      };
      return route.fulfill({ json: responses[path.split('/').at(-1)] });
    });

    if (!apiMode) {
      await page.goto(base + 'login');
      await page.getByLabel('Choose a demo account').selectOption('platform-admin');
      await page.getByRole('button', { name: 'Sign in to demo', exact: true }).click();
      await page.waitForURL(url => url.pathname !== '/login');
      await page.goto(base + 'admin/analytics');
      await page.getByText('Sales by original currency').waitFor();
      assert.equal(await page.locator('.api-analytics').count(), 0);
      assert.deepEqual(requests, []);
    } else {
      await page.addInitScript(() => sessionStorage.setItem('matjari-token', 'mock-admin'));
      await page.goto(base + 'admin/analytics', { waitUntil: 'domcontentloaded' });
      const dashboard = page.locator('.api-analytics');
      await dashboard.getByRole('status').waitFor();
      loading.resolve();
      await dashboard.getByText('9007199254740993.01').waitFor();
      await dashboard.getByRole('img').waitFor();
      const retry = dashboard.getByRole('button', { name: 'Retry' });
      await retry.waitFor();
      failure = 0;
      await retry.click();
      await dashboard.getByText('cart view').waitFor();
      await dashboard.getByText('pending').waitFor();
      for (const width of [1360, 375]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await dashboard.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      }
      const from = dashboard.getByLabel('From');
      const through = dashboard.getByLabel('Through');
      const apply = dashboard.getByRole('button', { name: 'Apply' });
      await from.fill('2024-01-01');
      await through.fill('2024-03-31');
      assert.ok(await apply.isDisabled());
      await through.fill('2024-01-01');
      await apply.click();
      await dashboard.getByText('No events recorded for these dates.').waitFor();
      await dashboard.getByText('No non-cancelled orders in this period.').waitFor();
      const filtered = requests.filter(r => r.search === '?from=2024-01-01&to=2024-01-01');
      assert.deepEqual([...new Set(filtered.map(r => r.path))].sort(),
        ['/admin/analytics/events', '/admin/analytics/overview', '/admin/analytics/trends']);
      assert.ok(requests.every(r => r.auth === 'Bearer mock-admin'));
      failure = 403;
      await dashboard.getByRole('button', { name: 'Reset to 30 days' }).click();
      await dashboard.getByText(/Access denied/).waitFor();
      assert.equal(await dashboard.getByText('Sales by currency').count(), 0);
    }
    assert.deepEqual(errors, []);
  } finally {
    loading.resolve();
    await page.close();
    await server.close();
  }
}

try {
  await checkDashboard(true);
  await checkDashboard(false);
  console.log('PASS: API and demo analytics dashboards');
} finally {
  await browser.close();
}
