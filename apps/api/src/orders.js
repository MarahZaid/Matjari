import { recordEvent } from './events.js';
import { withTransaction } from './transaction.js';
import { lockTenantMembership } from './tenant-lock.js';
import { merchantImage, primaryImageColumn, productImage } from './product-image.js';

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

const statuses = new Set([
    'pending',
    'confirmed',
    'processing',
    'shipped',
    'delivered',
    'cancelled'
]);

const transitions = {
    pending: ['confirmed', 'cancelled'],
    confirmed: ['processing', 'cancelled'],
    processing: ['shipped'],
    shipped: ['delivered'],
    delivered: [],
    cancelled: []
};

const orderFields = `
  CAST(o.id AS CHAR) AS id,
  CAST(o.tenant_id AS CHAR) AS tenantId,
  CAST(o.store_id AS CHAR) AS storeId,
  o.checkout_reference AS checkoutReference,
  o.status,
  o.payment_status AS paymentStatus,
  o.currency,
  CAST(o.subtotal AS CHAR) AS subtotal,
  CAST(o.shipping_amount AS CHAR) AS shippingAmount,
  CAST(o.total_amount AS CHAR) AS total,
  o.shipping_name AS shippingName,
  o.shipping_address AS shippingAddress,
  o.placed_at AS placedAt,
  o.updated_at AS updatedAt,
  s.name AS storeName
`;

// How many products of an order a list shows.
const PREVIEW_ITEMS = 3;
const COUNTED_ORDERS = 100;

// The product's present photo, next to the name and price recorded with the order.
// Every order item has exactly one product, store and tenant, so these joins never repeat an item.
const itemProductFields = `
  p.active,
  s.status AS storeStatus,
  t.status AS tenantStatus,
  ${primaryImageColumn('i', 'i.product_id')}
`;
const itemProductJoins = `
  JOIN products p
    ON p.tenant_id = i.tenant_id
    AND p.store_id = i.store_id
    AND p.id = i.product_id
  JOIN stores s
    ON s.tenant_id = i.tenant_id
    AND s.id = i.store_id
  JOIN tenants t ON t.id = i.tenant_id
`;

// Shoppers cannot open photos of a withdrawn product, so its buyers and its merchant get an address
// that needs their sign-in.
function itemImage(row, order, forMerchant) {
    const isPublic =
        Boolean(row.active) &&
        row.storeStatus === 'active' &&
        row.tenantStatus === 'active';

    if (forMerchant) {
        return merchantImage(
            { ...row, id: row.productId, active: isPublic },
            order.tenantId,
            order.storeId
        );
    }

    return productImage(
        row.productId,
        row.primaryImageKey,
        isPublic ? '/api' : `/api/customer/orders/${order.id}`
    );
}

// The first products of every listed order, in one query for the whole page.
async function addPreviews(conn, orders, forMerchant) {
    if (!orders.length) return orders;

    const scope = '(CAST(? AS UNSIGNED), CAST(? AS UNSIGNED), CAST(? AS UNSIGNED))';

    const [rows] = await conn.execute(
        `SELECT
       CAST(i.order_id AS CHAR) AS orderId,
       CAST(i.product_id AS CHAR) AS productId,
       i.product_name_snapshot AS name,
       i.itemCount,
       ${itemProductFields}
     FROM (
       SELECT id, tenant_id, store_id, order_id, product_id, product_name_snapshot,
         ROW_NUMBER() OVER (PARTITION BY order_id ORDER BY id) AS position,
         COUNT(*) OVER (PARTITION BY order_id) AS itemCount
       FROM order_items
       WHERE (tenant_id, store_id, order_id) IN (${orders.map(() => scope).join(', ')})
     ) i
     ${itemProductJoins}
     WHERE i.position <= ${PREVIEW_ITEMS}
     ORDER BY i.order_id, i.position`,
        orders.flatMap(order => [order.tenantId, order.storeId, order.id])
    );

    const byOrder = Map.groupBy(rows, row => row.orderId);

    return orders.map(order => {
        const items = byOrder.get(order.id) ?? [];

        return {
            ...order,
            itemCount: Number(items[0]?.itemCount ?? 0),
            itemPreview: items.map(row => ({
                productId: row.productId,
                name: row.name,
                primaryImage: itemImage(row, order, forMerchant)
            }))
        };
    });
}

