export function registerCustomers(app, db, auth) {
  app.get('/api/customers/me', auth, async (req, res) => {
    if (req.user.platformRole !== 'customer') {
      return res.status(403).json({
        error: 'Customer access required'
      });
    }

    const [rows] = await db.execute(
      `SELECT
         c.id AS customerId,
         u.id AS userId,
         u.full_name AS fullName,
         u.email,
         c.phone
       FROM users u
       LEFT JOIN customers c ON c.user_id = u.id
       WHERE u.id = ?`,
      [req.user.id]
    );

    res.json({ customer: rows[0] });
  });
}
