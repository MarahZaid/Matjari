import { recordEvent } from './events.js';
import { withTransaction } from './transaction.js';

const MAX_QUANTITY = 4294967295;
const MAX_CART_ITEMS = 100;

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

const validQuantity = value =>
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_QUANTITY;

function validBody(body, fields) {
    return body &&
        typeof body === 'object' &&
        !Array.isArray(body) &&
        Object.keys(body).length === fields.length &&
        fields.every(field => Object.hasOwn(body, field));
}

export async function lockCart(conn, userId, create = false) {
    // Lock and recheck the authenticated user.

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

    // Create customer profile if required.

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
        return { cartId: null };
    }

    const customerId = customers[0].id;

    // Create cart if required.

    if (create) {
        await conn.execute(
            `INSERT INTO carts (customer_id)
       VALUES (CAST(? AS UNSIGNED))
       ON DUPLICATE KEY UPDATE customer_id = customer_id`,
            [customerId]
        );
    }

    const [carts] = await conn.execute(
        `SELECT CAST(id AS CHAR) AS id
     FROM carts
     WHERE customer_id = CAST(? AS UNSIGNED)
     FOR UPDATE`,
        [customerId]
    );

    return {
        customerId,
        cartId: carts[0]?.id ?? null
    };
}
async function lockPurchasableProduct(conn, productId) {
    // Discover the product scope.

    const [[scope]] = await conn.execute(
        `SELECT
       CAST(tenant_id AS CHAR) AS tenantId,
       CAST(store_id AS CHAR) AS storeId
     FROM products
     WHERE id = CAST(? AS UNSIGNED)`,
        [productId]
    );

    if (!scope) {
        return reject(404, 'Product not found');
    }

    const { tenantId, storeId } = scope;

    // Follow the existing inventory locking hierarchy.

    const [[tenant]] = await conn.execute(
        `SELECT status
     FROM tenants
     WHERE id = CAST(? AS UNSIGNED)
     FOR SHARE`,
        [tenantId]
    );

    if (tenant?.status !== 'active') {
        return reject(409, 'Product unavailable');
    }

    const [[store]] = await conn.execute(
        `SELECT status
     FROM stores
     WHERE tenant_id = CAST(? AS UNSIGNED)
       AND id = CAST(? AS UNSIGNED)
     FOR SHARE`,
        [tenantId, storeId]
    );

    if (store?.status !== 'active') {
        return reject(409, 'Product unavailable');
    }

    const [[product]] = await conn.execute(
        `SELECT active
     FROM products
     WHERE tenant_id = CAST(? AS UNSIGNED)
       AND store_id = CAST(? AS UNSIGNED)
       AND id = CAST(? AS UNSIGNED)
     FOR SHARE`,
        [tenantId, storeId, productId]
    );

    if (!product || !Number(product.active)) {
        return reject(409, 'Product unavailable');
    }

    const [[inventory]] = await conn.execute(
        `SELECT
       quantity_on_hand AS quantityOnHand,
       reserved_quantity AS reservedQuantity
     FROM inventory
     WHERE tenant_id = CAST(? AS UNSIGNED)
       AND store_id = CAST(? AS UNSIGNED)
       AND product_id = CAST(? AS UNSIGNED)
     FOR SHARE`,
        [tenantId, storeId, productId]
    );

    if (!inventory) {
        return reject(409, 'Product inventory unavailable');
    }

    return {
        tenantId,
        storeId,
        availableQuantity:
            inventory.quantityOnHand -
            inventory.reservedQuantity
    };
}

async function touchCart(conn, cartId) {
    await conn.execute(
        `UPDATE carts
     SET updated_at = CURRENT_TIMESTAMP(3)
     WHERE id = CAST(? AS UNSIGNED)`,
        [cartId]
    );
}
function toMinorUnits(price) {
    return BigInt(price.replace('.', ''));
}

function fromMinorUnits(value) {
    const whole = value / 100n;
    const fraction = (value % 100n)
        .toString()
        .padStart(2, '0');

    return `${whole}.${fraction}`;
}

