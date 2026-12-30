// Complete API responses of the pages with a target, through the real application, on a disposable database (see target.mjs).
//   PERF_DB_SOCKET=… PERF_AUTHORIZATION=… node api.mjs --label=<name> --out=<folder> [--clients=1,4,8] [--samples=100] [--seconds=5]
//     [--groups=store,search,dashboard] [--connections=10] [--source=<apps/api/src of another commit>]
// For every case it keeps apart: time of the whole answer (this is what the target is about), time in SQL, number of database round
// trips, and whether the answers and the statements were right. A wrong answer, an unknown or missing statement or a failed request
// makes the case fail, whatever its speed. Visits are recorded in events, as on the site.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { valid } from './answers.mjs';
import { context, drive, numbers, options, reserve, root } from './run.mjs';
import { recorded, serve } from './record.mjs';
import { complete, plans } from './statements.mjs';
import { summary, verdict } from './stats.mjs';
import { closeTarget, openTarget } from './target.mjs';

const jwt = createRequire(join(root, 'apps/api/package.json'))('jsonwebtoken'), secret = `${randomUUID()}${randomUUID()}`;
const iso = date => date.toISOString().slice(0, 10), back = (date, days) => iso(new Date(Date.parse(date) - days * 864e5));

// Stores, people and words are chosen from the data by reading, and saved with the results.
export async function choose(db) {
  const all = async (sql, p) => (await db.query(sql, p))[0], one = async (sql, p) => (await all(sql, p))[0];
  const { day } = await one("SELECT DATE_FORMAT(MAX(placed_at),'%Y-%m-%d') AS day FROM orders"); assert(day, 'There are no orders');
  const stores = await all(`SELECT CAST(n.store_id AS CHAR) AS store, CAST(n.tenant_id AS CHAR) AS tenant, s.slug, s.name, CAST(m.user_id AS CHAR) AS owner, n.orders FROM (SELECT tenant_id, store_id, COUNT(*) AS orders FROM orders GROUP BY tenant_id, store_id) n
    JOIN stores s ON s.id=n.store_id AND s.status='active' JOIN tenants t ON t.id=n.tenant_id AND t.status='active' JOIN (SELECT m.tenant_id, MIN(m.user_id) AS user_id FROM tenant_memberships m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.role='owner' GROUP BY m.tenant_id) m ON m.tenant_id=n.tenant_id ORDER BY n.orders DESC, n.store_id`);
  assert(stores.length >= 3, 'At least three active stores with orders are needed');
  const admin = (await one("SELECT CAST(id AS CHAR) AS id FROM users WHERE platform_role='platform_admin' AND status='active' LIMIT 1")).id;
  const products = await all("SELECT CAST(p.id AS CHAR) AS id, p.name, p.currency FROM products p JOIN stores s ON s.id=p.store_id AND s.status='active' JOIN tenants t ON t.id=s.tenant_id AND t.status='active' WHERE p.active=1 ORDER BY p.id DESC LIMIT 300"), words = {};
  for (const w of products.flatMap(p => p.name.split(/[^\p{L}]+/u)).filter(w => w.length > 3)) words[w] = (words[w] ?? 0) + 1;
  const common = Object.entries(words).sort((a, b) => b[1] - a[1])[0][0];
  return { to: day, admin, stores: { large: stores[0], medium: stores[Math.floor(stores.length / 2)], small: stores.at(-1) }, product: products[0].id, search: { common, exact: products.at(-1).name, none: 'zzqxjv' }, currency: products[0].currency };
}
// One case is what a page needs before it is useful. Requests in the same list are sent together, as the website does.
export function cases(p) {
  const shop = s => `/api/tenants/${s.tenant}/stores/${s.store}`, q = text => `/api/products?q=${encodeURIComponent(text)}&limit=20`, sizes = Object.entries(p.stores), list = [];
  const add = (group, name, targetMs, requests, user) => list.push({ group, name, targetMs, requests, user });
  for (const [size, s] of sizes) add('store', `Store page, ${size} store`, 1000, [['store', `/api/stores/${s.slug}`], ['catalogue', `/api/stores/${s.slug}/products?limit=20`], ['categories', `/api/stores/${s.slug}/product-categories?limit=100`]]);
  add('store', 'Product page', 1000, [['product', `/api/products/${p.product}`]]); add('store', 'Newest products of the home page', 1000, [['catalogue', p.home]]); add('store', 'Store directory', 1000, [['directory', '/api/store-directory?page=1']]);
  for (const [name, text] of Object.entries(p.search)) add('search', `Search, ${{ common: 'common word', exact: 'exact name', none: 'no match' }[name]}`, 2000, [['search', q(text)]]);
  add('search', 'Filter by price', 2000, [['catalogue', `/api/products?currency=${p.currency}&minPrice=20&maxPrice=80&sort=price-asc&limit=20`]]);
  for (const days of [7, 30, 90]) {
    const dates = `from=${back(p.to, days - 1)}&to=${p.to}`;
    add('dashboard', `Admin analytics page, ${days} days`, 2000, [['overview', `/api/admin/analytics/overview?${dates}`], ['events by type', `/api/admin/analytics/events?${dates}`], ['events by day', `/api/admin/analytics/trends?${dates}`]], p.admin);
    for (const [size, s] of sizes) add('dashboard', `Merchant sales, ${size} store, ${days} days`, 2000, [['sales', `${shop(s)}/analytics/sales?${dates}`]], s.owner);
  }
  for (const [size, s] of sizes) add('dashboard', `Merchant orders, ${size} store`, 2000, [['orders', `${shop(s)}/orders?limit=20`]], s.owner);
  return list;
}
// Counted from the original tables, once, so that a report cannot be fast and wrong.
async function expected(db, report, path) {
  const url = new URL(path, 'http://x'), m = /tenants\/(\d+)\/stores\/(\d+)/.exec(path), [from, to] = ['from', 'to'].map(k => url.searchParams.get(k));
  if (report === 'overview' || report === 'sales') return Number((await db.query(`SELECT COUNT(*) AS n FROM orders WHERE placed_at>=? AND placed_at<DATE_ADD(?, INTERVAL 1 DAY)${m ? ' AND tenant_id=? AND store_id=?' : ''}`, [from, to, ...(m?.slice(1) ?? [])]))[0][0].n);
  return null;
}
const ordersIn = (report, body) => report === 'overview' ? body.totalOrders : body.totals.reduce((n, t) => n + t.orders, 0);