function pagination(query) {
    const {
        limit = '20',
        cursor,
        status
    } = query;

    if (
        Object.keys(query).some(
            key => !['limit', 'cursor', 'status'].includes(key)
        ) ||
        typeof limit !== 'string' ||
        !/^(?:[1-9]\d?|100)$/.test(limit) ||
        (cursor !== undefined && !validId(cursor)) ||
        (status !== undefined && !statuses.has(status))
    ) {
        return null;
    }

    return {
        limit: Number(limit),
        cursor,
        status
    };
}

async function listOrders(conn, where, params, paging, forMerchant = false) {
    const conditions = [where];
    const values = [...params];

    if (paging.cursor) {
        conditions.push('o.id < CAST(? AS UNSIGNED)');
        values.push(paging.cursor);
    }

    if (paging.status) {
        conditions.push('o.status = ?');
        values.push(paging.status);
    }

    values.push(paging.limit + 1);

    const [orders] = await conn.execute(
        `SELECT ${orderFields}
     FROM orders o
     JOIN stores s
       ON s.tenant_id = o.tenant_id
       AND s.id = o.store_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY o.id DESC
     LIMIT ?`,
        values
    );

    const hasMore = orders.length > paging.limit;

    if (hasMore) orders.pop();

    return {
        orders: await addPreviews(conn, orders, forMerchant),
        nextCursor: hasMore ? orders.at(-1).id : null
    };
}

async function orderDetails(conn, where, params, forMerchant = false) {
    const [[order]] = await conn.execute(
        `SELECT ${orderFields}
     FROM orders o
     JOIN stores s
       ON s.tenant_id = o.tenant_id
       AND s.id = o.store_id
     WHERE ${where}`,
        params
    );

    if (!order) return null;

    const [items] = await conn.execute(
        `SELECT
       CAST(i.product_id AS CHAR) AS productId,
       i.product_name_snapshot AS name,
       i.sku_snapshot AS sku,
       CAST(i.unit_price AS CHAR) AS unitPrice,
       i.currency,
       i.quantity,
       CAST(i.line_total AS CHAR) AS lineTotal,
       ${itemProductFields}
     FROM order_items i
     ${itemProductJoins}
     WHERE i.tenant_id = ?
       AND i.store_id = ?
       AND i.order_id = ?
     ORDER BY i.id`,
        [order.tenantId, order.storeId, order.id]
    );

    const [payments] = await conn.execute(
        `SELECT
       CAST(id AS CHAR) AS id,
       method,
       status,
       CAST(amount AS CHAR) AS amount,
       currency,
       created_at AS createdAt
     FROM payments
     WHERE order_id = ?
     ORDER BY id`,
        [order.id]
    );

    return {
        ...order,
        items: items.map(({ active, storeStatus, tenantStatus, primaryImageKey, ...item }) => ({
            ...item,
            primaryImage: itemImage(
                { productId: item.productId, active, storeStatus, tenantStatus, primaryImageKey },
                order,
                forMerchant
            )
        })),
        payments
    };
}

async function customerId(conn, userId, lock = false) {
    const [[customer]] = await conn.execute(
        `SELECT CAST(id AS CHAR) AS id
     FROM customers
     WHERE user_id = CAST(? AS UNSIGNED)
     ${lock ? 'FOR UPDATE' : ''}`,
        [userId]
    );

    return customer?.id;
}

