// Closed statement catalog. Only internal constants can become SQL identifiers.
import { shardForTenant } from './router.mjs';

export const statuses = Object.freeze(['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled']);
const local = ['merchantHistory', 'merchantSales', 'products', 'orderDetail', 'tenantEvents'];
const global = ['orderCounts', 'revenue', 'daily', 'topProducts', 'customerHistory',
  'distinctBuyers', 'averageOrder', 'eventCounts'];
const uint = 'CAST(? AS UNSIGNED)';
const scope = 'o.tenant_id=' + uint + ' AND o.store_id=' + uint;
const fields = 'o.tenant_id AS tenantId,o.store_id AS storeId,o.id AS orderId,o.customer_id AS customerId,' +
  'o.status,o.payment_status AS paymentStatus,o.currency,CAST(o.total_amount AS CHAR) AS total,o.placed_at AS placedAt';
const itemJoin = 'i.tenant_id=o.tenant_id AND i.store_id=o.store_id AND i.order_id=o.id';
const gross = "CAST(SUM(CASE WHEN o.status<>'cancelled' THEN o.total_amount ELSE 0 END) AS CHAR) AS gross";
const count = 'CAST(COUNT(*) AS CHAR) AS n';
const day = "DATE_FORMAT(o.placed_at,'%Y-%m-%d')";
const dateKeys = ['from', 'to'];
const historyKeys = ['cursor', 'status', 'limit'];
const options = {
  merchantHistory: historyKeys, merchantSales: dateKeys, products: ['productId', 'cursor', 'limit'],
  orderDetail: ['orderId'], tenantEvents: dateKeys, customerHistory: ['customerId', ...historyKeys],
  topProducts: [...dateKeys, 'limit', 'offset'],
};

export function ensure(ok, message) {
  if (!ok) throw new Error(message);
}

function dateRange(column, {from, to}) {
  const parts = [], params = [];
  for (const value of [from, to]) {
    if (value === undefined) continue;
    ensure(typeof value === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(value) &&
      Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value, 'Invalid date');
  }
  ensure(!from || !to || from <= to, 'Reversed dates');
  if (from) { parts.push(column + ' >= ?'); params.push(from); }
  if (to && to !== '9999-12-31') { parts.push(column + ' < DATE_ADD(?, INTERVAL 1 DAY)'); params.push(to); }
  return [parts.length ? ' AND ' + parts.join(' AND ') : '', params];
}

