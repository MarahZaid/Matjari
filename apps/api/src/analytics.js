export function registerAnalytics(app, db, auth, admin) {
  app.get('/api/admin/analytics/overview', auth, admin, async (req, res) => {
    const [[customers]] = await db.execute('SELECT COUNT(*) AS totalCustomers FROM customers');
    const [ordersByStatus] = await db.execute(
      `SELECT status, COUNT(*) AS count
       FROM orders
       GROUP BY status
       ORDER BY status`
    );

    // Sales represent non-cancelled order amounts, not confirmed payments.
    // Return each currency's exact decimal sum as a string.
    const [salesByCurrency] = await db.execute(
      `SELECT currency, CAST(SUM(total_amount) AS CHAR) AS totalSales
       FROM orders
       WHERE status <> ?
       GROUP BY currency
       ORDER BY currency`,
      ['cancelled']
    );

    res.json({
      totalCustomers: Number(customers.totalCustomers),
      totalOrders: ordersByStatus.reduce((total, row) => total + Number(row.count), 0),
      ordersByStatus: ordersByStatus.map(row => ({ status: row.status, count: Number(row.count) })),
      salesByCurrency
    });
  });
}
