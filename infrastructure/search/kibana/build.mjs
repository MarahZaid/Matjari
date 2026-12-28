// Writes dashboards.ndjson, the file that Kibana imports. Change a chart here, not in the generated file.
//   node infrastructure/search/kibana/build.mjs
import { writeFileSync } from 'node:fs';

const views = {
  catalogue: ['matjari-catalogue', 'matjari-monitor-catalogue', 'Matjari public products'],
  events: ['matjari-events', 'matjari-monitor-events', 'Matjari daily event totals', 'day'],
  search: ['matjari-search', 'matjari-monitor-search', 'Matjari searches', '@timestamp'],
  system: ['matjari-system', 'matjari-monitor-system', 'Matjari system samples', '@timestamp'],
};
const objects = Object.values(views).map(([id, title, name, timeFieldName]) => ({ id, type: 'index-pattern', managed: false,
  coreMigrationVersion: '8.8.0', typeMigrationVersion: '8.0.0', references: [], attributes: { title, name, ...(timeFieldName && { timeFieldName }) } }));

const format = { ms: { id: 'number', params: { decimals: 1, suffix: ' ms' } }, percent: { id: 'percent', params: { decimals: 1 } },
  whole: { id: 'number', params: { decimals: 0 } }, one: { id: 'number', params: { decimals: 1 } }, bytes: { id: 'bytes', params: { decimals: 1 } } };
const col = (operationType, label, sourceField, extra = {}) => ({ label, customLabel: true, operationType, sourceField, dataType: 'number', isBucketed: false, scale: 'ratio', params: {}, ...extra });
const kql = query => ({ query, language: 'kuery' });
const params = (fmt, more) => ({ params: { emptyAsNull: true, ...(fmt && { format: format[fmt] }), ...more } });
const m = {
  count: (label, filter) => col('count', label, '___records___', { ...params('whole', { emptyAsNull: false }), ...(filter && { filter: kql(filter) }) }),
  of: (op, field, label, fmt, filter) => col(op, label, field, { ...params(fmt), ...(filter && { filter: kql(filter) }) }),
  pct: (field, p, label, fmt) => col('percentile', label, field, params(fmt, { percentile: p })),
  unique: (field, label) => col('unique_count', label, field, params('whole')),
  last: (field, label, fmt, dataType = 'number') => col('last_value', label, field, { dataType, scale: dataType === 'number' ? 'ratio' : 'ordinal', filter: kql(`${field}: *`), params: { sortField: '@timestamp', ...(fmt && { format: format[fmt] }) } }),
};
const b = {
  terms: (field, label, size, by, asc = false) => ({ label, customLabel: true, operationType: 'terms', sourceField: field, dataType: 'string', isBucketed: true, scale: 'ordinal',
    params: { size, orderBy: by ? { type: 'column', columnId: by } : { type: 'alphabetical', fallback: false }, orderDirection: asc || !by ? 'asc' : 'desc', otherBucket: false, missingBucket: false, parentFormat: { id: 'terms' } } }),
  time: (field = '@timestamp', interval = 'auto') => ({ label: field === 'day' ? 'Day' : 'Time', customLabel: true, operationType: 'date_histogram', sourceField: field, dataType: 'date', isBucketed: true, scale: 'interval', params: { interval, includeEmptyRows: false, dropPartials: false } }),
  range: (field, label, size) => ({ label, customLabel: true, operationType: 'range', sourceField: field, dataType: 'number', isBucketed: true, scale: 'interval',
    params: { type: 'histogram', ranges: [{ from: 0, to: 1000, label: '' }], maxBars: size, includeEmptyRows: true } }),
};