export function queryPlan(name, args = {}) {
  const scoped = local.includes(name);
  ensure(scoped || global.includes(name), 'Unknown query');
  const a = Object.freeze({...args});
  const keys = [...(options[name] ?? dateKeys)];
  if (scoped) keys.push('tenantId', 'userId', ...(name === 'tenantEvents' ? [] : ['storeId']));
  ensure(Object.keys(a).every(k => keys.includes(k)), 'Unexpected parameter');
  for (const key of keys) {
    if (!key.endsWith('Id') && key !== 'cursor') continue;
    if (['cursor', 'productId'].includes(key) && !Object.hasOwn(a, key)) continue;
    shardForTenant(a[key]); // same canonical unsigned ID domain for every bound identifier
  }
  const {limit = name === 'topProducts' ? 10 : 20, offset = 0} = a;
  ensure(Number.isInteger(limit) && limit > 0 && limit <= 100 && Number.isSafeInteger(offset)
    && offset >= 0 && offset <= 100000, 'Invalid page');
  ensure(a.status === undefined || statuses.includes(a.status), 'Invalid order status');
  const [dates, range] = dateRange(['tenantEvents','eventCounts'].includes(name) ? 'e.event_time' : 'o.placed_at', a);
  const pair = [a.tenantId, a.storeId];
  const statements = [];
  function add(key, sql, params, columns) {
    ensure(sql.startsWith('SELECT ') && !sql.includes(';') && sql.split('?').length - 1 === params.length,
      'Invalid statement');
    statements.push(Object.freeze({key, sql, params: Object.freeze(params), columns: Object.freeze(columns.split(' '))}));
  }
  if (scoped) {
    const store = name !== 'tenantEvents';
    add('scope', 'SELECT m.tenant_id AS tenantId' + (store ? ',s.id AS storeId' : '') +
      " FROM tenant_memberships m JOIN tenants t ON t.id=m.tenant_id AND t.status='active'" +
      " JOIN users u ON u.id=m.user_id AND u.status='active'" +
      (store ? ' JOIN stores s ON s.tenant_id=m.tenant_id' : '') +
      " WHERE m.role IN ('owner','seller') AND m.tenant_id=" + uint + ' AND m.user_id=' + uint +
      (store ? ' AND s.id=' + uint : ''), [a.tenantId, a.userId, ...(store ? [a.storeId] : [])],
      store ? 'tenantId storeId' : 'tenantId');
  }
  const orderCols = 'tenantId storeId orderId customerId status paymentStatus currency total placedAt';
  switch (name) {
    case 'customerHistory':
    case 'merchantHistory':
      add(name, 'SELECT ' + fields + ' FROM orders o JOIN stores s ON s.tenant_id=o.tenant_id AND s.id=o.store_id WHERE ' +
        (scoped ? scope : 'o.customer_id=' + uint) + (a.cursor ? ' AND o.id<' + uint : '') +
        (a.status ? ' AND o.status=?' : '') + ' ORDER BY o.id DESC LIMIT ?',
        [...(scoped ? pair : [a.customerId]), ...(a.cursor ? [a.cursor] : []), ...(a.status ? [a.status] : []), limit + 1], orderCols);
      break;
    case 'merchantSales':
      ensure(a.from && a.to && Date.parse(a.to) - Date.parse(a.from) <= 365 * 86400000, 'Provide 1–366 days');
      add(name, 'SELECT o.currency,o.status,' + count + ',' + gross +
        ",CAST(SUM(CASE WHEN o.payment_status='paid' THEN o.total_amount ELSE 0 END) AS CHAR) AS paid" +
        ' FROM orders o WHERE ' + scope + dates + ' GROUP BY o.currency,o.status ORDER BY o.currency,o.status',
        [...pair, ...range], 'currency status n gross paid');
      break;
    case 'products':
      ensure(!a.productId || !a.cursor, 'Conflicting product filters');
      add(name, 'SELECT p.tenant_id AS tenantId,p.store_id AS storeId,p.id AS productId,p.name,p.currency,' +
        'CAST(p.price AS CHAR) AS price,p.active,i.quantity_on_hand AS onHand,i.reserved_quantity AS reserved,' +
        '(i.quantity_on_hand-i.reserved_quantity) AS available FROM products p LEFT JOIN inventory i' +
        ' ON i.tenant_id=p.tenant_id AND i.store_id=p.store_id AND i.product_id=p.id' +
        ' WHERE p.tenant_id=' + uint + ' AND p.store_id=' + uint +
        (a.productId ? ' AND p.id=' + uint : a.cursor ? ' AND p.id>' + uint : '') + ' ORDER BY p.id LIMIT ?',
        [...pair, ...((a.productId || a.cursor) ? [a.productId ?? a.cursor] : []), a.productId ? 1 : limit + 1],
        'tenantId storeId productId name currency price active onHand reserved available');
      break;
    case 'orderDetail': {
      const where = ' WHERE ' + scope + ' AND o.id=' + uint;
      const params = [...pair, a.orderId];
      add(name, 'SELECT ' + fields + ' FROM orders o' + where, params, orderCols);
      add('items', 'SELECT o.tenant_id AS tenantId,o.store_id AS storeId,o.id AS orderId,i.id AS itemId,' +
        'i.product_id AS productId,i.quantity,i.currency,CAST(i.unit_price AS CHAR) AS price,' +
        'CAST(i.line_total AS CHAR) AS total FROM orders o JOIN order_items i ON ' + itemJoin + where +
        ' ORDER BY i.id', params, 'tenantId storeId orderId itemId productId quantity currency price total');
      add('payments', 'SELECT o.tenant_id AS tenantId,o.store_id AS storeId,o.id AS orderId,p.id AS paymentId,' +
        'p.method,p.status AS paymentState,p.currency,CAST(p.amount AS CHAR) AS amount FROM orders o' +
        ' JOIN payments p ON p.order_id=o.id' + where + ' ORDER BY p.id', params,
        'tenantId storeId orderId paymentId method paymentState currency amount');
      break;
    }
    case 'tenantEvents':
      add(name, 'SELECT e.event_type AS eventType,' + count + ' FROM events e WHERE e.tenant_id=' +
        uint + dates + ' GROUP BY e.event_type ORDER BY e.event_type', [a.tenantId, ...range], 'eventType n');
      break;
    case 'orderCounts':
      add(name, 'SELECT o.status,' + count + ' FROM orders o WHERE 1=1' + dates + ' GROUP BY o.status', range, 'status n');
      break;
    case 'averageOrder':
    case 'revenue':
      add(name, 'SELECT o.currency,' + count + ',CAST(SUM(o.total_amount) AS CHAR) AS gross' +
        " FROM orders o WHERE o.status<>'cancelled'" + dates + ' GROUP BY o.currency', range, 'currency n gross');
      break;
    case 'daily':
      add(name, 'SELECT ' + day + ' AS orderDay,o.currency,' + count + ',' + gross +
        ' FROM orders o WHERE 1=1' + dates + ' GROUP BY ' + day + ',o.currency', range, 'orderDay currency n gross');
      break;
    case 'topProducts':
      add(name, 'SELECT i.tenant_id AS tenantId,i.store_id AS storeId,i.product_id AS productId,p.name,i.currency,' +
        'CAST(SUM(i.quantity) AS CHAR) AS units,CAST(SUM(i.line_total) AS CHAR) AS gross' +
        ' FROM orders o JOIN order_items i ON ' + itemJoin +
        ' JOIN products p ON p.id=i.product_id AND p.store_id=i.store_id AND p.tenant_id=i.tenant_id' +
        " WHERE o.status<>'cancelled'" + dates +
        ' GROUP BY i.tenant_id,i.store_id,i.product_id,p.name,i.currency' +
        ' ORDER BY SUM(i.quantity) DESC,i.product_id,i.currency LIMIT ?', [...range, limit + offset],
        'tenantId storeId productId name currency units gross');
      break;
    case 'distinctBuyers':
      add(name, "SELECT DISTINCT o.customer_id AS customerId FROM orders o WHERE o.status<>'cancelled'" + dates,
        range, 'customerId');
      break;
    case 'eventCounts':
      add(name, "SELECT IF(e.tenant_id IS NULL,'global','tenant') AS ownership,e.event_type AS eventType," +
        count + ' FROM events e WHERE 1=1' + dates + ' GROUP BY ownership,e.event_type', range, 'ownership eventType n');
      break;
  }
  const shards = scoped ? [shardForTenant(a.tenantId)] : [0, 1];
  return Object.freeze({name, args: a, limit, offset, shards: Object.freeze(shards), statements: Object.freeze(statements)});
}
