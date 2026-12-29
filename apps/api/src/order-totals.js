// Daily order totals and product sales for the admin overview and the merchant sales report (proposal 020).
//
// Triggers on orders append every change to order_total_changes, in the transaction that makes the change. So at any
// moment the answer is the daily rows plus order_total_changes, and one statement that reads both is exact, also for
// today and for old orders whose status changes. A refresh only moves changes into the daily rows; it never decides
// whether an answer is right, only how many rows a report reads.
//
// The products of a changed order come from order_items, which are written with the order and never change afterwards.
// After editing order_items by hand, run rebuild.
import { inTransaction, notDeployed, oneAtATime } from './derived.js';

const lockName = 'matjari_order_totals';
const triggers = ['orders_totals_delete', 'orders_totals_insert', 'orders_totals_update'];
const cell = 'tenant_id, store_id, order_date, status, payment_status, currency';
const day = column => `DATE_FORMAT(${column}, '%Y-%m-%d')`;

// The same daily rows, counted from the original tables for one store.
const liveTotals = `SELECT ${day('placed')} AS date, status, payment_status, currency, n, amount FROM (
  SELECT DATE(placed_at) AS placed, status, payment_status, currency, COUNT(*) AS n, CAST(SUM(total_amount) AS CHAR) AS amount
  FROM orders WHERE tenant_id = CAST(? AS UNSIGNED) AND store_id = CAST(? AS UNSIGNED) GROUP BY placed, status, payment_status, currency) x`;
const liveSales = `SELECT ${day('placed')} AS date, product_id, currency, n, amount FROM (
  SELECT DATE(o.placed_at) AS placed, i.product_id, i.currency, SUM(i.quantity) AS n, CAST(SUM(i.line_total) AS CHAR) AS amount
  FROM orders o JOIN order_items i ON i.tenant_id = o.tenant_id AND i.store_id = o.store_id AND i.order_id = o.id
  WHERE o.tenant_id = CAST(? AS UNSIGNED) AND o.store_id = CAST(? AS UNSIGNED) AND o.status <> 'cancelled'
  GROUP BY placed, i.product_id, i.currency) x`;

// Units and revenue in the changes: +1 or -1 times the items of the order. quantity is unsigned, so it is cast first.
const soldUnits = 'SUM(c.order_count * CAST(i.quantity AS SIGNED))', soldAmount = 'SUM(c.order_count * i.line_total)';
// Always from the few changes to their items: the statistics of a table that fills and empties may suggest the opposite.
const itemsOfChange = 'STRAIGHT_JOIN order_items i ON i.tenant_id = c.tenant_id AND i.store_id = c.store_id AND i.order_id = c.order_id';

// Without the triggers the totals would silently become wrong, so every maintenance command checks them first.
// They are only visible with the TRIGGER right on orders.
async function checkTriggers(conn) {
  const [found] = await conn.query("SELECT trigger_name AS name FROM information_schema.triggers WHERE event_object_schema = DATABASE() AND event_object_table = 'orders'");
  const names = new Set(found.map(row => row.name)), missing = triggers.filter(name => !names.has(name));
  if (!missing.length) return;
  await conn.query('DELETE FROM order_totals_state');
  throw new Error(`Daily order totals are switched off: ${missing.join(', ')} missing, or this account has no TRIGGER right on orders`);
}

// IDs as plain numbers. The driver would send them as quoted strings, and MySQL then compares every row with every ID.
const listOf = rows => rows.map(row => BigInt(row.id)).join(',');

// Removes exactly these changes. Changes committed after the IDs were read stay, whatever their ID is.
async function removeChanges(conn, rows) {
  for (let at = 0; at < rows.length; at += 5000) {
    // The hint keeps this from scanning the table, where it would wait for orders that are not committed yet.
    const part = rows.slice(at, at + 5000), [result] = await conn.query(`DELETE /*+ INDEX(order_total_changes ix_order_total_changes_id) */ FROM order_total_changes WHERE id IN (${listOf(part)})`);
    if (result.affectedRows !== part.length) throw new Error('Another process changed order_total_changes');
  }
}

// Moves the changes into the daily rows, in short transactions. Each one leaves every answer unchanged, so it is safe to
// repeat, to interrupt, and to run during orders and reports. Builds the daily rows first if they do not exist.
export async function refreshOrderTotals(conn, { batch = 5000, afterBatch = async () => {} } = {}) {
  return oneAtATime(conn, lockName, async () => {
    await checkTriggers(conn);
    const [state] = await conn.query('SELECT id FROM order_totals_state');
    if (!state.length) return build(conn);
    let moved = 0;
    for (let size = batch; size === batch;) {
      // READ COMMITTED: INSERT ... SELECT then takes no gap locks that new orders would have to wait for.
      await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      size = await inTransaction(conn, () => moveChanges(conn, batch));
      moved += size;
      await afterBatch(moved);
    }
    await conn.query('UPDATE order_totals_state SET refreshed_at = NOW(3) WHERE id = 1');
    return { movedChanges: moved };
  });
}

