// Compares the MySQL search and the Elasticsearch search on the private lab: same machine, same catalogue, same API.
//   node database/experiments/search-bonus/benchmark.mjs [evidence.json]
// Two levels are measured. "query" is the database work alone. "api" is the whole HTTP request, which for Elasticsearch
// includes the MySQL check of every product. Scenarios count as equal only if both return the same products.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { createApp } from '../../../apps/api/src/app.js';
import { candidateSearch } from '../../../apps/api/src/search/index.js';
import { createProductSearch } from '../../../apps/api/src/search/service.js';
import { activeIndex, readOnly, rebuildFromMysql } from '../../../apps/api/src/search/sync.js';
import { indexNames } from '../../../apps/api/src/search/projection.js';
import { listen, openElastic, openLab } from './lab.mjs';

const samples = Number(process.env.SAMPLES ?? 60), seconds = Number(process.env.SECONDS_EACH ?? 1.2), workers = 8;
const names = indexNames('-lab'), db = await openLab(), writer = openElastic(), client = openElastic('read-key');
const built = await readOnly(db, conn => rebuildFromMysql(conn, writer, names));
const productSearch = createProductSearch({ client, secret: 'benchmark'.repeat(5), names });
await productSearch.probe();
const app = extra => createApp({ db, jwtSecret: 'benchmark'.repeat(5), publicEventsEnabled: false, ...extra });
const servers = { mysql: await listen(app({})), elasticsearch: await listen(app({ productSearch })) };

const [[rare]] = await db.query(`SELECT p.name FROM products p JOIN stores s ON s.id = p.store_id AND s.status = 'active' JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active'
  WHERE p.active = 1 GROUP BY p.name ORDER BY COUNT(*), p.name LIMIT 1`);
const [[store]] = await db.query(`SELECT s.slug FROM stores s JOIN tenants t ON t.id = s.tenant_id JOIN products p ON p.store_id = s.id WHERE s.status = 'active' AND t.status = 'active' AND p.name LIKE '%lamp%' GROUP BY s.id ORDER BY COUNT(*) DESC LIMIT 1`);
const scenarios = [
  ['Very common word', { q: 'catalogue' }], ['Common word', { q: 'lamp' }], ['Two words', { q: 'ceramic bowl' }], ['Rare text', { q: rare.name }], ['No match', { q: 'zzqxv' }],
  ['Filtered: currency, price, in stock', { q: 'lamp', currency: 'USD', minPrice: '50', maxPrice: '99.99', availability: 'IN_STOCK' }],
  ['Sorted by price', { q: 'lamp', currency: 'USD', sort: 'price-asc' }], ['Inside one store', { q: 'lamp' }, store.slug],
].map(([name, query, slug]) => ({ name, path: `/api${slug ? `/stores/${slug}` : ''}/products?${new URLSearchParams(query)}`, query, slug }));

const rounded = value => Math.round(value * 100) / 100;
const summary = values => { const s = [...values].sort((a, b) => a - b), at = p => rounded(s[Math.min(s.length - 1, Math.ceil(s.length * p) - 1)]); return { n: s.length, median: at(.5), p95: at(.95), mean: rounded(s.reduce((a, b) => a + b, 0) / s.length) }; };
const ask = async (engine, path) => { const start = performance.now(), response = await fetch(servers[engine].base + path), body = await response.json(); if (response.status !== 200) throw new Error(path); return { ms: performance.now() - start, body }; };
// Processor time of a container, from its own accounting.
const containers = { mysql: ['matjari-search-lab-mysql'], elasticsearch: ['matjari-search-es', 'matjari-search-lab-mysql'] };
const groups = Object.fromEntries([...new Set(Object.values(containers).flat())].map(name => { const pid = execFileSync('podman', ['inspect', '-f', '{{.State.Pid}}', name], { encoding: 'utf8' }).trim(); return [name, `/sys/fs/cgroup${readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split('::')[1].replace(/\/container$/, '')}`]; }));
const cpu = name => Number(/usage_usec (\d+)/.exec(readFileSync(`${groups[name]}/cpu.stat`, 'utf8'))[1]) / 1000;

async function sameProducts(path) {
  const collect = async engine => { const ids = []; let cursor, matching; do { const { body } = await ask(engine, `${path}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`); matching ??= body.matching; ids.push(...body.products.map(p => p.id)); cursor = body.nextCursor; } while (cursor && ids.length < 1500); return { ids, matching }; };
  const [a, b] = [await collect('mysql'), await collect('elasticsearch')];
  if (a.matching !== 'exact' || b.matching !== 'ranked') throw new Error(`Unexpected engine for ${path}`);
  return { products: a.ids.length, equal: JSON.stringify(a.ids) === JSON.stringify(b.ids) };
}

