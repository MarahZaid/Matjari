import { randomUUID, createHash } from 'node:crypto';
import { recordEvent } from './events.js';
import { withTransaction } from './transaction.js';
import { lockCart } from './cart.js';

const MAX_AMOUNT = 999999999999999n;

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

const toMinor = price =>
    BigInt(price.replace('.', ''));

function money(amount) {
    return `${amount / 100n}.${String(
        amount % 100n
    ).padStart(2, '0')}`;
}

function hashRequest(addressId, paymentMethod) {
    return createHash('sha256')
        .update(JSON.stringify({ addressId, paymentMethod }))
        .digest('hex');
}

function compareIds(a, b) {
    return BigInt(a) < BigInt(b)
        ? -1
        : BigInt(a) > BigInt(b)
            ? 1
            : 0;
}

// Lock marketplace records in deterministic order.

async function lockCheckoutProducts(conn, items) {
    const tenants = [...new Set(
        items.map(item => item.tenantId)
    )].sort(compareIds);

    for (const tenantId of tenants) {
        const [[tenant]] = await conn.execute(
            'SELECT status FROM tenants WHERE id = ? FOR SHARE',
            [tenantId]
        );

        if (tenant?.status !== 'active') {
            return reject(409, 'Tenant unavailable');
        }
    }

    const stores = new Map();

    for (const item of items) {
        stores.set(
            `${item.tenantId}:${item.storeId}`,
            item
        );
    }

    const sortedStores = [...stores.values()].sort(
        (a, b) =>
            compareIds(a.tenantId, b.tenantId) ||
            compareIds(a.storeId, b.storeId)
    );

    for (const item of sortedStores) {
        const [[store]] = await conn.execute(
            `SELECT status
       FROM stores
       WHERE tenant_id = ? AND id = ?
       FOR SHARE`,
            [item.tenantId, item.storeId]
        );

        if (store?.status !== 'active') {
            return reject(409, 'Store unavailable');
        }
    }

    // Lock products before inventory.

    for (const item of items) {
        const [[product]] = await conn.execute(
            `SELECT
         name,
         sku,
         CAST(price AS CHAR) AS price,
         currency,
         active
       FROM products
       WHERE tenant_id = ?
         AND store_id = ?
         AND id = ?
       FOR SHARE`,
            [item.tenantId, item.storeId, item.productId]
        );

        if (!product || !Number(product.active)) {
            return reject(409, 'Product unavailable');
        }

        Object.assign(item, product);

        item.lineTotal =
            toMinor(product.price) * BigInt(item.quantity);

        if (item.lineTotal > MAX_AMOUNT) {
            return reject(409, 'Order amount exceeds limit');
        }
    }

    // Exclusive locks protect stock deductions.

    for (const item of items) {
        const [[inventory]] = await conn.execute(
            `SELECT quantity_on_hand, reserved_quantity
       FROM inventory
       WHERE tenant_id = ?
         AND store_id = ?
         AND product_id = ?
       FOR UPDATE`,
            [item.tenantId, item.storeId, item.productId]
        );

        if (
            !inventory ||
            inventory.quantity_on_hand -
            inventory.reserved_quantity < item.quantity
        ) {
            return reject(
                409,
                `Insufficient stock for product ${item.productId}`
            );
        }
    }

    return { valid: true };
}

