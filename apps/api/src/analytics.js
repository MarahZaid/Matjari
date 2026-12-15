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

export function registerAnalytics(app, db, auth, admin) {
  app.get('/api/admin/analytics/overview', auth, admin, async (req, res) => {
    const { from, to } = req.query;
    if ((from !== undefined && !validDate(from)) ||
        (to !== undefined && !validDate(to)) ||
        (from && to && from > to)) {
      return res.status(400).json({ error: 'Expected valid YYYY-MM-DD dates with from <= to' });
    }

    // Count customers by registration date and all order metrics by placement date.
    // Both bounds include the full calendar day as stored in MySQL.
    const customer = dateFilter('created_at', from, to);
    const order = dateFilter('placed_at', from, to);
    const [[customers]] = await db.execute(
      `SELECT COUNT(*) AS totalCustomers FROM customers${customer.sql ? ' WHERE ' + customer.sql : ''}`,
      customer.params
    );
    const [ordersByStatus] = await db.execute(
      `SELECT status, COUNT(*) AS count
       FROM orders${order.sql ? ' WHERE ' + order.sql : ''}
       GROUP BY status
       ORDER BY status`,
      order.params
    );

    // Sales represent non-cancelled order amounts, not confirmed payments.
    // Return each currency's exact decimal sum as a string.
    const [salesByCurrency] = await db.execute(
      `SELECT currency, CAST(SUM(total_amount) AS CHAR) AS totalSales
       FROM orders
       WHERE status <> ?${order.sql ? ' AND ' + order.sql : ''}
       GROUP BY currency
       ORDER BY currency`,
      ['cancelled', ...order.params]
    );

    res.json({
      totalCustomers: Number(customers.totalCustomers),
      totalOrders: ordersByStatus.reduce((total, row) => total + Number(row.count), 0),
      ordersByStatus: ordersByStatus.map(row => ({ status: row.status, count: Number(row.count) })),
      salesByCurrency
    });
  });
}
