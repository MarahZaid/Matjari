// Photographs the three dashboards with the read-only viewer login, and fails if a chart shows an error.
//   PLAYWRIGHT_MODULE=/path/to/playwright-core/index.mjs node database/experiments/search-bonus/screenshots.mjs [folder] [from]
import { readFileSync } from 'node:fs';
import { searchDir } from './lab.mjs';
const { chromium, selectors } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
selectors.setTestIdAttribute('data-test-subj');
const folder = process.argv[2] ?? 'docs/db102/bonus/screenshots', from = process.argv[3] ?? 'now-15m', base = 'https://localhost:15601';
const browser = await chromium.launch({ channel: 'chrome' });
let failed = 0;
try {
  // The certificate comes from the local authority that stack.sh made, which this browser does not know.
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1600, height: 1000 } }), page = await context.newPage();
  await page.goto(`${base}/login`); await page.getByTestId('loginUsername').fill('matjari_viewer');
  await page.getByTestId('loginPassword').fill(readFileSync(`${searchDir}/viewer-password`, 'utf8')); await page.getByTestId('loginSubmit').click();
  await page.waitForURL(url => !url.pathname.startsWith('/login'), { timeout: 60000 });
  for (const [id, range] of [['matjari-overview', 'now-1y'], ['matjari-search', from], ['matjari-system', from]]) {
    await page.goto(`${base}/app/dashboards#/view/${id}?_g=(refreshInterval:(pause:!t,value:60000),time:(from:'${range}',to:now))`);
    await page.locator('[data-test-subj="embeddablePanel"]').first().waitFor({ timeout: 60000 });
    await page.waitForTimeout(1500);
    const height = await page.evaluate(() => Math.max(...[...document.querySelectorAll('[data-test-subj="embeddablePanel"]')].map(el => el.getBoundingClientRect().bottom)) + 30);
    await page.setViewportSize({ width: 1600, height: Math.ceil(Math.max(1000, height)) });
    await page.waitForFunction(() => { const all = [...document.querySelectorAll('[data-render-complete]')]; return all.length > 5 && all.every(el => el.getAttribute('data-render-complete') === 'true'); }, null, { timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const problems = await page.locator('[data-test-subj="embeddableError"], [data-test-subj*="lens-embeddable-error"], .lnsEmbeddedError, [data-test-subj="embeddable-lens-failure"]').count();
    const empty = await page.getByText('No results found').count();
    failed += problems; console.log(`${id}: ${await page.locator('[data-test-subj="embeddablePanel"]').count()} panels, ${problems} with errors, ${empty} without data`);
    await page.screenshot({ path: `${folder}/${id}.png` });
    await page.setViewportSize({ width: 1600, height: 1000 });
  }
} finally { await browser.close(); }
process.exit(failed ? 1 : 0);
