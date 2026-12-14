import { withTransaction } from './transaction.js';

const fail = (res, status, error) =>
    res.status(status).json({ error });

const reject = (status, error) => ({
    rollback: true,
    status,
    error
});

const validId = value =>
    typeof value === 'string' &&
    /^[1-9]\d{0,19}$/.test(value) &&
    BigInt(value) <= 18446744073709551615n;

const addressFields = `
  CAST(id AS CHAR) AS id,
  label,
  recipient_name AS recipientName,
  line1,
  line2,
  city,
  country,
  postal_code AS postalCode,
  is_default AS isDefault
`;

function mapAddress(row) {
    return {
        ...row,
        isDefault: Boolean(row.isDefault)
    };
}

function normalizeAddress(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return null;
    }

    const limits = {
        label: 60,
        recipientName: 160,
        line1: 255,
        line2: 255,
        city: 120,
        country: 120,
        postalCode: 30
    };

    const required = new Set([
        'recipientName',
        'line1',
        'city',
        'country'
    ]);

    if (Object.keys(body).some(key => !Object.hasOwn(limits, key))) {
        return null;
    }

    const result = {};

    for (const [key, limit] of Object.entries(limits)) {
        const value = body[key];

        if (value === undefined || value === null) {
            if (required.has(key)) return null;

            result[key] = null;
            continue;
        }

        if (typeof value !== 'string') return null;

        const text = value.trim();

        if (
            [...text].length > limit ||
            (required.has(key) && !text) ||
            /\p{Surrogate}/u.test(text)
        ) {
            return null;
        }

        result[key] = text || null;
    }

    return result;
}

async function lockCustomer(conn, userId, create = false) {
    const [users] = await conn.execute(
        `SELECT id
     FROM users
     WHERE id = CAST(? AS UNSIGNED)
       AND status = 'active'
       AND platform_role = 'customer'
     FOR UPDATE`,
        [userId]
    );

    if (!users.length) {
        return reject(403, 'Customer account unavailable');
    }

    if (create) {
        await conn.execute(
            `INSERT INTO customers (user_id)
       VALUES (CAST(? AS UNSIGNED))
       ON DUPLICATE KEY UPDATE user_id = user_id`,
            [userId]
        );
    }

    const [customers] = await conn.execute(
        `SELECT CAST(id AS CHAR) AS id
     FROM customers
     WHERE user_id = CAST(? AS UNSIGNED)
     FOR UPDATE`,
        [userId]
    );

    if (!customers.length) {
        return reject(404, 'Customer profile not found');
    }

    return {
        customerId: customers[0].id
    };
}

async function findAddress(conn, customerId, addressId) {
    const [rows] = await conn.execute(
        `SELECT ${addressFields}
     FROM customer_addresses
     WHERE customer_id = CAST(? AS UNSIGNED)
       AND id = CAST(? AS UNSIGNED)
     FOR UPDATE`,
        [customerId, addressId]
    );

    return rows.length ? mapAddress(rows[0]) : null;
}