async function moveChanges(conn, batch) {
  const [rows] = await conn.query('SELECT CAST(id AS CHAR) AS id FROM order_total_changes ORDER BY id LIMIT ?', [batch]);
  if (!rows.length) return 0;
  const ids = listOf(rows);
  await conn.query(`INSERT INTO order_daily_totals (${cell}, order_count, amount)
    SELECT * FROM (SELECT ${cell}, SUM(order_count) AS n, SUM(amount) AS total FROM order_total_changes FORCE INDEX (ix_order_total_changes_id) WHERE id IN (${ids}) GROUP BY ${cell}) moved
    ON DUPLICATE KEY UPDATE order_count = order_daily_totals.order_count + moved.n, amount = order_daily_totals.amount + moved.total`);
  await conn.query(`INSERT INTO product_daily_sales (tenant_id, store_id, order_date, product_id, currency, units, amount)
    SELECT * FROM (SELECT c.tenant_id, c.store_id, c.order_date, i.product_id, i.currency, ${soldUnits} AS n, ${soldAmount} AS total
      FROM order_total_changes c FORCE INDEX (ix_order_total_changes_id) ${itemsOfChange} WHERE c.id IN (${ids}) AND c.status <> 'cancelled'
      GROUP BY c.tenant_id, c.store_id, c.order_date, i.product_id, i.currency HAVING n <> 0 OR total <> 0) moved
    ON DUPLICATE KEY UPDATE units = product_daily_sales.units + moved.n, amount = product_daily_sales.amount + moved.total`);
  await removeChanges(conn, rows);
  return rows.length;
}

// Counts all orders again. Readers keep the old daily rows, or orders itself, until the commit.
export async function rebuildOrderTotals(conn) {
  return oneAtATime(conn, lockName, async () => { await checkTriggers(conn); return build(conn); });
}

// One snapshot contains the orders and exactly the changes that are already part of them. Plain reads take no locks on orders.
async function build(conn) {
  const result = await snapshot(conn, async () => {
    const [changes] = await conn.query('SELECT CAST(id AS CHAR) AS id FROM order_total_changes');
    for (const table of ['order_totals_state', 'order_daily_totals', 'product_daily_sales']) await conn.query(`DELETE FROM ${table}`);
    const insert = async (table, columns, rows) => {
      for (let at = 0; at < rows.length; at += 2000) await conn.query(`INSERT INTO ${table} (${columns}) VALUES ?`, [rows.slice(at, at + 2000)]);
      return rows.length;
    };
    let totalRows = 0, salesRows = 0;
    for (const { tenant, store } of await allStores(conn)) {
      const [totals] = await conn.execute(liveTotals, [tenant, store]), [sales] = await conn.execute(liveSales, [tenant, store]);
      totalRows += await insert('order_daily_totals', `${cell}, order_count, amount`,
        totals.map(row => [tenant, store, row.date, row.status, row.payment_status, row.currency, row.n, row.amount]));
      salesRows += await insert('product_daily_sales', 'tenant_id, store_id, order_date, product_id, currency, units, amount',
        sales.map(row => [tenant, store, row.date, row.product_id, row.currency, row.n, row.amount]));
    }
    await removeChanges(conn, changes);
    await conn.query('INSERT INTO order_totals_state (id, rebuilt_at, refreshed_at) VALUES (1, NOW(3), NOW(3))');
    return { rebuilt: true, totalRows, salesRows, movedChanges: changes.length };
  });
  // Until now the statistics describe empty tables, which made MySQL choose the wrong index.
  await conn.query('ANALYZE TABLE order_daily_totals, product_daily_sales, order_total_changes');
  return result;
}

const allStores = async conn => (await conn.query('SELECT CAST(tenant_id AS CHAR) AS tenant, CAST(id AS CHAR) AS store FROM stores ORDER BY tenant_id, id'))[0];