async function sellerScope(
    conn,
    userId,
    tenantId,
    storeId,
    lock = false
) {
    if (lock) {
        const allowed = await lockTenantMembership(
            conn,
            tenantId,
            userId
        );

        if (!allowed) {
            return reject(403, 'Active tenant membership required');
        }

        const [[store]] = await conn.execute(
            `SELECT id FROM stores
       WHERE tenant_id = CAST(? AS UNSIGNED)
         AND id = CAST(? AS UNSIGNED)
       FOR UPDATE`,
            [tenantId, storeId]
        );

        return store
            ? { allowed: true }
            : reject(404, 'Store not found');
    }

    const [[scope]] = await conn.execute(
        `SELECT CAST(s.id AS CHAR) AS storeId
     FROM tenant_memberships m
     JOIN users u
       ON u.id = m.user_id AND u.status = 'active'
     JOIN tenants t
       ON t.id = m.tenant_id AND t.status = 'active'
     LEFT JOIN stores s
       ON s.tenant_id = m.tenant_id
       AND s.id = CAST(? AS UNSIGNED)
     WHERE m.tenant_id = CAST(? AS UNSIGNED)
       AND m.user_id = CAST(? AS UNSIGNED)`,
        [storeId, tenantId, userId]
    );

    if (!scope) {
        return reject(403, 'Active tenant membership required');
    }

    if (!scope.storeId) {
        return reject(404, 'Store not found');
    }

    return { allowed: true };
}

// Called inside the order transaction.

async function restoreStock(conn, order, actorId) {
    const scope = [order.tenantId, order.storeId];

    const [items] = await conn.execute(
        `SELECT
       CAST(product_id AS CHAR) AS productId,
       SUM(quantity) AS quantity
     FROM order_items
     WHERE tenant_id = ?
       AND store_id = ?
       AND order_id = ?
     GROUP BY product_id
     ORDER BY order_items.product_id`,
        [...scope, order.id]
    );

    if (!items.length) {
        return reject(409, 'Order contains no items');
    }

    // Acquire product locks in deterministic order.

    for (const item of items) {
        const [[product]] = await conn.execute(
            `SELECT id FROM products
       WHERE tenant_id = ?
         AND store_id = ?
         AND id = CAST(? AS UNSIGNED)
       FOR SHARE`,
            [...scope, item.productId]
        );

        if (!product) {
            return reject(409, 'Order product missing');
        }
    }

    for (const item of items) {
        const quantity = Number(item.quantity);

        if (
            !Number.isSafeInteger(quantity) ||
            quantity < 1 ||
            quantity > 4294967295
        ) {
            return reject(409, 'Invalid order quantity');
        }

        const [updated] = await conn.execute(
            `UPDATE inventory
       SET quantity_on_hand = quantity_on_hand + ?
       WHERE tenant_id = ?
         AND store_id = ?
         AND product_id = CAST(? AS UNSIGNED)
         AND quantity_on_hand <= ?`,
            [
                quantity,
                ...scope,
                item.productId,
                4294967295 - quantity
            ]
        );

        if (updated.affectedRows !== 1) {
            return reject(409, 'Stock restoration failed');
        }

        await conn.execute(
            `INSERT INTO inventory_movements (
         tenant_id,
         store_id,
         product_id,
         actor_user_id,
         movement_type,
         quantity_delta,
         note
       ) VALUES (?, ?, ?, ?, 'return', ?, ?)`,
            [
                ...scope,
                item.productId,
                actorId,
                quantity,
                `Cancellation of order ${order.id}`
            ]
        );
    }

    return { restored: true };
}

async function changeStatus(
    conn,
    order,
    nextStatus,
    actorId
) {
    // Repeated status requests are harmless.

    if (order.status === nextStatus) {
        return {
            id: order.id,
            status: order.status,
            paymentStatus: order.paymentStatus,
            changed: false
        };
    }

    if (!transitions[order.status]?.includes(nextStatus)) {
        return reject(409, 'Invalid order status transition');
    }

    let paymentStatus = order.paymentStatus;

    if (
        nextStatus === 'cancelled' ||
        nextStatus === 'delivered'
    ) {
        if (paymentStatus !== 'unpaid') {
            return reject(409, 'Unsupported payment state');
        }

        const [[payment]] = await conn.execute(
            `SELECT CAST(id AS CHAR) AS id, method, status
       FROM payments
       WHERE order_id = ?
       FOR UPDATE`,
            [order.id]
        );

        if (
            !payment ||
            payment.method !== 'cash_on_delivery' ||
            payment.status !== 'pending'
        ) {
            return reject(409, 'Unsupported payment record');
        }

        if (nextStatus === 'cancelled') {
            const restored = await restoreStock(
                conn,
                order,
                actorId
            );

            if (restored.error) return restored;
        }

        const nextPayment =
            nextStatus === 'delivered'
                ? 'succeeded'
                : 'failed';

        paymentStatus =
            nextStatus === 'delivered'
                ? 'paid'
                : 'failed';

        await conn.execute(
            `UPDATE payments SET status = ?
       WHERE id = CAST(? AS UNSIGNED)`,
            [nextPayment, payment.id]
        );
    }

    await conn.execute(
        `UPDATE orders
     SET status = ?, payment_status = ?
     WHERE id = CAST(? AS UNSIGNED)
       AND tenant_id = ?
       AND store_id = ?`,
        [
            nextStatus,
            paymentStatus,
            order.id,
            order.tenantId,
            order.storeId
        ]
    );

    await conn.execute('INSERT INTO audit_logs (actor_user_id,tenant_id,entity_type,entity_id,action,details) VALUES (?,?,?,?,?,?)',
        [actorId, order.tenantId, 'order', order.id, 'order_status_changed', JSON.stringify({ from: order.status, to: nextStatus })]);
    if (nextStatus === 'cancelled') await recordEvent(conn, 'order_cancelled', {
        tenantId: order.tenantId, storeId: order.storeId, metadata: { orderId: order.id }
    });
    return {
        id: order.id,
        status: nextStatus,
        paymentStatus,
        changed: true
    };
}