let n = 0;
function chart(title, view, visualizationType, columns, visualization, filter = '') {
  const layer = `layer${++n}`;
  return { title, plain: visualizationType === 'lnsMetric', attributes: { title, description: '', visualizationType, type: 'lens', version: 1,
    references: [{ type: 'index-pattern', id: views[view][0], name: `indexpattern-datasource-layer-${layer}` }],
    state: { visualization: visualization(layer), query: kql(filter), filters: [], internalReferences: [], adHocDataViews: {},
      datasourceStates: { formBased: { layers: { [layer]: { columns, columnOrder: Object.keys(columns), incompleteColumns: {}, sampling: 1, ignoreGlobalFilters: false } } } } } } };
}
const metric = (title, view, value, filter) => chart(title, view, 'lnsMetric', { value }, layerId => ({ layerId, layerType: 'data', metricAccessor: 'value' }), filter);
// seriesType: line, bar, bar_stacked, bar_horizontal, area_stacked
const colors = ['#4C6FBF', '#D97B29', '#2F8F6B', '#A6559E', '#8A7A1F', '#B8443F', '#3E93A8', '#6B6B6B'];
// Each engine keeps its colour in every chart.
const engineColors = { paletteId: 'default', colorMode: { type: 'categorical' }, specialAssignments: [{ rules: [{ type: 'other' }], color: { type: 'loop' }, touched: false }],
  assignments: [['elasticsearch', colors[0]], ['mysql', colors[1]]].map(([value, colorCode]) => ({ rules: [{ type: 'raw', value }], color: { type: 'colorCode', colorCode }, touched: true })) };
const xy = (title, view, seriesType, x, ys, { split, filter, legend = Boolean(split) || Object.keys(ys).length > 1, y = '', xTitle = '' } = {}) =>
  chart(title, view, 'lnsXY', { x, ...(split && { split }), ...ys }, layerId => ({ preferredSeriesType: seriesType, legend: { isVisible: legend, position: 'bottom', showSingleSeries: false },
    valueLabels: 'hide', fittingFunction: 'None', axisTitlesVisibilitySettings: { x: Boolean(xTitle), yLeft: Boolean(y), yRight: false }, xTitle, yTitle: y,
    tickLabelsVisibilitySettings: { x: true, yLeft: true, yRight: true }, gridlinesVisibilitySettings: { x: false, yLeft: true, yRight: false },
    layers: [{ layerId, layerType: 'data', seriesType, xAccessor: 'x', accessors: Object.keys(ys), position: 'top', showGridlines: false, ...(split && { splitAccessor: 'split', ...(split.sourceField === 'engine' && { colorMapping: engineColors }) }),
      ...(!split && { yConfig: Object.keys(ys).map((forAccessor, i) => ({ forAccessor, color: colors[i] })) }) }] }), filter);
const table = (title, view, columns, filter) => chart(title, view, 'lnsDatatable', columns, layerId => ({ layerId, layerType: 'data', columns: Object.keys(columns).map(columnId => ({ columnId })) }), filter);
const text = markdown => ({ markdown });

// Each row lists [chart, width]; the grid is 48 wide.
function dashboard(id, title, description, from, refreshSeconds, rows) {
  const panels = [], references = [];
  let y = 0;
  for (const [height, ...cells] of rows) {
    let x = 0;
    for (const [content, w] of cells) {
      const panelIndex = `p${panels.length + 1}`, gridData = { x, y, w, h: height, i: panelIndex };
      if (content.markdown) panels.push({ type: 'visualization', panelIndex, gridData, embeddableConfig: { savedVis: { title: '', description: '', type: 'markdown',
        params: { fontSize: 12, openLinksInNewTab: false, markdown: content.markdown }, uiState: {}, data: { aggs: [], searchSource: { query: kql(''), filter: [] } } } } });
      else {
        panels.push({ type: 'lens', panelIndex, gridData, title: content.title, embeddableConfig: { attributes: content.attributes, enhancements: {}, ...(content.plain && { hidePanelTitles: true }) } });
        references.push(...content.attributes.references.map(ref => ({ ...ref, name: `${panelIndex}:${ref.name}` })));
      }
      x += w;
    }
    y += height;
  }
  objects.push({ id, type: 'dashboard', managed: false, coreMigrationVersion: '8.8.0', typeMigrationVersion: '8.9.0', references, attributes: { title, description, version: 1,
    timeRestore: true, timeFrom: from, timeTo: 'now', refreshInterval: { pause: !refreshSeconds, value: (refreshSeconds || 60) * 1000 },
    optionsJSON: JSON.stringify({ useMargins: true, syncColors: true, syncCursor: true, syncTooltips: false, hidePanelTitles: false }),
    panelsJSON: JSON.stringify(panels), kibanaSavedObjectMeta: { searchSourceJSON: JSON.stringify({ query: kql(''), filter: [] }) } } });
}

