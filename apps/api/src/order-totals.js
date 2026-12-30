// Daily order totals and product sales for the admin overview and the merchant sales report (proposal 020).
//
// Triggers on orders append every change to order_total_changes, in the transaction that makes the change. So at any
// moment the answer is the daily rows plus order_total_changes, and one statement that reads both is exact, also for
// today and for old orders whose status changes. A refresh only moves changes into the daily rows; it never decides
// whether an answer is right, only how many rows a report reads.
//
// The products of a changed order come from order_items, which are written with the order and never change afterwards. If
// items are updated or deleted by hand, triggers switch the totals off in the same transaction.
//
// The daily rows are used only while the fingerprint stored with them equals order_totals_guard(), the identity of the
// triggers. So a trigger that disappears, or was missing for a while, sends the very next report back to orders.
//   refresh, rebuild and invalidate write. verify never does. Only rebuild brings totals back into use.
import { inTransaction, notDeployed, oneAtATime } from './derived.js';

const lockName = 'matjari_order_totals';
// The triggers of 020: table, event, and SHA-256 of the body. tests/order-totals.test.js compares them with the SQL file.
export const triggers = {
  orders_totals_insert: ['orders', 'INSERT', '1b9e1c5c8ba2ce2ec710a5d534daadacd5a56511ec85ce50db663197907be733'],
  orders_totals_update: ['orders', 'UPDATE', '7138847250399a711a60d08aef8f967828c269cbc54979658fac945eb9fa346a'],
  orders_totals_delete: ['orders', 'DELETE', 'ff5288a99bc1a4829b5826d45b1ceb3f93c3e97d3409b732fa380b38ec9e58bc'],
  order_items_totals_update: ['order_items', 'UPDATE', '0bced3f2855c4b1d03a81b57df19694fa55e7f0060fcaae625891850f39c6c24'],
  order_items_totals_delete: ['order_items', 'DELETE', '7eb50bfa117832752d86eb1f6811af96c777b3db789af8179cea703cc1911d40'],
};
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

// What is wrong with the triggers, or null. They are only visible with the TRIGGER right on orders and order_items.
// The body must be exactly the released one. A program that sends the whole SQL file at once leaves a semicolon at the end of
// each trigger, and mysqldump then writes a backup that cannot be restored; release.sh does not.
async function triggerProblem(conn) {
  const [found] = await conn.query(`SELECT trigger_name AS name, event_object_table AS tableName, event_manipulation AS event, action_timing AS timing,
    SHA2(action_statement, 256) AS body FROM information_schema.triggers WHERE trigger_schema = DATABASE()`);
  const rows = new Map(found.map(row => [row.name, row])), names = Object.keys(triggers);
  const absent = names.filter(name => !rows.has(name));
  if (absent.length) return `${absent.join(', ')} missing, or this account has no TRIGGER right on orders and order_items`;
  const changed = names.filter(name => { const row = rows.get(name), [table, event, body] = triggers[name]; return row.tableName !== table || row.event !== event || row.timing !== 'AFTER' || row.body !== body; });
  return changed.length ? `${changed.join(', ')} differs from 020_order_report_totals.sql` : null;
}

