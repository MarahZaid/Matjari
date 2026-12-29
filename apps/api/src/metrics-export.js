// Sends measurements to Elasticsearch so that Kibana can draw them. Everything comes from a real request, from the
// samples that the monitoring page already shows, or from a read of MySQL. A value that was not measured stays empty.
//
//   <prefix>-search     one document per text search            kept 7 days
//   <prefix>-system     one document per monitoring sample      kept 7 days
//   <prefix>-catalogue  the public products, replaced as a whole every ten minutes
//   <prefix>-events     daily event totals from migration 018, replaced hourly
//
// Never stored: accounts, addresses, tokens, order or payment data, request bodies, SQL, or private store data.
import { within } from './search/index.js';
import { readOnly } from './search/sync.js';
import { notDeployed } from './derived.js';

const keyword = { type: 'keyword' }, number = { type: 'double' }, whole = { type: 'long' }, flag = { type: 'boolean' };
const streams = {
  search: { engine: keyword, reason: keyword, outcome: keyword, status: whole, durationMs: number, sort: keyword, scope: keyword,
    filters: keyword, firstPage: flag, results: whole, zeroResults: flag, zero: whole, failed: whole, similarSpelling: flag, term: keyword },
  system: {
    api: { properties: { requestsPerSecond: number, errorRate: number, latencyP95Ms: number } },
    database: { properties: { available: flag, queriesPerSecond: number, latencyP95Ms: number, errorsPerSecond: number, threadsConnected: whole,
      maxConnections: whole, lockWaits: whole, deadlocks: whole, deadlocksPerSecond: number, longestTransactionSeconds: number, bufferPoolHitRate: number } },
    redis: { properties: { state: keyword, up: whole } },
    elasticsearch: { properties: { state: keyword, up: whole, health: keyword, heapPercent: whole, cpuPercent: whole, diskFreeBytes: whole } },
    sync: { properties: { synchronized: flag, ageSeconds: whole } },
  },
};
const tables = {
  catalogue: { snapshotAt: { type: 'date' }, productId: keyword, name: keyword, storeName: keyword, storeCategory: keyword, category: keyword,
    price: { type: 'scaled_float', scaling_factor: 100 }, currency: keyword, availability: keyword, createdAt: { type: 'date' } },
  events: { snapshotAt: { type: 'date' }, day: { type: 'date' }, eventType: keyword, count: whole },
};

const catalogueSql = `SELECT CAST(p.id AS CHAR) AS productId, p.name, s.name AS storeName, sc.name AS storeCategory, c.name AS category,
  CAST(p.price AS CHAR) AS price, p.currency, CASE WHEN i.product_id IS NULL THEN 'Unknown'
    WHEN i.quantity_on_hand - i.reserved_quantity > 0 THEN 'In stock' ELSE 'Out of stock' END AS availability,
  DATE_FORMAT(p.created_at, '%Y-%m-%dT%H:%i:%sZ') AS createdAt
  FROM products p JOIN stores s ON s.tenant_id = p.tenant_id AND s.id = p.store_id AND s.status = 'active'
  JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active'
  LEFT JOIN store_categories sc ON sc.id = s.store_category_id
  LEFT JOIN categories c ON c.tenant_id = p.tenant_id AND c.store_id = p.store_id AND c.id = p.category_id
  LEFT JOIN inventory i ON i.tenant_id = p.tenant_id AND i.store_id = p.store_id AND i.product_id = p.id
  WHERE p.active = 1 AND p.id > CAST(? AS UNSIGNED) ORDER BY p.id LIMIT 2000`;

