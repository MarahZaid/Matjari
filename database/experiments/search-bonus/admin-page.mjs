// Opens the administrator's Monitoring page on the private lab and checks its search section with and without Elasticsearch.
//   PLAYWRIGHT_MODULE=... node database/experiments/search-bonus/admin-page.mjs /path/to/dist-shared [folder]
import { randomUUID } from 'node:crypto';
import { createSharedApp } from '../../../apps/api/scripts/shared-api.mjs';
import { createMonitoring } from '../../../apps/api/src/monitoring.js';
import { createProductSearch } from '../../../apps/api/src/search/service.js';
import { activeIndex, createIndexSync } from '../../../apps/api/src/search/sync.js';
import { indexNames } from '../../../apps/api/src/search/projection.js';
import { jwt, listen, openElastic, openLab } from './lab.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const [webRoot, folder] = process.argv.slice(2), names = indexNames('-lab'), secret = randomUUID() + randomUUID(), db = await openLab(), elastic = openElastic();
const sync = createIndexSync({ db, client: elastic, names }), productSearch = createProductSearch({ client: elastic, secret, names, sync });
const monitoring = createMonitoring({ monitoringDb: db }), server = await listen(createSharedApp({ db, jwtSecret: secret, productSearch, webRoot, monitoring }));
const browser = await chromium.launch({ channel: 'chrome' }); let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${ok ? '' : detail}`); };
try {
  monitoring.start(); productSearch.start();
  for (let i = 0; i < 100 && productSearch.blocked(); i++) await new Promise(resolve => setTimeout(resolve, 100));
  for (const q of ['desk lamp', 'cermic bowl', 'la']) await fetch(`${server.base}/api/products?q=${encodeURIComponent(q)}&sort=relevance`);
  const [{ insertId }] = await db.query("INSERT INTO users (full_name, email, password_hash, platform_role, status) VALUES ('Lab admin', ?, 'x', 'platform_admin', 'active')", [`${randomUUID()}@example.test`]);
  const token = jwt.sign({}, secret, { subject: String(insertId), expiresIn: '10m', algorithm: 'HS256', jwtid: randomUUID() });
  const context = await browser.newContext({ viewport: { width: 1366, height: 1250 } });
  await context.addInitScript(([name, value]) => sessionStorage.setItem(name, value), ['matjari-token', token]);
  const page = await context.newPage(); await page.goto(`${server.base}/admin/monitoring`);
  await page.getByRole('heading', { name: 'Product search' }).waitFor({ timeout: 15000 });
  const text = async () => (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  check('the page names Elasticsearch and an up-to-date index', /Answered by Elasticsearch/i.test(await text()) && /Up to date/i.test(await text()), await text());
  check('the existing sections are still there', /Latency p95/i.test(await text()) && /Lock waits/i.test(await text()) && /Alerts/.test(await text()));
  if (folder) await page.screenshot({ path: `${folder}/admin-monitoring.png`, fullPage: true });
  await productSearch.stop(); productSearch.failed();
  await page.getByText('Elasticsearch does not answer').waitFor({ timeout: 12000 });
  check('after a failure it names MySQL and the reason', /Answered by MySQL/i.test(await text()));
} finally {
  await browser.close(); await productSearch.stop(); monitoring.stop(); await server.close();
  const index = await activeIndex(elastic, names).catch(() => null); if (index) await elastic.indices.delete({ index });
  await db.end(); await elastic.close();
}
process.exit(failed ? 1 : 0);