async function readCart(db, userId) {
    const [rows] = await db.execute(
        `SELECT
       CAST(ca.id AS CHAR) AS cartId,
       CAST(ci.id AS CHAR) AS itemId,
       CAST(ci.product_id AS CHAR) AS productId,
       CAST(ci.tenant_id AS CHAR) AS tenantId,
       CAST(ci.store_id AS CHAR) AS storeId,
       ci.quantity,
       p.name,
       p.sku,
       CAST(p.price AS CHAR) AS price,
       p.currency,
       p.active AS productActive,
       s.name AS storeName,
       s.slug AS storeSlug,
       s.status AS storeStatus,
       t.status AS tenantStatus,
       i.quantity_on_hand AS quantityOnHand,
       i.reserved_quantity AS reservedQuantity,
       (SELECT CAST(m.id AS CHAR) FROM product_media m
        WHERE m.tenant_id=ci.tenant_id AND m.store_id=ci.store_id AND m.product_id=ci.product_id
        ORDER BY m.position LIMIT 1) AS primaryImageId
     FROM users u

     LEFT JOIN customers c
       ON c.user_id = u.id

     LEFT JOIN carts ca
       ON ca.customer_id = c.id

     LEFT JOIN cart_items ci
       ON ci.cart_id = ca.id

     LEFT JOIN products p
       ON p.tenant_id = ci.tenant_id
       AND p.store_id = ci.store_id
       AND p.id = ci.product_id

     LEFT JOIN stores s
       ON s.tenant_id = ci.tenant_id
       AND s.id = ci.store_id

     LEFT JOIN tenants t
       ON t.id = ci.tenant_id

     LEFT JOIN inventory i
       ON i.tenant_id = ci.tenant_id
       AND i.store_id = ci.store_id
       AND i.product_id = ci.product_id

     WHERE u.id = CAST(? AS UNSIGNED)
       AND u.status = 'active'
       AND u.platform_role = 'customer'

     ORDER BY ci.id ASC`,
        [userId]
    );

    if (!rows.length) return null;

    const items = [];
    const totals = new Map();

    for (const row of rows) {
        if (row.itemId === null) continue;

        const availableQuantity =
            row.quantityOnHand === null
                ? 0
                : row.quantityOnHand - row.reservedQuantity;

        const purchasable =
            Boolean(row.productActive) &&
            row.storeStatus === 'active' &&
            row.tenantStatus === 'active' &&
            availableQuantity >= row.quantity;

        const lineTotal =
            toMinorUnits(row.price) * BigInt(row.quantity);

        totals.set(
            row.currency,
            (totals.get(row.currency) ?? 0n) + lineTotal
        );

        items.push({
            id: row.itemId,
            productId: row.productId,
            tenantId: row.tenantId,
            storeId: row.storeId,
            storeName: row.storeName,
            storeSlug: row.storeSlug,
            name: row.name,
            sku: row.sku,
            primaryImage: row.primaryImageId && row.productActive && row.storeStatus === 'active' && row.tenantStatus === 'active'
                ? { id: row.primaryImageId, url: `/api/products/${row.productId}/media/${row.primaryImageId}` } : null,
            quantity: row.quantity,
            unitPrice: row.price,
            currency: row.currency,
            availableQuantity,
            purchasable,
            lineTotal: fromMinorUnits(lineTotal)
        });
    }

    return {
        cartId: rows[0].cartId,

        items,

        itemCount: items.reduce(
            (total, item) => total + item.quantity,
            0
        ),

        totals: [...totals.entries()].map(
            ([currency, amount]) => ({
                currency,
                amount: fromMinorUnits(amount)
            })
        ),

        canCheckout:
            items.length > 0 &&
            items.every(item => item.purchasable)
    };
}
export function registerCart(app, db, auth, redis = null) {
    const path = '/api/cart';

    function requireCustomer(req, res, next) {
        if (req.user.platformRole !== 'customer') {
            return fail(res, 403, 'Customer access required');
        }

        next();
    }

    const authorize = [auth, requireCustomer];

    // GET: Read shopping cart.

    app.get(path, ...authorize, async (req, res) => {
        const cart = redis
            ? await redis.getCart(
                req.user.id,
                () => readCart(db, req.user.id)
            )
            : await readCart(db, req.user.id);

        if (!cart) {
            return fail(res, 403, 'Customer account unavailable');
        }

        res.json({ cart });
    });

    // POST: Add quantity.
    // PATCH: Replace quantity.

    async function changeItem(req, res, adding) {
        const body = req.body;

        const productId = adding
            ? body?.productId
            : req.params.productId;

        const expectedFields = adding
            ? ['productId', 'quantity']
            : ['quantity'];

        if (
            !validBody(body, expectedFields) ||
            !validId(productId) ||
            !validQuantity(body.quantity)
        ) {
            return fail(res, 400, 'Invalid product or quantity');
        }

        const outcome = await withTransaction(
            db,
            async conn => {
                const scope = await lockCart(
                    conn,
                    req.user.id,
                    adding
                );

                if (scope.error) return scope;

                const { cartId } = scope;

                if (!cartId) {
                    return reject(404, 'Cart item not found');
                }

                const [[existing]] = await conn.execute(
                    `SELECT quantity
           FROM cart_items
           WHERE cart_id = CAST(? AS UNSIGNED)
             AND product_id = CAST(? AS UNSIGNED)
           FOR UPDATE`,
                    [cartId, productId]
                );

                if (!adding && !existing) {
                    return reject(404, 'Cart item not found');
                }

                if (adding && !existing) {
                    const [items] = await conn.execute(
                        `SELECT id
             FROM cart_items
             WHERE cart_id = CAST(? AS UNSIGNED)
             LIMIT 100
             FOR UPDATE`,
                        [cartId]
                    );

                    if (items.length >= MAX_CART_ITEMS) {
                        return reject(409, 'Cart item limit reached');
                    }
                }

                const nextQuantity = adding
                    ? (existing?.quantity ?? 0) + body.quantity
                    : body.quantity;

                if (!validQuantity(nextQuantity)) {
                    return reject(409, 'Quantity exceeds allowed limit');
                }

                const product = await lockPurchasableProduct(
                    conn,
                    productId
                );

                if (product.error) return product;

                if (nextQuantity > product.availableQuantity) {
                    return reject(409, 'Insufficient available stock');
                }

                if (existing) {
                    await conn.execute(
                        `UPDATE cart_items
             SET quantity = ?
             WHERE cart_id = CAST(? AS UNSIGNED)
               AND product_id = CAST(? AS UNSIGNED)`,
                        [nextQuantity, cartId, productId]
                    );
                } else {
                    await conn.execute(
                        `INSERT INTO cart_items (
               cart_id,
               tenant_id,
               store_id,
               product_id,
               quantity
             ) VALUES (?, ?, ?, ?, ?)`,
                        [
                            cartId,
                            product.tenantId,
                            product.storeId,
                            productId,
                            nextQuantity
                        ]
                    );
                }

                await touchCart(conn, cartId);
                if (adding) await recordEvent(conn, 'add_to_cart', {
                    tenantId: product.tenantId, storeId: product.storeId,
                    metadata: { productId, quantity: body.quantity }
                });

                return {
                    item: {
                        productId,
                        quantity: nextQuantity
                    }
                };
            }
        );

        if (outcome.error) {
            return fail(res, outcome.status, outcome.error);
        }
        await redis?.invalidateCart(req.user.id);
        res.status(adding ? 201 : 200).json(outcome);
    }

    app.post(
        `${path}/items`,
        ...authorize,
        (req, res) => changeItem(req, res, true)
    );

    app.patch(
        `${path}/items/:productId`,
        ...authorize,
        (req, res) => changeItem(req, res, false)
    );

    // DELETE: Remove a product or clear the entire cart.

    async function removeItems(req, res, clearAll) {
        const { productId } = req.params;

        if (!clearAll && !validId(productId)) {
            return fail(res, 400, 'Invalid product ID');
        }

        const outcome = await withTransaction(
            db,
            async conn => {
                const scope = await lockCart(conn, req.user.id);

                if (scope.error) return scope;

                const { cartId } = scope;

                if (!cartId) return { deleted: true };

                const [result] = clearAll
                    ? await conn.execute(
                        `DELETE FROM cart_items
               WHERE cart_id = CAST(? AS UNSIGNED)`,
                        [cartId]
                    )
                    : await conn.execute(
                        `DELETE FROM cart_items
               WHERE cart_id = CAST(? AS UNSIGNED)
                 AND product_id = CAST(? AS UNSIGNED)`,
                        [cartId, productId]
                    );

                if (result.affectedRows > 0) {
                    await touchCart(conn, cartId);
                }

                return { deleted: true };
            }
        );

        if (outcome.error) {
            return fail(res, outcome.status, outcome.error);
        }
        await redis?.invalidateCart(req.user.id);
        res.status(204).end();
    }

    app.delete(
        `${path}/items/:productId`,
        ...authorize,
        (req, res) => removeItems(req, res, false)
    );

    app.delete(
        path,
        ...authorize,
        (req, res) => removeItems(req, res, true)
    );
}