const results = [];
for (const { name, path, query, slug } of scenarios) {
  const equality = await sameProducts(path);
  for (let i = 0; i < 25; i++) for (const engine of ['mysql', 'elasticsearch']) await ask(engine, path);
  const times = { mysql: [], elasticsearch: [] };
  // Taking turns spreads any disturbance of the computer over both engines.
  for (let i = 0; i < samples; i++) for (const engine of i % 2 ? ['mysql', 'elasticsearch'] : ['elasticsearch', 'mysql']) times[engine].push((await ask(engine, path)).ms);
  const throughput = {};
  for (const engine of ['mysql', 'elasticsearch']) {
    const before = containers[engine].map(cpu), latencies = [], start = performance.now();
    await Promise.all(Array.from({ length: workers }, async () => { while (performance.now() - start < seconds * 1000) latencies.push((await ask(engine, path)).ms); }));
    const took = (performance.now() - start) / 1000, used = containers[engine].map((c, i) => cpu(c) - before[i]);
    throughput[engine] = { requestsPerSecond: rounded(latencies.length / took), p95: summary(latencies).p95, serverCpuMsPerRequest: rounded(used.reduce((a, b) => a + b, 0) / latencies.length) };
  }
  results.push({ name, query, inStore: Boolean(slug), ...equality, api: { mysql: summary(times.mysql), elasticsearch: summary(times.elasticsearch) }, throughput });
  console.log(`${name.padEnd(38)} ${String(equality.products).padStart(5)} same=${equality.equal}  median ${times.mysql.length && summary(times.mysql).median} / ${summary(times.elasticsearch).median} ms  p95 ${summary(times.mysql).p95} / ${summary(times.elasticsearch).p95}  rps ${throughput.mysql.requestsPerSecond} / ${throughput.elasticsearch.requestsPerSecond}`);
}

// The matching alone, without joins and pictures: the literal LIKE against the literal three-character index.
const engine = candidateSearch(client, 'x', names), matching = [];
for (const q of ['catalogue', 'lamp', rare.name, 'zzqxv']) {
  const pattern = `%${q}%`, times = { mysql: [], elasticsearch: [] };
  for (let i = 0; i < samples + 10; i++) {
    let start = performance.now(); await db.execute("SELECT id FROM products p WHERE p.active = 1 AND (p.name LIKE ? ESCAPE '!' OR p.description LIKE ? ESCAPE '!') ORDER BY p.created_at DESC, p.id DESC LIMIT 21", [pattern, pattern]); if (i >= 10) times.mysql.push(performance.now() - start);
    start = performance.now(); const pit = await engine.open(); await engine.batch({ pit, q, size: 21, sort: 'newest' }); await engine.close(pit); if (i >= 10) times.elasticsearch.push(performance.now() - start);
  }
  matching.push({ q, mysql: summary(times.mysql), elasticsearch: summary(times.elasticsearch) });
}

// Not comparable: MySQL has no answer to these. Shown separately.
const spelling = [];
for (const q of ['cermic bowl', 'dsek lamp', 'leathr belt']) {
  const [a, b] = [await ask('mysql', `/api/products?q=${encodeURIComponent(q)}`), await ask('elasticsearch', `/api/products?q=${encodeURIComponent(q)}&sort=relevance`)], times = [];
  for (let i = 0; i < 20; i++) times.push((await ask('elasticsearch', `/api/products?q=${encodeURIComponent(q)}&sort=relevance`)).ms);
  spelling.push({ q, mysqlProducts: a.body.products.length, elasticsearchTotal: b.body.total, first: b.body.products[0]?.name ?? null, elasticsearch: summary(times) });
}

const [[size]] = await db.query("SELECT (SELECT COUNT(*) FROM products WHERE active = 1) AS products, ROUND(SUM(data_length + index_length) / 1048576, 1) AS mb FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'products'");
await writer.indices.refresh({ index: names.read });
const stats = await writer.indices.stats({ index: names.read, metric: ['store'] });
const memory = Object.fromEntries(Object.entries(groups).map(([name, path]) => [name, Math.round(Number(readFileSync(`${path}/memory.current`, 'utf8')) / 1048576)]));
const report = { measuredAt: new Date().toISOString(), machine: { cpu: cpus()[0].model, threads: cpus().length, memoryGb: Math.round(totalmem() / 2 ** 30) }, versions: { mysql: '8.0.46', elasticsearch: '9.6.0', node: process.version },
  setup: { products: Number(size.products), samplesPerScenario: samples, concurrency: workers, note: 'Private lab, both engines on this computer in containers, warm caches, taking turns. No migration 019 word index, as on the shared server.' },
  size: { mysqlProductsTableMb: Number(size.mb), elasticsearchIndexMb: rounded(stats._all.primaries.store.size_in_bytes / 1048576) }, containerMemoryMb: memory, results, matching, spelling };
console.log(JSON.stringify({ size: report.size, memory, matching, spelling }));
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(report, null, 2) + '\n');
await Promise.all(Object.values(servers).map(server => server.close()));
const index = await activeIndex(writer, names); await writer.indices.delete({ index }); if (built.previous && built.previous !== index) await writer.indices.delete({ index: built.previous }).catch(() => {});
await db.end(); await writer.close(); await client.close();