export function registerCheckout(app, db, auth, redis = null) {
    app.post('/api/checkout', auth, async (req, res) => {
        if (req.user.platformRole !== 'customer') {
            return fail(res, 403, 'Customer access required');
        }

        const key = req.get('Idempotency-Key');

        const { addressId, paymentMethod } = req.body || {};

        if (
            !key ||
            !/^[A-Za-z0-9._:-]{1,128}$/.test(key) ||
            !validId(addressId) ||
            paymentMethod !== 'cash_on_delivery' ||
            Object.keys(req.body || {}).length !== 2
        ) {
            return fail(res, 400, 'Invalid checkout request');
        }

        const requestHash = hashRequest(
            addressId,
            paymentMethod
        );

        const outcome = await withTransaction(
            db,
            async conn => {
                // User -> Customer -> Cart

                const scope = await lockCart(
                    conn,
                    req.user.id
                );

                if (scope.error) return scope;

                const { customerId, cartId } = scope;

                if (!customerId) {
                    return reject(409, 'Cart is empty');
                }

                // Check idempotency before reading cart contents.

                const [[previous]] = await conn.execute(
                    `SELECT request_hash, response_json
   FROM checkout_requests
   WHERE customer_id = ?
     AND idempotency_key = ?`,
                    [customerId, key]
                );

                if (previous) {
                    if (previous.request_hash !== requestHash) {
                        return reject(
                            409,
                            'Idempotency key already used'
                        );
                    }

                    return {
                        replayed: true,
                        response:
                            typeof previous.response_json === 'string'
                                ? JSON.parse(previous.response_json)
                                : previous.response_json
                    };
                }

                if (!cartId) {
                    return reject(409, 'Cart is empty');
                }

                // Verify address ownership.

                const [[address]] = await conn.execute(
                    `SELECT
             recipient_name,
             line1,
             line2,
             city,
             country,
             postal_code
           FROM customer_addresses
           WHERE id = ?
             AND customer_id = ?
           FOR SHARE`,
                    [addressId, customerId]
                );

                if (!address) {
                    return reject(404, 'Address not found');
                }

                const shippingAddress = [
                    address.line1,
                    address.line2,
                    address.city,
                    address.country,
                    address.postal_code
                ].filter(Boolean).join(', ');

                // Read the real cart, never Redis.

                const [items] = await conn.execute(
                    `SELECT
             CAST(tenant_id AS CHAR) AS tenantId,
             CAST(store_id AS CHAR) AS storeId,
             CAST(product_id AS CHAR) AS productId,
             quantity
           FROM cart_items
           WHERE cart_id = ?
           ORDER BY
             cart_items.tenant_id,
             cart_items.store_id,
             cart_items.product_id
           FOR UPDATE`,
                    [cartId]
                );

                if (!items.length) {
                    return reject(409, 'Cart is empty');
                }

                if (items.length > 100) {
                    return reject(409, 'Cart item limit exceeded');
                }

                const validation = await lockCheckoutProducts(
                    conn,
                    items
                );

                if (validation.error) return validation;

                // Split orders by store and currency.

                const groups = new Map();

                for (const item of items) {
                    const groupKey =
                        `${item.tenantId}:${item.storeId}:${item.currency}`;

                    if (!groups.has(groupKey)) {
                        groups.set(groupKey, {
                            tenantId: item.tenantId,
                            storeId: item.storeId,
                            currency: item.currency,
                            subtotal: 0n,
                            items: []
                        });
                    }

                    const group = groups.get(groupKey);

                    group.items.push(item);
                    group.subtotal += item.lineTotal;

                    if (group.subtotal > MAX_AMOUNT) {
                        return reject(409, 'Order amount exceeds limit');
                    }
                }

                const checkoutReference = randomUUID();
                const startedStores = new Set();
                const orders = [];

                for (const group of groups.values()) {
                    const subtotal = money(group.subtotal);
                    const storeKey = `${group.tenantId}:${group.storeId}`;
                    if (!startedStores.has(storeKey)) {
                        await recordEvent(conn, 'checkout_started', {tenantId:group.tenantId,storeId:group.storeId});
                        startedStores.add(storeKey);
                    }

                    // Create order.

                    await conn.execute(
                        `INSERT INTO orders (
               checkout_reference,
               tenant_id,
               store_id,
               customer_id,
               status,
               payment_status,
               currency,
               subtotal,
               shipping_amount,
               total_amount,
               shipping_name,
               shipping_address
             ) VALUES (
               ?, ?, ?, ?,
               'pending', 'unpaid',
               ?, ?, 0, ?, ?, ?
             )`,
                        [
                            checkoutReference,
                            group.tenantId,
                            group.storeId,
                            customerId,
                            group.currency,
                            subtotal,
                            subtotal,
                            address.recipient_name,
                            shippingAddress
                        ]
                    );

                    const [[inserted]] = await conn.query(
                        'SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id'
                    );

                    const orderId = inserted.id;

                    for (const item of group.items) {
                        // Persist purchase-time product snapshot.

                        await conn.execute(
                            `INSERT INTO order_items (
                 order_id,
                 tenant_id,
                 store_id,
                 product_id,
                 product_name_snapshot,
                 sku_snapshot,
                 unit_price,
                 currency,
                 quantity,
                 line_total
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                            [
                                orderId,
                                item.tenantId,
                                item.storeId,
                                item.productId,
                                item.name,
                                item.sku,
                                item.price,
                                item.currency,
                                item.quantity,
                                money(item.lineTotal)
                            ]
                        );

                        // Guarded deduction prevents overselling.

                        const [updated] = await conn.execute(
                            `UPDATE inventory
               SET quantity_on_hand =
                   quantity_on_hand - ?
               WHERE tenant_id = ?
                 AND store_id = ?
                 AND product_id = ?
                 AND quantity_on_hand >=
                     reserved_quantity + ?`,
                            [
                                item.quantity,
                                item.tenantId,
                                item.storeId,
                                item.productId,
                                item.quantity
                            ]
                        );

                        if (updated.affectedRows !== 1) {
                            return reject(409, 'Insufficient stock');
                        }

                        // Inventory movement history.

                        await conn.execute(
                            `INSERT INTO inventory_movements (
                 tenant_id,
                 store_id,
                 product_id,
                 actor_user_id,
                 movement_type,
                 quantity_delta,
                 note
               ) VALUES (?, ?, ?, ?, 'sale', ?, ?)`,
                            [
                                item.tenantId,
                                item.storeId,
                                item.productId,
                                req.user.id,
                                -item.quantity,
                                `Order ${orderId}`
                            ]
                        );
                    }

                    // Cash on delivery: payment is not collected yet.

                    await conn.execute(
                        `INSERT INTO payments (
               order_id,
               method,
               status,
               amount,
               currency,
               reference_code
             ) VALUES (
               ?, 'cash_on_delivery',
               'pending', ?, ?, ?
             )`,
                        [
                            orderId,
                            subtotal,
                            group.currency,
                            checkoutReference
                        ]
                    );

                    await recordEvent(conn, 'purchase', {
                        tenantId: group.tenantId, storeId: group.storeId,
                        metadata: { orderId }
                    });
                    orders.push({
                        orderId,
                        tenantId: group.tenantId,
                        storeId: group.storeId,
                        currency: group.currency,
                        total: subtotal,
                        status: 'pending',
                        paymentStatus: 'unpaid'
                    });
                }

                // Clear cart only after successful order creation.

                await conn.execute(
                    'DELETE FROM cart_items WHERE cart_id = ?',
                    [cartId]
                );

                await conn.execute(
                    `UPDATE carts
           SET updated_at = CURRENT_TIMESTAMP(3)
           WHERE id = ?`,
                    [cartId]
                );

                const response = {
                    checkoutReference,
                    orders
                };

                // Persist the response inside the same transaction.

                await conn.execute(
                    `INSERT INTO checkout_requests (
             customer_id,
             idempotency_key,
             request_hash,
             response_json
           ) VALUES (?, ?, ?, ?)`,
                    [
                        customerId,
                        key,
                        requestHash,
                        JSON.stringify(response)
                    ]
                );

                return {
                    replayed: false,
                    response
                };
            },
            { isolation: 'READ COMMITTED' }
        );

        if (outcome.error) {
            return fail(res, outcome.status, outcome.error);
        }

        // External effects must happen after COMMIT.

        await redis?.invalidateCart(req.user.id);

        res.status(outcome.replayed ? 200 : 201).json({
            ...outcome.response,
            replayed: outcome.replayed
        });
    });
}