const price = currency => xy(`Prices in ${currency}`, 'catalogue', 'bar', b.range('price', `Price (${currency})`, 12), { v: m.count('Products') }, { filter: `currency: ${currency}`, xTitle: `Price (${currency})`, y: 'Products' });
dashboard('matjari-overview', 'Matjari 1: Marketplace overview', 'Products that shoppers can see now, and daily event totals', 'now-1y', 0, [
  [4, [text('Products of open stores only, read from MySQL every ten minutes. MySQL stays the source of truth. Event totals are the daily counts of migration 018, not single events. Prices in different currencies are never added or compared.'), 48]],
  [7, [metric('Active products', 'catalogue', m.count('Active products')), 12], [metric('Stores with products', 'catalogue', m.unique('storeName', 'Stores with products')), 12],
    [metric('Product categories', 'catalogue', m.unique('category', 'Product categories')), 12], [metric('Out of stock', 'catalogue', m.count('Out of stock', 'availability: "Out of stock"')), 12]],
  [15, [xy('Products per category', 'catalogue', 'bar_horizontal', b.terms('category', 'Category', 15, 'v'), { v: m.count('Products') }), 24],
    [xy('Products per store (20 of the largest)', 'catalogue', 'bar_horizontal', b.terms('storeName', 'Store', 20, 'v'), { v: m.count('Products') }), 24]],
  [12, [price('USD'), 16], [price('EUR'), 16], [price('ILS'), 16]],
  [12, [table('Prices by currency', 'catalogue', { x: b.terms('currency', 'Currency', 10, 'n'), n: m.count('Products'), min: m.of('min', 'price', 'Lowest'), med: m.of('median', 'price', 'Median'), avg: m.of('average', 'price', 'Average'), max: m.of('max', 'price', 'Highest') }), 24],
    [xy('Products per store category', 'catalogue', 'bar_horizontal', b.terms('storeCategory', 'Store category', 10, 'v'), { v: m.count('Products') }), 24]],
  [14, [xy('Events per week by type', 'events', 'bar_stacked', b.time('day', 'w'), { v: m.of('sum', 'count', 'Events', 'whole') }, { split: b.terms('eventType', 'Event type', 10, 'v') }), 48]],
]);

const engine = b.terms('engine', 'Engine', 2);
dashboard('matjari-search', 'Matjari 2: Search monitoring', 'Every text search that the API answered', 'now-1h', 10, [
  [4, [text('One row per text search, measured in the API from the request to the finished result, including the MySQL check of every product. **MySQL** appears when Elasticsearch is away or behind, and for texts of one or two characters. A search text is kept only if it found products by their exact words and holds no address or long number. No account or network address is kept.'), 48]],
  [7, [metric('Searches', 'search', m.count('Searches')), 10], [metric('Median time', 'search', m.of('median', 'durationMs', 'Median time', 'ms')), 10], [metric('95th percentile', 'search', m.pct('durationMs', 95, '95th percentile', 'ms')), 10],
    [metric('Searches that failed', 'search', m.of('average', 'failed', 'Searches that failed', 'percent')), 9], [metric('Searches without results', 'search', m.of('average', 'zero', 'Searches without results', 'percent')), 9]],
  [13, [xy('Searches by engine', 'search', 'bar_stacked', b.time(), { v: m.count('Searches') }, { split: engine }), 24],
    [xy('95th percentile time by engine (ms)', 'search', 'line', b.time(), { v: m.pct('durationMs', 95, '95th percentile', 'one') }, { split: engine }), 24]],
  [12, [table('Engine and reason', 'search', { x: b.terms('engine', 'Engine', 2, 'n'), r: b.terms('reason', 'Reason', 8, 'n'), n: m.count('Searches'), med: m.of('median', 'durationMs', 'Median', 'ms'), p: m.pct('durationMs', 95, '95th percentile', 'ms') }), 24],
    [xy('Failed searches and searches without results', 'search', 'bar', b.time(), { f: m.of('sum', 'failed', 'Failed', 'whole'), z: m.of('sum', 'zero', 'Without results', 'whole') }), 24]],
  [14, [table('Frequent search texts', 'search', { x: b.terms('term', 'Text', 15, 'n'), n: m.count('Searches'), med: m.of('median', 'durationMs', 'Median', 'ms') }), 24],
    [xy('Searches by sort order', 'search', 'bar_horizontal', b.terms('sort', 'Sort order', 6, 'v'), { v: m.count('Searches') }), 12], [xy('Filters used', 'search', 'bar_horizontal', b.terms('filters', 'Filter', 6, 'v'), { v: m.count('Searches') }), 12]],
]);

