// Checks the shopper's search page in Chrome against a running API. It only reads.
//   PLAYWRIGHT_MODULE=... node database/experiments/search-bonus/browser.mjs http://127.0.0.1:15000 [folder]
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const base = process.argv[2] ?? 'http://127.0.0.1:15000', folder = process.argv[3];
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('Expected a site on this computer');
const browser = await chromium.launch({ channel: 'chrome' }), errors = []; let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${ok ? '' : detail}`); };
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  page.on('pageerror', error => errors.push(error.message));
  const cards = page.locator('.product-card'), names = () => page.locator('.product-card .product-name').allTextContents(), open = async path => { await page.goto(base + path); await cards.first().or(page.getByText('No products found')).waitFor(); };
  await open('/products?q=desk%20lamp');
  check('ranked search shows desk lamps', (await names()).every(name => /desk lamp/i.test(name)));
  check('the sort order is Relevance and a total is shown', await page.getByLabel('Sort products').inputValue() === 'relevance' && /\d+ products/.test(await page.locator('.results-count').innerText()));
  if (folder) await page.screenshot({ path: `${folder}/shop-ranked.png` });
  const links = () => page.locator('.product-card .product-name').evaluateAll(all => all.map(a => a.getAttribute('href')));
  const firstLinks = await links(); await page.getByRole('button', { name: 'Next' }).click(); await page.waitForFunction(old => { const card = document.querySelector('.product-card .product-name'); return card && card.getAttribute('href') !== old; }, firstLinks[0]);
  check('the next page shows other products', (links => links.length > 0 && !links.some(link => firstLinks.includes(link)))(await links()));
  await open('/products?q=cermic%20bowl');
  check('a typing error still finds ceramic bowls, and the page says so', (await names()).every(name => /ceramic bowl/i.test(name)) && await page.getByText('These have a similar spelling').isVisible());
  if (folder) await page.screenshot({ path: `${folder}/shop-typing-error.png` });
  await open('/products?q=lamp&currency=USD&sort=price-asc');
  const prices = (await page.locator('.product-bottom strong').allTextContents()).map(text => Number(text.replace(/[^\d.]/g, '')));
  check('price order is ascending', prices.length > 1 && prices.every((value, i) => !i || value >= prices[i - 1]), prices.join());
  await open('/products?q=zzqxv'); check('no match shows the empty page', await page.getByText('No products found').isVisible());
  await open('/products'); check('the plain catalogue still opens', await cards.count() > 0 && !await page.locator('.filter-note').count());
  const text = await (await fetch(`${base}/api/products?q=lamp&limit=1`)).text();
  check('the public answer names no engine, index or server', !/elastic|kibana|mysql|matjari-products/i.test(text));
  check('no script errors', !errors.length, errors.join());
} finally { await browser.close(); }
process.exit(failed ? 1 : 0);
