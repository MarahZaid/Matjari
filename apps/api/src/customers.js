import { withTransaction } from './transaction.js';

const fail = (res, status, error) =>
    res.status(status).json({ error });

async function findProfile(conn, userId) {
    const [rows] = await conn.execute(
        `SELECT
       CAST(u.id AS CHAR) AS userId,
       CAST(c.id AS CHAR) AS customerId,
       u.full_name AS fullName,
       u.email,
       c.phone
     FROM users u
     LEFT JOIN customers c ON c.user_id = u.id
     WHERE u.id = CAST(? AS UNSIGNED)
       AND u.status = 'active'
       AND u.platform_role = 'customer'`,
        [userId]
    );

    return rows[0] ?? null;
}

function validPhone(phone) {
    if (phone === null) return true;

    return (
        typeof phone === 'string' &&
        /^[+\d ()-]{5,30}$/.test(phone) &&
        phone.replace(/\D/g, '').length >= 5
    );
}

export function registerCustomers(app, db, auth) {
    function requireCustomer(req, res, next) {
        if (req.user.platformRole !== 'customer') {
            return fail(res, 403, 'Customer access required');
        }

        next();
    }

    // GET authenticated customer profile

    app.get(
        '/api/customer/profile',
        auth,
        requireCustomer,
        async (req, res) => {
            const profile = await findProfile(db, req.user.id);

            if (!profile) {
                return fail(res, 403, 'Customer account unavailable');
            }

            res.json({ profile });
        }
    );

    // Create or update customer profile

    app.patch(
        '/api/customer/profile',
        auth,
        requireCustomer,
        async (req, res) => {
            const body = req.body;

            if (
                !body ||
                typeof body !== 'object' ||
                Array.isArray(body) ||
                Object.keys(body).length !== 1 ||
                !Object.hasOwn(body, 'phone')
            ) {
                return fail(res, 400, 'Only the phone field is accepted');
            }

            const phone =
                typeof body.phone === 'string'
                    ? body.phone.trim()
                    : body.phone;

            if (!validPhone(phone)) {
                return fail(res, 400, 'Invalid phone number');
            }

            const outcome = await withTransaction(
                db,
                async conn => {
                    const [users] = await conn.execute(
                        `SELECT id
             FROM users
             WHERE id = CAST(? AS UNSIGNED)
               AND status = 'active'
               AND platform_role = 'customer'
             FOR UPDATE`,
                        [req.user.id]
                    );

                    if (!users.length) {
                        return {
                            rollback: true,
                            forbidden: true
                        };
                    }

                    await conn.execute(
                        `INSERT INTO customers (user_id, phone)
             VALUES (CAST(? AS UNSIGNED), ?)
             ON DUPLICATE KEY UPDATE phone = ?`,
                        [req.user.id, phone, phone]
                    );

                    const profile = await findProfile(
                        conn,
                        req.user.id
                    );

                    if (!profile) {
                        throw new Error('Customer profile unavailable');
                    }

                    return { profile };
                }
            );

            if (outcome.forbidden) {
                return fail(res, 403, 'Customer account unavailable');
            }

            res.json(outcome);
        }
    );
}