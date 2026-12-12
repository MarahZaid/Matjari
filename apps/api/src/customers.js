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

  app.get('/api/customers/me/addresses', auth, async (req, res) => {
    if (req.user.platformRole !== 'customer') {
      return res.status(403).json({ error: 'Customer access required' });
    }

    const [rows] = await db.execute(
      `SELECT
         a.id,
         a.label,
         a.recipient_name AS recipientName,
         a.line1,
         a.line2,
         a.city,
         a.country,
         a.postal_code AS postalCode,
         a.is_default AS isDefault
       FROM customer_addresses a
       JOIN customers c ON c.id = a.customer_id
       WHERE c.user_id = ?
       ORDER BY a.is_default DESC, a.id DESC`,
      [req.user.id]
    );

    res.json({ addresses: rows });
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

  app.post('/api/customers/me/addresses', auth, async (req, res) => {
    if (req.user.platformRole !== 'customer') {
      return res.status(403).json({ error: 'Customer access required' });
    }

    const body = req.body || {};

    const requiredFields = {
      recipientName: 160,
      line1: 255,
      city: 120,
      country: 120
    };

    for (const [field, maxLength] of Object.entries(requiredFields)) {
      if (
        typeof body[field] !== 'string' ||
        !body[field].trim() ||
        body[field].trim().length > maxLength
      ) {
        return res.status(400).json({
          error: `Invalid ${field}`
        });
      }
    }

    const optionalFields = {
      label: 60,
      line2: 255,
      postalCode: 30
    };

    for (const [field, maxLength] of Object.entries(optionalFields)) {
      if (
        body[field] != null &&
        (typeof body[field] !== 'string' ||
          body[field].trim().length > maxLength)
      ) {
        return res.status(400).json({
          error: `Invalid ${field}`
        });
      }
    }

    const values = {
      recipientName: body.recipientName.trim(),
      line1: body.line1.trim(),
      city: body.city.trim(),
      country: body.country.trim(),
      label: body.label?.trim() || null,
      line2: body.line2?.trim() || null,
      postalCode: body.postalCode?.trim() || null
    };

    const [result] = await db.execute(
      `INSERT INTO customer_addresses
        (customer_id, label, recipient_name, line1, line2,
         city, country, postal_code, is_default)
       SELECT c.id, ?, ?, ?, ?, ?, ?, ?, 0
       FROM customers c
       WHERE c.user_id = ?`,
      [
        values.label,
        values.recipientName,
        values.line1,
        values.line2,
        values.city,
        values.country,
        values.postalCode,
        req.user.id
      ]
    );

    if (result.affectedRows === 0) {
      return res.status(409).json({
        error: 'Customer profile must exist before adding an address'
      });
    }

    res.status(201).json({
      message: 'Address created successfully',
      addressId: String(result.insertId)
    });
  });
  app.patch('/api/customers/me/addresses/:addressId', auth, async (req, res) => {
    if (req.user.platformRole !== 'customer') {
      return res.status(403).json({ error: 'Customer access required' });
    }

    const { addressId } = req.params;

    if (!/^[1-9]\d*$/.test(addressId)) {
      return res.status(400).json({ error: 'Invalid address ID' });
    }

    const fields = {
      label: ['label', 60, false],
      recipientName: ['recipient_name', 160, true],
      line1: ['line1', 255, true],
      line2: ['line2', 255, false],
      city: ['city', 120, true],
      country: ['country', 120, true],
      postalCode: ['postal_code', 30, false]
    };

    const body = req.body || {};
    const updates = [];
    const values = [];

    for (const [field, value] of Object.entries(body)) {
      if (!Object.hasOwn(fields, field)) {
        return res.status(400).json({ error: `Unknown field: ${field}` });
      }

      const [column, maxLength, required] = fields[field];

      if (
        value !== null && typeof value !== 'string' ||
        required && (typeof value !== 'string' || !value.trim()) ||
        typeof value === 'string' && value.trim().length > maxLength
      ) {
        return res.status(400).json({ error: `Invalid ${field}` });
      }

      updates.push(`${column} = ?`);
      values.push(typeof value === 'string' ? value.trim() || null : null);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    const [result] = await db.execute(
      `UPDATE customer_addresses a
       JOIN customers c ON c.id = a.customer_id
       SET ${updates.join(', ')}
       WHERE a.id = ? AND c.user_id = ?`,
      [...values, addressId, req.user.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Address not found' });
    }

    res.json({ message: 'Address updated successfully' });
  });

  app.delete('/api/customers/me/addresses/:addressId', auth, async (req, res) => {
    if (req.user.platformRole !== 'customer') {
      return res.status(403).json({ error: 'Customer access required' });
    }

    const { addressId } = req.params;

    if (!/^[1-9]\d*$/.test(addressId)) {
      return res.status(400).json({ error: 'Invalid address ID' });
    }

    const [result] = await db.execute(
      `DELETE a
       FROM customer_addresses a
       JOIN customers c ON c.id = a.customer_id
       WHERE a.id = ? AND c.user_id = ?`,
      [addressId, req.user.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Address not found' });
    }

    res.json({ message: 'Address deleted successfully' });
  });

}
