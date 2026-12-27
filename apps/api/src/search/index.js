import { Client } from '@elastic/elasticsearch';
import { keyFor, readAlias } from './projection.js';

export const indexDefinition = {
  settings: { number_of_shards: 1, number_of_replicas: 0 },
  mappings: {
    dynamic: 'strict',
    properties: {
      ...Object.fromEntries(['productId', 'tenantId', 'storeId', 'categoryId', 'productSort', 'revision',
        'currency', 'price'].map(field => [field, { type: 'keyword' }])),
      deleted: { type: 'boolean' }, priceMinor: { type: 'long', coerce: false },
      createdAt: { type: 'date', format: 'strict_date_time' },
      ...Object.fromEntries(['name', 'description'].map(field => [field, { type: 'text',
        fields: { ar: { type: 'text', analyzer: 'arabic' }, en: { type: 'text', analyzer: 'english' } },
      }])),
    },
  },
};

export const revisionScript = `
  if (ctx.op == 'create' || ctx._source.revision.compareTo(params.doc.revision) < 0) {
    ctx._source = params.doc;
  } else {
    ctx.op = 'noop';
  }`;

export function bulkOperations(index, docs) {
  return docs.flatMap(doc => [
    { update: { _index: index, _id: keyFor(doc), retry_on_conflict: 4 } },
    { scripted_upsert: true, script: { lang: 'painless', source: revisionScript, params: { doc } }, upsert: {} },
  ]);
}

export function elasticClient({ SEARCH_URL, SEARCH_API_KEY, SEARCH_CA_FILE }, readFile) {
  if (SEARCH_URL !== 'https://localhost:9200' || !SEARCH_API_KEY || !SEARCH_CA_FILE) {
    throw new Error('Expected local Elasticsearch URL, API key and CA file');
  }
  return new Client({ node: SEARCH_URL, auth: { apiKey: SEARCH_API_KEY },
    tls: { ca: readFile(SEARCH_CA_FILE), rejectUnauthorized: true }, requestTimeout: 3500, maxRetries: 0 });
}

export function searchQuery(q, store) {
  const filter = [{ term: { deleted: false } }];
  if (store) filter.push({ term: { tenantId: store.tenantId } }, { term: { storeId: store.storeId } });
  const should = [
    { multi_match: { query: q, fields: ['name^5', 'description'], type: 'phrase', boost: 3 } },
    { multi_match: { query: q, fields: ['name^4', 'name.ar^3', 'name.en^3', 'description', 'description.ar', 'description.en'], operator: 'and' } },
  ];
  if (/[a-z]{4}/i.test(q)) should.push({ multi_match: { query: q, fields: ['name^2', 'description'],
    operator: 'and', fuzziness: 'AUTO:4,7', max_expansions: 20, prefix_length: 1 } });
  return { bool: { filter, should, minimum_should_match: 1 } };
}

export function candidateSearch(client, secret) {
  return {
    secret,
    async ping() { return await client.ping(); },
    async open() { return (await client.openPointInTime({ index: readAlias, keep_alive: '1m' })).id; },
    async close(id) { await client.closePointInTime({ id }); },
    async batch({ pit, after, q, store, size }) {
      const response = await client.search({
        pit: { id: pit, keep_alive: '1m' }, query: searchQuery(q, store), size, track_total_hits: false,
        allow_partial_search_results: false, _source: ['tenantId', 'storeId', 'productId', 'revision'],
        sort: [{ _score: 'desc' }, { productSort: 'asc' }, { _shard_doc: 'asc' }], ...(after && { search_after: after }),
      });
      if (response.timed_out || response._shards?.failed) throw new Error('Incomplete relevance search');
      return { pit: response.pit_id || pit, hits: response.hits.hits.map(hit => ({ ...hit._source, sort: hit.sort })) };
    },
  };
}
