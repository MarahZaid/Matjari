import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { defaultRange, loadAnalytics, rangeError } from '../src/admin/analytics.js';

const range = { from: '2024-02-28', to: '2024-03-01' };

test('default includes 30 calendar days of the user across a year boundary', () => {
  assert.deepEqual(defaultRange(new Date(2025, 0, 5, 0, 1).getTime()), {
    from: '2024-12-07', to: '2025-01-05'
  });
});

test('accepts 1 through 90 inclusive days and blocks invalid requests before fetch', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected request'));
  assert.equal(rangeError({ from: '2024-02-29', to: '2024-02-29' }), '');
  assert.equal(rangeError({ from: '2024-01-01', to: '2024-03-30' }), '');
  for (const [from, to] of [['2024-01-01','2024-03-31'], ['2023-02-29','2023-03-01'],
    ['2025-02-01','2025-01-01'], ['', range.to], [range.from, '']]) {
    await assert.rejects(loadAnalytics({ from, to }, 'test', new AbortController().signal, () => {}), /Choose|start date/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('all three requests share explicit dates and bearer credentials, with isolated failures', async t => {
  const controller = new AbortController();
  const urls = [];
  const results = {};
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    urls.push(url);
    assert.equal(options.headers.Authorization, 'Bearer test');
    assert.equal(options.signal, controller.signal);
    assert.equal(options.method ?? 'GET', 'GET');
    return Response.json({ ok: true }, { status: url.includes('/events?') ? 503 : 200 });
  });
  await loadAnalytics(range, 'test', controller.signal, (name, result) => { results[name] = result; });
  assert.deepEqual(urls, ['overview', 'events', 'trends'].map(name =>
    `/api/admin/analytics/${name}?from=2024-02-28&to=2024-03-01`));
  assert.equal(results.events.error.status, 503);
  assert.deepEqual(results.overview.data, { ok: true });
  assert.deepEqual(results.trends.data, { ok: true });
});

test('late results from a cancelled range are ignored even if fetch resolves', async t => {
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const received = t.mock.fn();
  const pending = loadAnalytics(range, 'test', controller.signal, received);
  controller.abort();
  await pending;
  assert.equal(received.mock.callCount(), 0);
});

test('analytics rendering', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false, envDir: false, server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true }
  });
  t.after(() => vite.close());
  const { AnalyticsResults } = await vite.ssrLoadModule('/src/admin/ApiAnalytics.jsx');
  const render = results => renderToStaticMarkup(createElement(AnalyticsResults, { results }));
  const overview = { data: {
    totalCustomers: 7, totalOrders: 4, ordersByStatus: [{ status: 'delivered', count: 4 }],
    salesByCurrency: [{ currency: 'USD', totalSales: '9007199254740993.01' }, { currency: 'ILS', totalSales: '12.00' }]
  } };
  const events = { data: { totalEvents: 5, eventsByType: [{ eventType: 'product_view', count: 5 }] } };
  const trends = { data: { dailyEvents: [
    { date: range.from, count: 2 }, { date: '2024-02-29', count: 0 }, { date: range.to, count: 3 }
  ] } };
  await t.test('renders counts, original decimals, currencies and zero-filled daily activity', () => {
    const html = render({ overview, events, trends });
    for (const text of ['New customers', '>7<', 'Total orders', '>4<', 'delivered', 'Total events', '>5<',
      'product view', 'USD', '9007199254740993.01', 'ILS', '12.00', 'not confirmed payments',
      '<polyline points="0,50 300,150 600,0"', '2024-02-29</dt><dd>0']) assert.ok(html.includes(text), text);
    assert.doesNotMatch(html, /Loading|Retry/);
  });
  await t.test('distinguishes empty data from missing data', () => {
    const html = render({
      overview: { data: { totalCustomers: 0, totalOrders: 0, ordersByStatus: [], salesByCurrency: [] } },
      events: { data: { totalEvents: 0, eventsByType: [] } },
      trends: { data: { dailyEvents: [{ date: range.to, count: 0 }] } }
    });
    assert.match(html, /No events recorded/);
    assert.match(html, /No non-cancelled orders/);
    assert.doesNotMatch(html, /activity-chart|Retry|Loading/);
  });
  await t.test('shows loading, retry and successful panels independently', () => {
    assert.match(render({}), /role="status"/);
    const failed = { error: new Error('offline') };
    const partial = render({ overview, trends, events: failed });
    assert.match(partial, /Could not load Event types/);
    assert.match(partial, /9007199254740993.01/);
    assert.match(partial, /Retry/);
    assert.match(render({ overview: failed, events: failed, trends: failed }), /Retry/);
  });
  await t.test('hides all panels on authorization errors', () => {
    for (const status of [401, 403]) {
      const html = render({ overview, events, trends: { error: { status } } });
      assert.match(html, status === 401 ? /Sign in again/ : /Access denied/);
      assert.doesNotMatch(html, /Sales by currency|product view/);
    }
  });
});
