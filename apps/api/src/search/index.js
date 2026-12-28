import { Client } from '@elastic/elasticsearch';
import { keyFor, readAlias } from './projection.js';

// Raised when the mapping changes: an index with another number is rebuilt before it is used.
export const mappingVersion = 2;

export const indexDefinition = {
  settings: { number_of_shards: 1, number_of_replicas: 0, analysis: {
    // Every run of three characters. A phrase of them finds the same text as LIKE '%text%', from three characters on.
    tokenizer: { trigram: { type: 'ngram', min_gram: 3, max_gram: 3 } },
    analyzer: { trigram: { type: 'custom', tokenizer: 'trigram', filter: ['lowercase', 'asciifolding'] } },
    normalizer: { sort: { type: 'custom', filter: ['lowercase', 'asciifolding'] } },
  } },
  mappings: {
    dynamic: 'strict',
    _meta: { mappingVersion },
    properties: {
      ...Object.fromEntries(['productId', 'tenantId', 'storeId', 'categoryId', 'productSort', 'revision',
        'currency', 'price', 'checksum'].map(field => [field, { type: 'keyword' }])),
      deleted: { type: 'boolean' }, priceMinor: { type: 'long', coerce: false },
      createdAt: { type: 'date', format: 'strict_date_time' },
      ...Object.fromEntries(['name', 'description'].map(field => [field, { type: 'text',
        fields: { ar: { type: 'text', analyzer: 'arabic' }, en: { type: 'text', analyzer: 'english' },
          tri: { type: 'text', analyzer: 'trigram' },
          ...(field === 'name' && { sort: { type: 'keyword', normalizer: 'sort' } }) },
      }])),
    },
  },
};

// A higher revision wins. At the same revision only a different checksum does: that is a change made directly in MySQL.
export const revisionScript = `
  if (ctx.op == 'create' || ctx._source.revision.compareTo(params.doc.revision) < 0
    || (ctx._source.revision == params.doc.revision && params.doc.checksum != null && ctx._source.checksum != params.doc.checksum)) {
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

// Fields that can only make the candidate list shorter. MySQL checks every one of them again.
function narrowing({ categoryId = null, currency = null, minPrice = null, maxPrice = null, storeIds = null }) {
  const minor = value => Number(BigInt(value.replace('.', '')));
  return [
    ...(categoryId === 'none' ? [{ bool: { must_not: { exists: { field: 'categoryId' } } } }] : categoryId ? [{ term: { categoryId } }] : []),
    ...(currency ? [{ term: { currency } }] : []),
    ...(minPrice || maxPrice ? [{ range: { priceMinor: { ...(minPrice && { gte: minor(minPrice) }), ...(maxPrice && { lte: minor(maxPrice) }) } } }] : []),
    ...(storeIds ? [{ terms: { storeId: storeIds } }] : []),
  ];
}

export const literalQuery = q => ({ multi_match: { query: q, fields: ['name.tri^2', 'description.tri'], type: 'phrase', boost: 0.5 } });

export function searchQuery(q, store, { fuzzy = true, filters = {} } = {}) {
  const filter = [{ term: { deleted: false } }];
  if (store) filter.push({ term: { tenantId: store.tenantId } }, { term: { storeId: store.storeId } });
  filter.push(...narrowing(filters));
  const should = [
    { multi_match: { query: q, fields: ['name^5', 'description'], type: 'phrase', boost: 3 } },
    { multi_match: { query: q, fields: ['name^4', 'name.ar^3', 'name.en^3', 'description', 'description.ar', 'description.en'], operator: 'and' } },
  ];
  if ([...q].length >= 3) should.push(literalQuery(q));
  if (fuzzy && /[a-z]{4}/i.test(q)) should.push({ multi_match: { query: q, fields: ['name^2', 'description'],
    operator: 'and', fuzziness: 'AUTO:4,7', max_expansions: 20, prefix_length: 1 } });
  return { bool: { filter, should, minimum_should_match: 1 } };
}

// The same orders as in MySQL, including the direction of the ID that separates equal values.
const orders = {
  relevance: [{ _score: 'desc' }, { productSort: 'asc' }],
  newest: [{ createdAt: 'desc' }, { productSort: 'desc' }],
  'name-asc': [{ 'name.sort': 'asc' }, { productSort: 'asc' }],
  'price-asc': [{ priceMinor: 'asc' }, { productSort: 'asc' }],
  'price-desc': [{ priceMinor: 'desc' }, { productSort: 'desc' }],
};
// A shopper waits at most this long before MySQL takes over. The client's own time limit and abort signal work only
// after connecting, which can itself take ten seconds when a server hangs. A late answer is ignored.
export async function within(operation, ms = 1500) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Elasticsearch did not answer in time')), ms); });
  try { return await Promise.race([operation({ requestTimeout: ms }), late]); }
  finally { clearTimeout(timer); }
}

export function candidateSearch(client, secret, names = { read: readAlias }) {
  return {
    secret,
    async ping() { return await client.ping(); },
    async open() { return (await within(limit => client.openPointInTime({ index: names.read, keep_alive: '1m' }, limit))).id; },
    async close(id) { await within(limit => client.closePointInTime({ id }, limit)); },
    // Whether the text itself occurs, whatever the filters are. Only then are similar spellings tried.
    async exists({ q, store }) {
      const response = await within(limit => client.search({ index: names.read, query: searchQuery(q, store, { fuzzy: false }), size: 0,
        terminate_after: 1, track_total_hits: 1 }, limit));
      return response.hits.total.value > 0;
    },
    async batch({ pit, after, q, store, size, sort = 'relevance', filters, fuzzy = false, countTo = 0 }) {
      const response = await within(limit => client.search({
        pit: { id: pit, keep_alive: '1m' }, query: searchQuery(q, store, { fuzzy, filters }), size, track_total_hits: countTo || false,
        allow_partial_search_results: false, _source: ['tenantId', 'storeId', 'productId', 'revision'],
        track_scores: false, sort: [...orders[sort], { _shard_doc: 'asc' }], ...(after && { search_after: after }),
      }, limit));
      if (response.timed_out || response._shards?.failed) throw new Error('Incomplete relevance search');
      const total = response.hits.total;
      return { pit: response.pit_id || pit, hits: response.hits.hits.map(hit => ({ ...hit._source, sort: hit.sort })),
        ...(total?.relation === 'eq' && { total: total.value }) };
    },
  };
}
