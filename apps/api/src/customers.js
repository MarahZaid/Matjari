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


  app.patch('/api/customers/me', auth, async (req, res) => {
    if (req.user.platformRole !== 'customer') {
      return res.status(403).json({ error: 'Customer access required' });
    }

    const { phone } = req.body || {};

    if (
      phone !== null &&
      (typeof phone !== 'string' ||
        phone.length > 30 ||
        (phone.length > 0 && !/^[+0-9()\-\s]+$/.test(phone)))
    ) {
      return res.status(400).json({ error: 'Invalid phone number' });
    }

    if (phone === undefined) {
      return res.status(400).json({ error: 'Phone is required' });
    }

    const normalizedPhone =
      typeof phone === 'string' ? phone.trim() || null : null;

    await db.execute(
      `INSERT INTO customers (user_id, phone)
       VALUES (?, ?)
       ON DUPLICATE KEY UPDATE phone = ?`,
      [req.user.id, normalizedPhone, normalizedPhone]
    );

    res.json({
      message: 'Phone updated successfully',
      phone: normalizedPhone
    });
  });
}