dashboard('matjari-system', 'Matjari 3: Application and database', 'Samples of the API, MySQL, Redis and Elasticsearch every five seconds', 'now-1h', 10, [
  [4, [text('The same samples as the Monitoring page of the administrator, every five seconds. No value is made up: where the API was not running there are no points, and a line may simply join the points around it. While Elasticsearch is away the samples wait in the API and arrive afterwards. Deadlocks count since MySQL started.'), 48]],
  [7, [metric('Requests per second', 'system', m.of('average', 'api.requestsPerSecond', 'Requests per second (average)', 'one')), 8], [metric('API errors', 'system', m.of('average', 'api.errorRate', 'Share of requests that failed', 'percent')), 8],
    [metric('Open connections', 'system', m.last('database.threadsConnected', 'MySQL connections now', 'whole')), 8], [metric('Lock waits', 'system', m.of('max', 'database.lockWaits', 'Most lock waits at once', 'whole')), 8],
    [metric('Deadlocks', 'system', m.last('database.deadlocks', 'Deadlocks since MySQL started', 'whole')), 8], [metric('Elasticsearch', 'system', m.last('elasticsearch.state', 'Elasticsearch now', null, 'string')), 8]],
  [12, [xy('API requests per second', 'system', 'line', b.time(), { v: m.of('average', 'api.requestsPerSecond', 'Requests per second', 'one') }), 16], [xy('API time, worst 95th percentile (ms)', 'system', 'line', b.time(), { v: m.of('max', 'api.latencyP95Ms', '95th percentile', 'one') }), 16],
    [xy('Share of API requests that failed', 'system', 'line', b.time(), { v: m.of('average', 'api.errorRate', 'Failed', 'percent') }), 16]],
  [12, [xy('MySQL connections', 'system', 'line', b.time(), { v: m.of('max', 'database.threadsConnected', 'Connections', 'whole') }), 16], [xy('Lock waits and new deadlocks', 'system', 'line', b.time(), { w: m.of('max', 'database.lockWaits', 'Lock waits', 'whole'), d: m.of('max', 'database.deadlocksPerSecond', 'Deadlocks per second', 'one') }), 16],
    [xy('MySQL queries per second', 'system', 'line', b.time(), { v: m.of('average', 'database.queriesPerSecond', 'Queries per second', 'one') }), 16]],
  [12, [xy('Redis and Elasticsearch reachable', 'system', 'line', b.time(), { r: m.of('min', 'redis.up', 'Redis', 'percent'), e: m.of('min', 'elasticsearch.up', 'Elasticsearch', 'percent') }), 16],
    [xy('Elasticsearch memory in use (% of heap)', 'system', 'line', b.time(), { v: m.of('average', 'elasticsearch.heapPercent', 'Heap', 'whole') }), 16], [xy('Time since the index was checked (seconds)', 'system', 'line', b.time(), { v: m.of('max', 'sync.ageSeconds', 'Seconds', 'whole') }), 16]],
]);

writeFileSync(new URL('dashboards.ndjson', import.meta.url), objects.map(object => JSON.stringify(object)).join('\n') + '\n');
console.log(`${objects.length} objects written`);