// Compares every daily row with orders and order_items, in one snapshot. Reads both tables completely.
export async function verifyOrderTotals(conn) {
  await checkTriggers(conn);
  return snapshot(conn, async () => {
    const [state] = await conn.query('SELECT id FROM order_totals_state');
    if (!state.length) return { ready: false, comparedRows: 0, differences: [] };
    const differences = []; let comparedRows = 0;
    const compare = async (label, columns, current, live, scope) => {
      const read = async (sql, params) => new Map((await conn.execute(sql, params))[0].map(row =>
        [`${label} ${columns.map(name => row[name]).join(' ')}`.toLowerCase(), `${row.n} / ${row.amount}`]));
      const stored = await read(`SELECT ${day('order_date')} AS date, ${columns.slice(1).join(', ')}, n, CAST(amount AS CHAR) AS amount FROM (${current.sql}) x`, current.params);
      const real = await read(live, scope), keys = new Set([...stored.keys(), ...real.keys()]);
      comparedRows += keys.size;
      for (const key of keys) if (stored.get(key) !== real.get(key)) differences.push({ key, stored: stored.get(key) ?? null, orders: real.get(key) ?? null });
    };
    for (const { tenant, store } of await allStores(conn)) {
      await compare(`${tenant}/${store}`, ['date', 'status', 'payment_status', 'currency'], orderTotals({ tenant, store }), liveTotals, [tenant, store]);
      await compare(`${tenant}/${store} product`, ['date', 'product_id', 'currency'], productSales({ tenant, store }, { daily: true }), liveSales, [tenant, store]);
    }
    return { ready: true, comparedRows, differences: differences.slice(0, 20) };
  });
}

async function snapshot(conn, work) {
  await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
  try { const result = await work(); await conn.commit(); return result; } catch (error) { await conn.rollback(); throw error; }
}

// False while the tables are missing, not readable, or not complete. Reports then read orders.
export async function orderTotalsReady(conn) {
  try {
    return (await conn.execute('SELECT id FROM order_totals_state WHERE id = 1'))[0].length === 1;
  } catch (error) {
    if (notDeployed(error)) return false;
    throw error;
  }
}

// The rows of one store, or of the platform, within the dates.
function filter({ tenant, store, from, to }, alias = '') {
  const conditions = [], params = [];
  if (tenant !== undefined) { conditions.push(`${alias}tenant_id = CAST(? AS UNSIGNED)`, `${alias}store_id = CAST(? AS UNSIGNED)`); params.push(tenant, store); }
  if (from !== undefined) { conditions.push(`${alias}order_date >= ?`); params.push(from); }
  if (to !== undefined) { conditions.push(`${alias}order_date <= ?`); params.push(to); }
  return { sql: conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '', params };
}

// The current totals as a derived table (order_date, status, payment_status, currency, position, n, amount), for one store
// or, without a scope, (status, currency, position, n, amount) for the platform. position is the place of the status in
// its ENUM: UNION turns the status into text, which sorts differently. Run it in the transaction that called orderTotalsReady.
export function orderTotals(scope = {}) {
  const where = filter(scope), one = scope.tenant !== undefined;
  const keys = one ? 'order_date, status, payment_status, currency' : 'status, currency';
  // The primary key starts with the store. The number of changes goes up and down, so statistics may mislead MySQL.
  const part = table => `SELECT ${keys}, status + 0 AS position, SUM(order_count) AS n, SUM(amount) AS amount
    FROM ${table}${one ? ' FORCE INDEX (PRIMARY)' : ''}${where.sql} GROUP BY ${keys}`;
  // A cell whose orders all moved on has the count zero. A report on orders would not show it either.
  return { sql: `SELECT ${keys}, position, SUM(n) AS n, SUM(amount) AS amount FROM (${part('order_daily_totals')} UNION ALL ${part('order_total_changes')}) parts
    GROUP BY ${keys}, position HAVING SUM(n) <> 0`, params: [...where.params, ...where.params] };
}

// Units and revenue per product and currency of one store, in the same way: (product_id, currency, n, amount).
export function productSales(scope, { daily = false } = {}) {
  const kept = filter(scope), changed = filter(scope, 'c.'), keys = `${daily ? 'order_date, ' : ''}product_id, currency`, changedKeys = `${daily ? 'c.order_date, ' : ''}i.product_id, i.currency`;
  return { sql: `SELECT ${keys}, SUM(n) AS n, SUM(amount) AS amount FROM (
      SELECT ${keys}, SUM(units) AS n, SUM(amount) AS amount FROM product_daily_sales${kept.sql} GROUP BY ${keys}
      UNION ALL
      SELECT ${changedKeys}, ${soldUnits}, ${soldAmount} FROM order_total_changes c FORCE INDEX (PRIMARY) ${itemsOfChange}${changed.sql} AND c.status <> 'cancelled' GROUP BY ${changedKeys}) parts
    GROUP BY ${keys} HAVING SUM(n) <> 0`, params: [...kept.params, ...changed.params] };
}