export function registerOrders(app, db, auth) {
    const customerPath = '/api/customer/orders';

    const sellerPath =
        '/api/tenants/:tenantId/stores/:storeId/orders';

    function customerOnly(req, res, next) {
        if (req.user.platformRole !== 'customer') {
            return fail(res, 403, 'Customer access required');
        }

        next();
    }

    function sellerIds(req, res, next) {
        const { tenantId, storeId } = req.params;

        if (!validId(tenantId) || !validId(storeId)) {
            return fail(res, 400, 'Invalid tenant or store ID');
        }

        next();
    }
    app.get(
        '/api/customer/checkouts/:reference',
        auth,
        customerOnly,
        async (req, res) => {
            const { reference } = req.params;

            if (
                !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reference)
            ) {
                return fail(res, 400, 'Invalid checkout reference');
            }

            const id = await customerId(db, req.user.id);

            if (!id) {
                return fail(res, 404, 'Checkout not found');
            }

            const result = await listOrders(
                db,
                `o.customer_id = CAST(? AS UNSIGNED)
       AND o.checkout_reference = ?`,
                [id, reference],
                { limit: 100 }
            );

            if (!result.orders.length) {
                return fail(res, 404, 'Checkout not found');
            }

            res.json(result);
        }
    );
    // CUSTOMER: Order history.

    app.get(
        customerPath,
        auth,
        customerOnly,
        async (req, res) => {
            const paging = pagination(req.query);

            if (!paging) {
                return fail(res, 400, 'Invalid pagination');
            }

            const id = await customerId(db, req.user.id);

            if (!id) {
                return res.json({
                    orders: [],
                    nextCursor: null
                });
            }

            res.json(await listOrders(
                db,
                'o.customer_id = CAST(? AS UNSIGNED)',
                [id],
                paging
            ));
        }
    );

    // CUSTOMER: Order details.

    app.get(
        `${customerPath}/:orderId`,
        auth,
        customerOnly,
        async (req, res) => {
            const { orderId } = req.params;

            if (!validId(orderId)) {
                return fail(res, 400, 'Invalid order ID');
            }

            const order = await withTransaction(
                db,
                async conn => {
                    const id = await customerId(
                        conn,
                        req.user.id
                    );

                    if (!id) return null;

                    return orderDetails(
                        conn,
                        `o.id = CAST(? AS UNSIGNED)
             AND o.customer_id = CAST(? AS UNSIGNED)`,
                        [orderId, id]
                    );
                }
            );

            if (!order) {
                return fail(res, 404, 'Order not found');
            }

            res.json({ order });
        }
    );

    // CUSTOMER: Photo of a product they bought, also after the store withdrew it.

    app.get(
        `${customerPath}/:orderId/products/:productId/media/:mediaId`,
        auth,
        customerOnly,
        async (req, res) => {
            const { orderId, productId, mediaId } = req.params;

            if (![orderId, productId, mediaId].every(validId)) {
                return fail(res, 400, 'Invalid image address');
            }

            const [[image]] = await db.execute(
                `SELECT m.content_type AS contentType, m.image_data AS imageData
         FROM customers c
         JOIN orders o
           ON o.customer_id = c.id
           AND o.id = CAST(? AS UNSIGNED)
         JOIN product_media m
           ON m.tenant_id = o.tenant_id
           AND m.store_id = o.store_id
           AND m.product_id = CAST(? AS UNSIGNED)
           AND m.id = CAST(? AS UNSIGNED)
         WHERE c.user_id = CAST(? AS UNSIGNED)
           AND EXISTS (
             SELECT 1 FROM order_items i
             WHERE i.tenant_id = o.tenant_id
               AND i.store_id = o.store_id
               AND i.order_id = o.id
               AND i.product_id = m.product_id
           )`,
                [orderId, productId, mediaId, req.user.id]
            );

            if (!image) {
                return fail(res, 404, 'Image not found');
            }

            res.set({
                'Content-Type': image.contentType,
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff'
            }).send(image.imageData);
        }
    );

    // CUSTOMER: Cancel own order.

    app.post(
        `${customerPath}/:orderId/cancel`,
        auth,
        customerOnly,
        async (req, res) => {
            const { orderId } = req.params;

            if (!validId(orderId)) {
                return fail(res, 400, 'Invalid order ID');
            }

            const outcome = await withTransaction(
                db,
                async conn => {
                    const [[user]] = await conn.execute(
                        `SELECT status, platform_role FROM users
             WHERE id = CAST(? AS UNSIGNED)
             FOR UPDATE`,
                        [req.user.id]
                    );

                    if (
                        user?.status !== 'active' ||
                        user.platform_role !== 'customer'
                    ) {
                        return reject(403, 'Customer unavailable');
                    }

                    const id = await customerId(
                        conn,
                        req.user.id,
                        true
                    );

                    if (!id) {
                        return reject(404, 'Order not found');
                    }

                    const [[scope]] = await conn.execute(
                        `SELECT
               CAST(tenant_id AS CHAR) AS tenantId,
               CAST(store_id AS CHAR) AS storeId
             FROM orders
             WHERE id = CAST(? AS UNSIGNED)
               AND customer_id = CAST(? AS UNSIGNED)`,
                        [orderId, id]
                    );

                    if (!scope) {
                        return reject(404, 'Order not found');
                    }

                    await conn.execute(
                        'SELECT id FROM tenants WHERE id = ? FOR SHARE',
                        [scope.tenantId]
                    );

                    await conn.execute(
                        `SELECT id FROM stores
             WHERE tenant_id = ? AND id = ?
             FOR SHARE`,
                        [scope.tenantId, scope.storeId]
                    );

                    const [[order]] = await conn.execute(
                        `SELECT
               CAST(id AS CHAR) AS id,
               CAST(tenant_id AS CHAR) AS tenantId,
               CAST(store_id AS CHAR) AS storeId,
               status,
               payment_status AS paymentStatus
             FROM orders
             WHERE id = CAST(? AS UNSIGNED)
               AND customer_id = CAST(? AS UNSIGNED)
               AND tenant_id = ?
               AND store_id = ?
             FOR UPDATE`,
                        [
                            orderId,
                            id,
                            scope.tenantId,
                            scope.storeId
                        ]
                    );

                    if (!order) {
                        return reject(404, 'Order not found');
                    }

                    return changeStatus(
                        conn,
                        order,
                        'cancelled',
                        req.user.id
                    );
                }
            );

            if (outcome.error) {
                return fail(res, outcome.status, outcome.error);
            }

            res.json({ order: outcome });
        }
    );

    // MERCHANT: List store orders.

    app.get(
        sellerPath,
        auth,
        sellerIds,
        async (req, res) => {
            const { tenantId, storeId } = req.params;
            const paging = pagination(req.query);

            if (!paging) {
                return fail(res, 400, 'Invalid pagination');
            }

            const outcome = await withTransaction(
                db,
                async conn => {
                    const scope = await sellerScope(
                        conn,
                        req.user.id,
                        tenantId,
                        storeId
                    );

                    if (scope.error) return scope;

                    return listOrders(
                        conn,
                        `o.tenant_id = CAST(? AS UNSIGNED)
             AND o.store_id = CAST(? AS UNSIGNED)`,
                        [tenantId, storeId],
                        paging,
                        true
                    );
                }
            );

            if (outcome.error) {
                return fail(res, outcome.status, outcome.error);
            }

            res.json(outcome);
        }
    );

    // MERCHANT: How many orders have one status. Counting stops after 100, because the dashboard shows "100+" from there.

    app.get(
        `${sellerPath}/count`,
        auth,
        sellerIds,
        async (req, res) => {
            const { tenantId, storeId } = req.params;
            const { status } = req.query;

            if (Object.keys(req.query).length !== 1 || !statuses.has(status)) {
                return fail(res, 400, 'Invalid order status');
            }

            const outcome = await withTransaction(
                db,
                async conn => {
                    const scope = await sellerScope(conn, req.user.id, tenantId, storeId);

                    if (scope.error) return scope;

                    const [[{ found }]] = await conn.execute(
                        `SELECT COUNT(*) AS found FROM (
               SELECT 1 FROM orders o
               WHERE o.tenant_id = CAST(? AS UNSIGNED)
                 AND o.store_id = CAST(? AS UNSIGNED)
                 AND o.status = ?
               LIMIT ${COUNTED_ORDERS + 1}
             ) matches`,
                        [tenantId, storeId, status]
                    );

                    return { count: Math.min(Number(found), COUNTED_ORDERS), more: Number(found) > COUNTED_ORDERS };
                }
            );

            if (outcome.error) {
                return fail(res, outcome.status, outcome.error);
            }

            res.json(outcome);
        }
    );

    // MERCHANT: Read order details.

    app.get(
        `${sellerPath}/:orderId`,
        auth,
        sellerIds,
        async (req, res) => {
            const { tenantId, storeId, orderId } = req.params;

            if (!validId(orderId)) {
                return fail(res, 400, 'Invalid order ID');
            }

            const outcome = await withTransaction(
                db,
                async conn => {
                    const scope = await sellerScope(
                        conn,
                        req.user.id,
                        tenantId,
                        storeId
                    );

                    if (scope.error) return scope;

                    const order = await orderDetails(
                        conn,
                        `o.tenant_id = CAST(? AS UNSIGNED)
             AND o.store_id = CAST(? AS UNSIGNED)
             AND o.id = CAST(? AS UNSIGNED)`,
                        [tenantId, storeId, orderId],
                        true
                    );

                    return order
                        ? { order }
                        : reject(404, 'Order not found');
                }
            );

            if (outcome.error) {
                return fail(res, outcome.status, outcome.error);
            }

            res.json(outcome);
        }
    );

    // MERCHANT: Change order status.

    app.patch(
        `${sellerPath}/:orderId/status`,
        auth,
        sellerIds,
        async (req, res) => {
            const { tenantId, storeId, orderId } = req.params;
            const status = req.body?.status;

            if (
                !validId(orderId) ||
                !statuses.has(status) ||
                Object.keys(req.body || {}).length !== 1
            ) {
                return fail(res, 400, 'Invalid order status');
            }

            const outcome = await withTransaction(
                db,
                async conn => {
                    const scope = await sellerScope(
                        conn,
                        req.user.id,
                        tenantId,
                        storeId,
                        true
                    );

                    if (scope.error) return scope;

                    const [[order]] = await conn.execute(
                        `SELECT
               CAST(id AS CHAR) AS id,
               CAST(tenant_id AS CHAR) AS tenantId,
               CAST(store_id AS CHAR) AS storeId,
               status,
               payment_status AS paymentStatus
             FROM orders
             WHERE tenant_id = CAST(? AS UNSIGNED)
               AND store_id = CAST(? AS UNSIGNED)
               AND id = CAST(? AS UNSIGNED)
             FOR UPDATE`,
                        [tenantId, storeId, orderId]
                    );

                    if (!order) {
                        return reject(404, 'Order not found');
                    }

                    return changeStatus(
                        conn,
                        order,
                        status,
                        req.user.id
                    );
                }
            );

            if (outcome.error) {
                return fail(res, outcome.status, outcome.error);
            }

            res.json({ order: outcome });
        }
    );
}