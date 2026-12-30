import { dailyEventTotals, sealedThrough } from './event-rollup.js';
import { orderTotals, orderTotalsCheck } from './order-totals.js';
import { withTransaction } from './transaction.js';

function validDate(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function dateFilter(column, from, to) {
  const conditions = [];
  const params = [];
  if (from !== undefined) {
    conditions.push(`${column} >= ?`);
    params.push(from);
  }
  // The last MySQL DATETIME day already includes every remaining timestamp.
  if (to !== undefined && to !== '9999-12-31') {
    conditions.push(`${column} < DATE_ADD(?, INTERVAL 1 DAY)`);
    params.push(to);
  }
  return { sql: conditions.join(' AND '), params };
}

function validateDateRange(req, res, next) {
  const { from, to } = req.query;
  if ((from !== undefined && !validDate(from)) ||
      (to !== undefined && !validDate(to)) ||
      (from && to && from > to)) {
    return res.status(400).json({ error: 'Expected valid YYYY-MM-DD dates with from <= to' });
  }
  next();
}

const dayMs = 86_400_000;
const calendarDate = ms => new Date(ms).toISOString().slice(0, 10);

// Finished days come from the daily totals, if there are any. Reading them again in one transaction gives a single
// snapshot, so that a refresh or rebuild cannot change them in between. Otherwise every event is counted.
async function readEvents(db, from, summed, counted) {
  const usable = sealed => sealed && (from === undefined || from <= sealed);
  if (!usable(await sealedThrough(db))) return (await db.execute(...counted))[0];
  return withTransaction(db, async conn => {
    const sealed = await sealedThrough(conn);
    return (await conn.execute(...(usable(sealed) ? summed(sealed) : counted)))[0];
  });
}

// Orders per status and sales per currency, from one read of the daily order totals or, without them, of orders.
// position is the place of the status in its ENUM, which is how the report has always sorted it.
async function readOrders(db, totalsReady, totals, counted) {
  const read = async (conn, source) => (await conn.execute(
    `WITH cells AS (${source.sql})
     SELECT 'status' AS part, position, status AS name, SUM(n) AS n, NULL AS amount FROM cells GROUP BY position, status
     UNION ALL
     SELECT 'currency', 99, currency, NULL, CAST(SUM(amount) AS CHAR) FROM cells WHERE status <> 'cancelled' GROUP BY currency
     ORDER BY position, name`,
    source.params
  ))[0];
  if (!(await totalsReady(db))) return read(db, counted);
  // In one snapshot, so that the totals cannot be switched off between the check and the read.
  return withTransaction(db, async conn => read(conn, await totalsReady(conn) ? totals : counted));
}

export function registerAnalytics(app, db, auth, admin, totalsReady = orderTotalsCheck()) {
  app.get('/api/admin/analytics/trends', auth, admin, validateDateRange, async (req, res) => {
    // Use UTC for calendar arithmetic only. The MySQL DATETIME timezone convention
    // is unverified, so group event_time by its stored date without conversion.
    const to = req.query.to ?? calendarDate(Date.now());
    const end = Date.parse(to);
    const from = req.query.from ?? calendarDate(end - 29 * dayMs);
    const start = Date.parse(from);
    const days = (end - start) / dayMs + 1;
    if (!validDate(from) || days < 1 || days > 90) {
      return res.status(400).json({ error: 'Expected 1 to 90 calendar days within the MySQL DATETIME range' });
    }

    const events = dateFilter('event_time', from, to);
    const rows = await readEvents(db, from, sealed => {
      const totals = dailyEventTotals(sealed, from, to);
      return [`SELECT CAST(day AS CHAR) AS eventDate, SUM(n) AS count FROM (${totals.sql}) daily
        GROUP BY day ORDER BY day ASC`, totals.params];
    }, [
      // Group by the DATE value and format the few results; formatting every event first was slower.
      `SELECT CAST(day AS CHAR) AS eventDate, count FROM (
         SELECT DATE(event_time) AS day, COUNT(*) AS count
         FROM events WHERE ${events.sql}
         GROUP BY day) daily
       ORDER BY day ASC`,
      events.params
    ]);
    const counts = new Map(rows.map(row => [row.eventDate, Number(row.count)]));
    const dailyEvents = Array.from({ length: days }, (_, index) => {
      const date = calendarDate(start + index * dayMs);
      return { date, count: counts.get(date) ?? 0 };
    });
    const totalEvents = dailyEvents.reduce((total, day) => total + day.count, 0);
    res.json({ from, to, totalEvents, dailyEvents });
  });

  app.get('/api/admin/analytics/events', auth, admin, validateDateRange, async (req, res) => {
    const { from, to } = req.query;
    const events = dateFilter('event_time', from, to);
    const rows = await readEvents(db, from, sealed => {
      const totals = dailyEventTotals(sealed, from, to);
      return [`SELECT event_type AS eventType, SUM(n) AS count FROM (${totals.sql}) daily
        GROUP BY event_type ORDER BY event_type`, totals.params];
    }, [
      `SELECT event_type AS eventType, COUNT(*) AS count
       FROM events${events.sql ? ' WHERE ' + events.sql : ''}
       GROUP BY event_type
       ORDER BY event_type`,
      events.params
    ]);
    const eventsByType = rows.map(row => ({ eventType: row.eventType, count: Number(row.count) }));
    res.json({
      totalEvents: eventsByType.reduce((total, row) => total + row.count, 0),
      eventsByType
    });
  });

  app.get('/api/admin/analytics/overview', auth, admin, validateDateRange, async (req, res) => {
    const { from, to } = req.query;
    // Count customers by registration date and all order metrics by placement date.
    // Both bounds include the full calendar day as stored in MySQL.
    const customer = dateFilter('created_at', from, to);
    const order = dateFilter('placed_at', from, to);
    const [[customers]] = await db.execute(
      `SELECT COUNT(*) AS totalCustomers FROM customers${customer.sql ? ' WHERE ' + customer.sql : ''}`,
      customer.params
    );
    const orders = await readOrders(db, totalsReady, orderTotals({ from, to }), {
      sql: `SELECT status, currency, status + 0 AS position, COUNT(*) AS n, SUM(total_amount) AS amount
        FROM orders${order.sql ? ' WHERE ' + order.sql : ''} GROUP BY status, currency`,
      params: order.params
    });
    const ordersByStatus = orders.filter(row => row.part === 'status').map(row => ({ status: row.name, count: Number(row.n) }));
    // Sales represent non-cancelled order amounts, not confirmed payments.
    // Return each currency's exact decimal sum as a string.
    const salesByCurrency = orders.filter(row => row.part === 'currency').map(row => ({ currency: row.name, totalSales: row.amount }));

    res.json({
      totalCustomers: Number(customers.totalCustomers),
      totalOrders: ordersByStatus.reduce((total, row) => total + row.count, 0),
      ordersByStatus,
      salesByCurrency
    });
  });
}