export async function measure({ target, source, clients, samples, seconds, groups, log = console.log }) {
  const { createApp } = await import(pathToFileURL(join(source, 'app.js'))), errors = [];
  const db = recorded(target.api), server = await serve(createApp({ db, jwtSecret: secret, publicEventsEnabled: true, logError: e => errors.push(e.code ?? e.message) }));
  try {
    const chosen = await choose(target.admin), results = [];
    // The API before this round does not know total=0; its website asked without it.
    chosen.home = (await fetch(`${server.url}/api/products?sort=newest&limit=8&total=0`)).ok ? '/api/products?sort=newest&limit=8&total=0' : '/api/products?sort=newest&limit=8';
    for (const c of cases(chosen).filter(c => groups.includes(c.group))) {
      const headers = c.user ? { authorization: `Bearer ${jwt.sign({}, secret, { subject: c.user, expiresIn: '6h' })}` } : {};
      const truth = await Promise.all(c.requests.map(([report, path]) => expected(target.admin, report, path)));
      const visit = async () => {
        const began = performance.now(), all = await Promise.all(c.requests.map(async ([report, path], i) => {
          const id = randomUUID(), r = await fetch(server.url + path, { headers: { ...headers, 'x-measure-id': id } }), text = await r.text(); return { report, i, status: r.status, text, trace: server.take(id) };
        })), ms = performance.now() - began, out = { ms, sqlMs: 0, roundTrips: 0, bytes: 0, statements: 0, plans: new Set() };
        for (const r of all) {
          const body = valid(r.report, r.status, r.text);
          if (truth[r.i] !== null && ordersIn(r.report, body) !== truth[r.i]) throw new Error(`Wrong ${r.report} answer: ${ordersIn(r.report, body)} orders instead of ${truth[r.i]}`);
          if (plans[r.report]) { const k = complete(r.report, r.trace.statements); out.plans.add(`${r.report}: ${k.plan}, ${k.sources.join(' + ') || 'original tables'}${k.fallback ? ' (fallback)' : ''}`); }
          else { const bad = r.trace.statements.find(s => s.error); if (bad) throw new Error(`${r.report}: a statement failed: ${bad.error}`); }
          out.sqlMs = Math.max(out.sqlMs, r.trace.sqlMs); out.roundTrips += r.trace.roundTrips; out.statements += r.trace.statements.length; out.bytes += Buffer.byteLength(r.text);
        }
        return out;
      };
      await visit().catch(() => {}); // the first call opens connections and warms the page cache; it is not counted
      for (const n of clients) {
        const seen = [], failures = {}; let failed = 0;
        const spent = await drive(n, { samples, seconds }, () => visit().then(v => seen.push(v), e => { failed++; failures[e.message] = (failures[e.message] ?? 0) + 1; }));
        const times = summary(seen.map(v => v.ms)), same = key => { const v = [...new Set(seen.map(x => x[key]))]; return v.length === 1 ? v[0] : { min: Math.min(...v), max: Math.max(...v) }; };
        const result = { group: c.group, name: c.name, clients: n, targetMs: c.targetMs, verdict: verdict(c.targetMs, times, failed), responseMs: times, sqlMs: summary(seen.map(v => v.sqlMs)), requestsPerPage: c.requests.length, databaseRoundTrips: seen.length ? same('roundTrips') : null, statements: seen.length ? same('statements') : null, bytes: seen.length ? same('bytes') : null, pagesPerSecond: Number((seen.length / spent).toFixed(1)), failed, failures, plans: [...new Set(seen.flatMap(v => [...v.plans]))] };
        results.push(result); log(`${result.verdict.padEnd(15)} ${c.name}, ${n} client${n > 1 ? 's' : ''}: median ${times.median} ms, p95 ${times.p95 ?? '-'}, SQL ${result.sqlMs.median} ms, n ${times.n}, failed ${failed}`); for (const f of Object.keys(failures)) log(`                ${f}`);
      }
    }
    return { chosen, results, apiErrors: errors };
  } finally { await server.close(); }
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const o = options(process.argv.slice(2), { label: '', out: '', clients: '1,4,8', samples: 100, seconds: 5, groups: 'store,search,dashboard', connections: 10, source: join(root, 'apps/api/src') });
  const clients = numbers(o.clients, [1, 2, 4, 8, 16]), groups = o.groups.split(','); assert(groups.every(g => ['store', 'search', 'dashboard'].includes(g)), 'Groups: store, search, dashboard');
  const target = await openTarget(process.env, { connections: o.connections });
  try {
    const save = reserve(o.out, `api-${o.label}`), about = await context(target), r = await measure({ target, source: resolve(o.source), clients, samples: o.samples, seconds: o.seconds, groups });
    save({ label: o.label, ...about, source: resolve(o.source), finishedAt: new Date().toISOString(), ...r });
    const bad = r.results.filter(x => x.verdict !== 'passed'); console.log(`${r.results.length - bad.length} of ${r.results.length} cases passed`); process.exitCode = bad.length ? 1 : 0;
  } finally { await closeTarget(target); }
}