export function registerCustomerAddresses(app, db, auth) {
    const path = '/api/customer/addresses';

    function requireCustomer(req, res, next) {
        if (req.user.platformRole !== 'customer') {
            return fail(res, 403, 'Customer access required');
        }

        next();
    }

    const authorize = [auth, requireCustomer];

    // GET: list authenticated customer's addresses

    app.get(path, ...authorize, async (req, res) => {
        const [rows] = await db.execute(
            `SELECT
         CAST(a.id AS CHAR) AS id,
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
       JOIN users u ON u.id = c.user_id
       WHERE u.id = CAST(? AS UNSIGNED)
         AND u.status = 'active'
         AND u.platform_role = 'customer'
       ORDER BY a.is_default DESC, a.id ASC`,
            [req.user.id]
        );

        res.json({
            addresses: rows.map(mapAddress)
        });
    });

    // POST: create an address

    app.post(path, ...authorize, async (req, res) => {
        const input = normalizeAddress(req.body);

        if (!input) {
            return fail(res, 400, 'Invalid address fields');
        }

        const outcome = await withTransaction(db, async conn => {
            const scope = await lockCustomer(conn, req.user.id, true);

            if (scope.error) return scope;

            const { customerId } = scope;

            const [defaults] = await conn.execute(
                `SELECT id
         FROM customer_addresses
         WHERE customer_id = CAST(? AS UNSIGNED)
           AND is_default = 1
         LIMIT 1
         FOR UPDATE`,
                [customerId]
            );

            const isDefault = defaults.length === 0;

            await conn.execute(
                `INSERT INTO customer_addresses (
           customer_id,
           label,
           recipient_name,
           line1,
           line2,
           city,
           country,
           postal_code,
           is_default
         ) VALUES (
           CAST(? AS UNSIGNED), ?, ?, ?, ?, ?, ?, ?, ?
         )`,
                [
                    customerId,
                    input.label,
                    input.recipientName,
                    input.line1,
                    input.line2,
                    input.city,
                    input.country,
                    input.postalCode,
                    Number(isDefault)
                ]
            );

            const [[row]] = await conn.execute(
                `SELECT ${addressFields}
         FROM customer_addresses
         WHERE customer_id = CAST(? AS UNSIGNED)
           AND id = LAST_INSERT_ID()`,
                [customerId]
            );

            return {
                address: mapAddress(row)
            };
        });

        if (outcome.error) {
            return fail(res, outcome.status, outcome.error);
        }

        res.status(201).json(outcome);
    });

    // PUT: replace address details

    app.put(`${path}/:addressId`, ...authorize, async (req, res) => {
        const { addressId } = req.params;
        const input = normalizeAddress(req.body);

        if (!validId(addressId) || !input) {
            return fail(res, 400, 'Invalid address ID or fields');
        }

        const outcome = await withTransaction(db, async conn => {
            const scope = await lockCustomer(conn, req.user.id);

            if (scope.error) return scope;

            const { customerId } = scope;

            const existing = await findAddress(
                conn,
                customerId,
                addressId
            );

            if (!existing) {
                return reject(404, 'Address not found');
            }

            await conn.execute(
                `UPDATE customer_addresses
         SET label = ?,
             recipient_name = ?,
             line1 = ?,
             line2 = ?,
             city = ?,
             country = ?,
             postal_code = ?
         WHERE customer_id = CAST(? AS UNSIGNED)
           AND id = CAST(? AS UNSIGNED)`,
                [
                    input.label,
                    input.recipientName,
                    input.line1,
                    input.line2,
                    input.city,
                    input.country,
                    input.postalCode,
                    customerId,
                    addressId
                ]
            );

            return {
                address: await findAddress(conn, customerId, addressId)
            };
        });

        if (outcome.error) {
            return fail(res, outcome.status, outcome.error);
        }

        res.json(outcome);
    });

    // PUT: set default address

    app.put(
        `${path}/:addressId/default`,
        ...authorize,
        async (req, res) => {
            const { addressId } = req.params;

            if (!validId(addressId)) {
                return fail(res, 400, 'Invalid address ID');
            }

            const outcome = await withTransaction(db, async conn => {
                const scope = await lockCustomer(conn, req.user.id);

                if (scope.error) return scope;

                const { customerId } = scope;

                const existing = await findAddress(
                    conn,
                    customerId,
                    addressId
                );

                if (!existing) {
                    return reject(404, 'Address not found');
                }

                await conn.execute(
                    `UPDATE customer_addresses
           SET is_default = CASE
             WHEN id = CAST(? AS UNSIGNED) THEN 1
             ELSE 0
           END
           WHERE customer_id = CAST(? AS UNSIGNED)`,
                    [addressId, customerId]
                );

                return {
                    address: await findAddress(conn, customerId, addressId)
                };
            });

            if (outcome.error) {
                return fail(res, outcome.status, outcome.error);
            }

            res.json(outcome);
        }
    );

    // DELETE: remove an owned address

    app.delete(
        `${path}/:addressId`,
        ...authorize,
        async (req, res) => {
            const { addressId } = req.params;

            if (!validId(addressId)) {
                return fail(res, 400, 'Invalid address ID');
            }

            const outcome = await withTransaction(db, async conn => {
                const scope = await lockCustomer(conn, req.user.id);

                if (scope.error) return scope;

                const { customerId } = scope;

                const existing = await findAddress(
                    conn,
                    customerId,
                    addressId
                );

                if (!existing) {
                    return reject(404, 'Address not found');
                }

                await conn.execute(
                    `DELETE FROM customer_addresses
           WHERE customer_id = CAST(? AS UNSIGNED)
             AND id = CAST(? AS UNSIGNED)`,
                    [customerId, addressId]
                );

                if (existing.isDefault) {
                    await conn.execute(
                        `UPDATE customer_addresses
             SET is_default = 1
             WHERE customer_id = CAST(? AS UNSIGNED)
             ORDER BY id ASC
             LIMIT 1`,
                        [customerId]
                    );
                }

                return { deleted: true };
            });

            if (outcome.error) {
                return fail(res, outcome.status, outcome.error);
            }

            res.status(204).end();
        }
    );
}