export function createMetricsExport({ client, db, monitoring, redis = null, search = null, prefix = 'matjari-monitor',
  sampleMs = 5000, catalogueMs = 600000, eventsMs = 3600000, maxBuffer = 5000, clock = Date.now, log = () => {} }) {
  if (!/^matjari-monitor(?:-[a-z]{2,12})?$/.test(prefix)) throw new Error('Invalid metrics prefix');
  let ready = false, buffer = [], dropped = 0, lastSample = null, running = null, timer, stopped = false, warned = false;
  const due = { catalogue: 0, events: 0 };

  // Documents wait here while Elasticsearch is away, so the charts later show the outage itself.
  function add(stream, document, at = clock()) {
    buffer.push([stream, { '@timestamp': new Date(at).toISOString(), ...document }]);
    if (buffer.length > maxBuffer) { buffer.shift(); dropped++; }
  }

  async function setup() {
    for (const [name, properties] of Object.entries(streams)) {
      await client.indices.putIndexTemplate({ name: `${prefix}-${name}`,
      index_patterns: [`${prefix}-${name}`], priority: 500, data_stream: {}, template: { lifecycle: { data_retention: '7d' },
        settings: { number_of_shards: 1, number_of_replicas: 0 }, mappings: { dynamic: 'strict', properties: { '@timestamp': { type: 'date' }, ...properties } } } });
      // A stream made by an earlier version learns the new fields; ones that exist stay as they are.
      if (await client.indices.exists({ index: `${prefix}-${name}` })) await client.indices.putMapping({ index: `${prefix}-${name}`, properties });
    }
    for (const [name, properties] of Object.entries(tables)) if (!await client.indices.exists({ index: `${prefix}-${name}` })) {
      await client.indices.create({ index: `${prefix}-${name}`, settings: { number_of_shards: 1, number_of_replicas: 0 }, mappings: { dynamic: 'strict', properties } });
    }
    ready = true;
  }

  async function bulk(operations, options) {
    const result = await client.bulk({ operations, ...options }, { requestTimeout: 15000 });
    if (result.errors) throw new Error('Metrics were not accepted');
  }

  async function redisState() {
    if (!redis) return { state: 'disabled' };
    try { return await redis.ping() ? { state: 'up', up: 1 } : { state: 'down', up: 0 }; } catch { return { state: 'down', up: 0 }; }
  }
  async function elasticState() {
    try {
      const [health, stats] = await within(limit => Promise.all([client.cluster.health({}, limit), client.nodes.stats({ metric: ['jvm', 'process', 'fs'] }, limit)]));
      const [node] = Object.values(stats.nodes);
      return { state: 'up', up: 1, health: health.status, heapPercent: node.jvm.mem.heap_used_percent, cpuPercent: node.process.cpu.percent, diskFreeBytes: node.fs.total.available_in_bytes };
    } catch { return { state: 'down', up: 0 }; }
  }

  async function sample() {
    const { sampledAt, api, database } = monitoring.summary();
    // The first sample only opens the measuring interval, and the same sample is never sent twice.
    if (sampledAt === lastSample) return;
    const first = lastSample === null;
    lastSample = sampledAt;
    if (first) return;
    const pick = (source, fields) => Object.fromEntries(Object.keys(fields).filter(key => source?.[key] != null).map(key => [key, source[key]]));
    const [redisNow, elasticNow] = await Promise.all([redisState(), elasticState()]), sync = search?.status().sync;
    add('system', { api: pick(api, streams.system.api.properties), database: pick(database, streams.system.database.properties),
      redis: redisNow, elasticsearch: elasticNow, ...(sync && { sync: { synchronized: sync.synchronized, ...(sync.ageSeconds !== null && { ageSeconds: sync.ageSeconds }) } }) }, Date.parse(sampledAt));
  }

  // Same document IDs every time: rows are replaced, and what is no longer public is removed.
  async function replace(table, pages, id) {
    const index = `${prefix}-${table}`, snapshotAt = new Date(clock()).toISOString();
    let total = 0;
    for await (const rows of pages) {
      if (rows.length) await bulk(rows.flatMap(row => [{ index: { _index: index, _id: id(row) } }, { ...row, snapshotAt }]));
      total += rows.length;
    }
    await client.indices.refresh({ index });
    await client.deleteByQuery({ index, query: { range: { snapshotAt: { lt: snapshotAt } } }, conflicts: 'proceed', refresh: true });
    return total;
  }
  const catalogue = () => readOnly(db, conn => replace('catalogue', (async function* () {
    for (let after = '0'; ;) {
      const [rows] = await conn.query(catalogueSql, [after]);
      yield rows;
      if (rows.length < 2000) return;
      after = rows.at(-1).productId;
    }
  })(), row => row.productId));
  const events = () => readOnly(db, async conn => {
    try {
      const [rows] = await conn.query(`SELECT DATE_FORMAT(c.event_date, '%Y-%m-%d') AS day, c.event_type AS eventType, CAST(c.event_count AS CHAR) AS count
        FROM event_daily_counts c JOIN event_rollup_state r ON r.id = 1 AND c.event_date <= r.sealed_through`);
      return await replace('events', [rows], row => `${row.day}:${row.eventType}`);
    } catch (error) { if (notDeployed(error)) return 0; throw error; }
  });

  async function flush() {
    while (buffer.length) {
      const part = buffer.slice(0, 500);
      await bulk(part.flatMap(([stream, document]) => [{ create: { _index: `${prefix}-${stream}` } }, document]));
      buffer = buffer.filter(entry => !part.includes(entry));
    }
  }

  async function step() {
    try {
      await sample();
      if (!ready) await setup();
      await flush();
      for (const [name, refresh, every] of [['catalogue', catalogue, catalogueMs], ['events', events, eventsMs]]) if (clock() >= due[name]) {
        await refresh(); due[name] = clock() + every;
      }
      if (warned) log('Metrics export recovered'); warned = false;
    } catch (error) {
      if (!warned) log('Metrics export waits:', error.code ?? error.name ?? 'Error');
      warned = true;
    }
  }
  const run = () => running ??= step().finally(() => { running = null; });
  return {
    run,
    // The two numbers let a chart show a share as a plain average.
    search: record => add('search', { ...record, failed: Number(record.outcome === 'error'), ...(record.zeroResults !== null && { zero: Number(record.zeroResults) }) }),
    start() { const loop = async () => { await run(); if (!stopped) { timer = setTimeout(loop, sampleMs); timer.unref(); } }; void loop(); },
    async stop() { stopped = true; clearTimeout(timer); await running; await flush().catch(() => {}); },
    status: () => ({ waiting: buffer.length, dropped }),
  };
}