// Why the API does not use the totals, or null if it does. Reads only.
async function unusedBecause(conn) {
  const [[state]] = await conn.query('SELECT fingerprint, rebuilt_at AS rebuiltAt, order_totals_guard() AS guard FROM order_totals_state WHERE id = 1');
  if (!state || (!state.fingerprint && !state.rebuiltAt)) return 'not built yet';
  if (!state.fingerprint) return 'switched off, by invalidate or because order_items were updated or deleted';
  return state.fingerprint === state.guard ? null : 'a trigger was dropped or created again since the last rebuild';
}
const notInUse = reason => new Error(`Daily order totals are not in use, reports read orders: ${reason}. Nothing was changed.`);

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
// repeat, to interrupt, and to run during orders and reports. It never repairs: totals that are not in use need a rebuild.
export async function refreshOrderTotals(conn, { batch = 5000, afterBatch = async () => {} } = {}) {
  return oneAtATime(conn, lockName, async () => {
    const reason = await triggerProblem(conn) ?? await unusedBecause(conn);
    if (reason) throw notInUse(`${reason}; run rebuild when the triggers are in place`);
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

// Counts all orders again and brings the totals into use: the first fill, and the only repair. Readers keep the old daily
// rows, or orders itself, until the commit.
export async function rebuildOrderTotals(conn) {
  return oneAtATime(conn, lockName, async () => {
    // Read before the snapshot: if a trigger changes from here on, the fingerprint no longer fits and the result is not used.
    const [[{ guard }]] = await conn.query('SELECT order_totals_guard() AS guard'), problem = await triggerProblem(conn);
    if (problem || !guard) throw notInUse(problem ?? 'order_totals_guard() does not see all triggers');
    return build(conn, guard);
  });
}

// Switches the totals off. Reports read orders until the next rebuild. Works with missing triggers, too.
export async function invalidateOrderTotals(conn) {
  const [result] = await conn.query('UPDATE order_totals_state SET fingerprint = NULL WHERE id = 1 AND fingerprint IS NOT NULL');
  return { invalidated: result.affectedRows === 1 };
}

// One snapshot contains the orders and exactly the changes that are already part of them. Plain reads take no locks on orders.
async function build(conn, guard) {
  const result = await snapshot(conn, '', async () => {
    // Locks the state row before the snapshot begins, at the first plain read below. A transaction that changed order_items has
    // locked it, too: either it is already committed and part of the snapshot, or it waits and switches the new totals off.
    await conn.query('INSERT INTO order_totals_state (id) VALUES (1) ON DUPLICATE KEY UPDATE fingerprint = NULL');
    const [changes] = await conn.query('SELECT CAST(id AS CHAR) AS id FROM order_total_changes');
    for (const table of ['order_daily_totals', 'product_daily_sales']) await conn.query(`DELETE FROM ${table}`);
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
    await conn.query('UPDATE order_totals_state SET fingerprint = ?, rebuilt_at = NOW(3), refreshed_at = NOW(3) WHERE id = 1', [guard]);
    return { rebuilt: true, totalRows, salesRows, movedChanges: changes.length };
  });
  // Until now the statistics describe empty tables, which made MySQL choose the wrong index.
  await conn.query('ANALYZE TABLE order_daily_totals, product_daily_sales, order_total_changes');
  return result;
}

const allStores = async conn => (await conn.query('SELECT CAST(tenant_id AS CHAR) AS tenant, CAST(id AS CHAR) AS store FROM stores ORDER BY tenant_id, id'))[0];

// Compares every daily row with orders and order_items, in one snapshot. Reads both tables completely. It changes nothing:
// the server refuses writes in this transaction. ready: the API uses the totals. reason: why not, or what else is wrong.
export async function verifyOrderTotals(conn) {
  const problem = await triggerProblem(conn);
  return snapshot(conn, 'WITH CONSISTENT SNAPSHOT, READ ONLY', async () => {
    const unused = await unusedBecause(conn), ready = !unused, reason = problem ?? unused;
    if (unused === 'not built yet') return { ready, reason, comparedRows: 0, differences: [] };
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
    return { ready, reason, comparedRows, differences: differences.slice(0, 20) };
  });
}

async function snapshot(conn, options, work) {
  await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  await conn.query(`START TRANSACTION ${options}`);
  try { const result = await work(); await conn.commit(); return result; } catch (error) { await conn.rollback(); throw error; }
}

// True only if the daily rows and the triggers belong together. False also while 020 is missing or this account has no rights
// on it: reports then read orders. The function reads the data dictionary as of the snapshot of the transaction.
const unavailable = new Set(['ER_SP_DOES_NOT_EXIST', 'ER_PROCACCESS_DENIED_ERROR', 'ER_NO_SUCH_USER']);
export async function orderTotalsReady(conn, onAbsent = () => {}) {
  try {
    return (await conn.execute('SELECT id FROM order_totals_state WHERE id = 1 AND fingerprint = order_totals_guard()'))[0].length === 1;
  } catch (error) {
    if (notDeployed(error) || unavailable.has(error.code)) { onAbsent(); return false; }
    throw error;
  }
}

// The same question for one running API. While 020 is not there, asking for its table would be one failed statement in every
// report, and the monitoring page would show database errors that are none. So the data dictionary is asked first, and
// "absent" is remembered for a minute: after a release the reports read orders for up to a minute longer, which is slower
// but never wrong. "Present" is never enough: then every report checks the fingerprint in its own snapshot, as before.
export function orderTotalsCheck({ clock = Date.now, keep = 60_000 } = {}) {
  let present = false, absentUntil = 0;
  return async conn => {
    if (!present) {
      if (clock() < absentUntil) return false;
      const [found] = await conn.execute("SELECT 1 AS present FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'order_totals_state'");
      if (!found.length) { absentUntil = clock() + keep; return false; }
      present = true;
    }
    return orderTotalsReady(conn, () => { present = false; absentUntil = clock() + keep; });
  };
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
