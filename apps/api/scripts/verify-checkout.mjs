import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import mysql from 'mysql2/promise';
import { assertDisposableDb } from './disposable-db.mjs';
import jwt from 'jsonwebtoken';

import { createApp } from '../src/app.js';

const runId = randomUUID();
const jwtSecret = randomBytes(32).toString('hex');

const db = mysql.createPool({
    host: '127.0.0.1',
    port: 3308,
    user: 'matjari_orders_test_app',
    password: process.env.DB_PASSWORD,
    database: 'matjari_orders_test',
    connectionLimit: 16,
    supportBigNumbers: true,
    bigNumberStrings: true
});

const userIds = [];
const tenantIds = [];

let server;
let verified = false;
let passed = 0;
let injectFailure = false;

function pass(message) {
    console.log(`PASS ${++passed}: ${message}`);
}

async function insert(sql, params) {
    const [result] = await db.execute(sql, params);
    return String(result.insertId);
}

async function seedProduct(price, currency, stock, reserved = 0) {
    const slug = `checkout-${randomUUID()}`;

    const tenantId = await insert(
        `INSERT INTO tenants (name, slug)
     VALUES (?, ?)`,
        ['Checkout Test Tenant', slug]
    );

    tenantIds.push(tenantId);

    const storeId = await insert(
        `INSERT INTO stores
     (tenant_id, name, slug, currency)
     VALUES (?, ?, ?, ?)`,
        [tenantId, 'Checkout Test Store', slug, currency]
    );

    const productId = await insert(
        `INSERT INTO products
     (tenant_id, store_id, sku, name, price, currency)
     VALUES (?, ?, ?, ?, ?, ?)`,
        [
            tenantId,
            storeId,
            'TEST-SKU',
            'Checkout Test Product',
            price,
            currency
        ]
    );

    await db.execute(
        `INSERT INTO inventory
     (product_id, tenant_id, store_id,
      quantity_on_hand, reserved_quantity)
     VALUES (?, ?, ?, ?, ?)`,
        [productId, tenantId, storeId, stock, reserved]
    );

    return { tenantId, storeId, productId };
}

async function stock(productId) {
    const [[row]] = await db.execute(
        `SELECT quantity_on_hand, reserved_quantity
     FROM inventory WHERE product_id = ?`,
        [productId]
    );

    return row;
}

// Use real MySQL transactions but allow one
// controlled failure after a payment insert.

const testDb = {
    execute: (...args) => db.execute(...args),

    async getConnection() {
        const conn = await db.getConnection();

        return {
            beginTransaction: () => conn.beginTransaction(),
            commit: () => conn.commit(),
            rollback: () => conn.rollback(),
            release: () => conn.release(),
            query: (...args) => conn.query(...args),

            async execute(sql, params) {
                const result = await conn.execute(sql, params);

                if (
                    injectFailure &&
                    /^\s*INSERT INTO payments\b/i.test(sql)
                ) {
                    injectFailure = false;
                    throw new Error('Injected checkout failure');
                }

                return result;
            }
        };
    }
};

async function cleanup() {
    const conn = await db.getConnection();

    try {
        await conn.beginTransaction();

        if (userIds.length) {
            const placeholders = userIds.map(() => '?').join(',');

            const scope = `
        SELECT id FROM customers
        WHERE user_id IN (${placeholders})
      `;

            await conn.execute(
                `DELETE FROM checkout_requests
         WHERE customer_id IN (${scope})`,
                userIds
            );

            await conn.execute(
                `DELETE p FROM payments p
         JOIN orders o ON o.id = p.order_id
         WHERE o.customer_id IN (${scope})`,
                userIds
            );

            await conn.execute(
                `DELETE oi FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         WHERE o.customer_id IN (${scope})`,
                userIds
            );

            await conn.execute(
                `DELETE FROM orders
         WHERE customer_id IN (${scope})`,
                userIds
            );

            await conn.execute(
                `DELETE FROM customers
         WHERE user_id IN (${placeholders})`,
                userIds
            );
        }

        for (const tenantId of tenantIds) {
            await conn.execute(
                'DELETE FROM tenant_memberships WHERE tenant_id = ?',
                [tenantId]
            );
            for (const table of [
                'events',
                'audit_logs',
                'inventory_movements',
                'inventory',
                'products',
                'stores'
            ]) {
                await conn.execute(
                    `DELETE FROM ${table} WHERE tenant_id = ?`,
                    [tenantId]
                );
            }

            await conn.execute(
                'DELETE FROM tenants WHERE id = ?',
                [tenantId]
            );
        }

        for (const userId of userIds) {
            await conn.execute(
                'DELETE FROM users WHERE id = ?',
                [userId]
            );
        }

        await conn.commit();

        console.log('CLEANUP PASSED');

    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        conn.release();
    }
}

try {
    const [[target]] = await db.query(`
    SELECT DATABASE() AS dbName,
           @@hostname AS hostname,
           @@port AS port,
           VERSION() AS version
  `);
    await assertDisposableDb(db);

    assert.equal(target.dbName, 'matjari_orders_test');
    assert.equal(target.hostname, 'DESKTOP-LUEKL7G');
    assert.equal(Number(target.port), 3308);
    assert.match(target.version, /^8\.4\./);

    verified = true;

    console.log('Verified database:', target);
    console.log('Run ID:', runId);

    const app = createApp({
        db: testDb,
        jwtSecret,
        logError: error => console.error(error.message)
    });

    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const base =
        `http://127.0.0.1:${server.address().port}/api`;

    async function request(method, path, token, body, key) {
        const response = await fetch(base + path, {
            method,

            headers: {
                'Content-Type': 'application/json',

                ...(token && {
                    Authorization: `Bearer ${token}`
                }),

                ...(key && {
                    'Idempotency-Key': key
                })
            },

            ...(body !== undefined && {
                body: JSON.stringify(body)
            })
        });

        return {
            status: response.status,
            body: response.status === 204
                ? null
                : await response.json()
        };
    }

    async function seedCustomer() {
        const userId = await insert(
            `INSERT INTO users
       (full_name, email, password_hash,
        platform_role, status)
       VALUES (?, ?, ?, 'customer', 'active')`,
            [
                'Checkout Test Customer',
                `${randomUUID()}@example.test`,
                'test-account-no-password-login'
            ]
        );

        userIds.push(userId);

        const token = jwt.sign({}, jwtSecret, {
            subject: userId,
            expiresIn: '8h',
            algorithm: 'HS256'
        });

        const address = await request(
            'POST',
            '/customer/addresses',
            token,
            {
                label: 'Home',
                recipientName: 'Test Customer',
                line1: 'Test Street',
                city: 'Test City',
                country: 'Test Country'
            }
        );

        assert.equal(address.status, 201);

        const [[customer]] = await db.execute(
            `SELECT CAST(id AS CHAR) AS id
       FROM customers WHERE user_id = ?`,
            [userId]
        );

        return {
            token,
            userId,
            customerId: customer.id,
            addressId: address.body.address.id
        };
    }

    async function add(customer, product, quantity) {
        const result = await request(
            'POST',
            '/cart/items',
            customer.token,
            {
                productId: product.productId,
                quantity
            }
        );

        assert.equal(result.status, 201);
    }

    function checkout(customer, key, addressId = customer.addressId) {
        return request(
            'POST',
            '/checkout',
            customer.token,
            {
                addressId,
                paymentMethod: 'cash_on_delivery'
            },
            key
        );
    }

    async function getCart(customer) {
        const result = await request(
            'GET',
            '/cart',
            customer.token
        );

        assert.equal(result.status, 200);
        return result.body.cart;
    }

    async function countOrders(customerId) {
        const [[row]] = await db.execute(
            `SELECT COUNT(*) AS total
       FROM orders WHERE customer_id = ?`,
            [customerId]
        );

        return Number(row.total);
    }

    const first = await seedProduct('19.99', 'USD', 20, 2);
    const second = await seedProduct('12.50', 'ILS', 10);

    const customer = await seedCustomer();
    const other = await seedCustomer();

    // 1. Empty cart.

    assert.equal(
        (await checkout(customer, randomUUID())).status,
        409
    );

    pass('Empty checkout rejected');

    await add(customer, first, 3);
    await add(customer, second, 2);

    // 2. Address ownership.

    assert.equal(
        (await checkout(
            customer,
            randomUUID(),
            other.addressId
        )).status,
        404
    );

    pass('Foreign shipping address rejected');

    // 3. Insufficient stock after cart creation.

    await db.execute(
        `UPDATE inventory
     SET quantity_on_hand = 1
     WHERE product_id = ?`,
        [second.productId]
    );

    assert.equal(
        (await checkout(customer, randomUUID())).status,
        409
    );

    assert.equal(await countOrders(customer.customerId), 0);
    assert.equal((await stock(first.productId)).quantity_on_hand, 20);
    assert.equal((await getCart(customer)).items.length, 2);

    pass('Insufficient stock preserves all cart items and inventory');

    await db.execute(
        `UPDATE inventory
     SET quantity_on_hand = 10
     WHERE product_id = ?`,
        [second.productId]
    );

    // 4. Force failure after real database writes.

    injectFailure = true;

    const failed = await checkout(customer, randomUUID());

    assert.equal(failed.status, 500);
    assert.equal(await countOrders(customer.customerId), 0);
    assert.equal((await stock(first.productId)).quantity_on_hand, 20);
    assert.equal((await stock(second.productId)).quantity_on_hand, 10);
    assert.equal((await getCart(customer)).items.length, 2);

    const [[failedReceipts]] = await db.execute(
        `SELECT COUNT(*) AS total
     FROM checkout_requests WHERE customer_id = ?`,
        [customer.customerId]
    );

    assert.equal(Number(failedReceipts.total), 0);

    const [[failedMovements]] = await db.execute(
        `SELECT COUNT(*) AS total
     FROM inventory_movements
     WHERE tenant_id IN (?, ?)`,
        [first.tenantId, second.tenantId]
    );

    assert.equal(Number(failedMovements.total), 0);

    pass('Real transaction rollback after injected payment failure');

    // 5. Concurrent duplicate checkout.

    const key = randomUUID();

    const duplicates = await Promise.all([
        checkout(customer, key),
        checkout(customer, key)
    ]);

    assert.deepEqual(
        duplicates.map(r => r.status).sort(),
        [200, 201]
    );

    assert.equal(
        duplicates[0].body.checkoutReference,
        duplicates[1].body.checkoutReference
    );

    const created = duplicates.find(r => r.status === 201);

    assert.equal(created.body.orders.length, 2);
    assert.equal(await countOrders(customer.customerId), 2);

    pass('Concurrent duplicate checkout creates orders only once');

    // 6. Exact monetary values.

    const totals = Object.fromEntries(
        created.body.orders.map(order => [
            order.currency,
            order.total
        ])
    );

    assert.deepEqual(totals, {
        USD: '59.97',
        ILS: '25.00'
    });

    pass('Multi-store checkout preserves exact currency totals');

    // 7. Stock deduction.

    const firstStock = await stock(first.productId);
    const secondStock = await stock(second.productId);

    assert.equal(firstStock.quantity_on_hand, 17);
    assert.equal(firstStock.reserved_quantity, 2);
    assert.equal(secondStock.quantity_on_hand, 8);

    pass('Stock deducted exactly once without touching reservations');

    // 8. Payments.

    const [payments] = await db.execute(
        `SELECT p.status, p.method, p.currency,
            CAST(p.amount AS CHAR) AS amount
     FROM payments p
     JOIN orders o ON o.id = p.order_id
     WHERE o.customer_id = ?`,
        [customer.customerId]
    );

    assert.equal(payments.length, 2);

    for (const payment of payments) {
        assert.equal(payment.status, 'pending');
        assert.equal(payment.method, 'cash_on_delivery');
        assert.equal(payment.amount, totals[payment.currency]);
    }

    pass('Payment records created atomically');

    // 9. Cart cleared.

    assert.deepEqual((await getCart(customer)).items, []);

    pass('Successful checkout clears the cart');

    // 10. Retry after cart was refilled.

    await add(customer, first, 1);

    const replay = await checkout(customer, key);

    assert.equal(replay.status, 200);
    assert.equal(replay.body.replayed, true);
    assert.equal(await countOrders(customer.customerId), 2);
    assert.equal((await getCart(customer)).items[0].quantity, 1);

    pass('Idempotent replay preserves newly added cart items');

    // 11. Reusing key with different request.

    assert.equal(
        (await checkout(customer, key, other.addressId)).status,
        409
    );

    pass('Idempotency key reuse with different input rejected');

    // 12. LAST 100 UNITS EXPERIMENT.

    const limited = await seedProduct('10.00', 'USD', 100);
    const buyers = [];

    for (let i = 0; i < 12; i++) {
        const buyer = await seedCustomer();

        await add(buyer, limited, 10);

        buyers.push(buyer);
    }

    const startedAt = performance.now();

    const results = await Promise.all(
        buyers.map(buyer => checkout(buyer, randomUUID()))
    );

    const durationMs = performance.now() - startedAt;

    const successful = results.filter(r => r.status === 201);
    const rejected = results.filter(r => r.status === 409);
    const unexpected = results.filter(
        r => ![201, 409].includes(r.status)
    );

    const finalStock = await stock(limited.productId);

    const [[sold]] = await db.execute(
        `SELECT COALESCE(SUM(quantity), 0) AS total
     FROM order_items WHERE product_id = ?`,
        [limited.productId]
    );

    const [[movements]] = await db.execute(
        `SELECT COALESCE(SUM(quantity_delta), 0) AS total
     FROM inventory_movements
     WHERE product_id = ?
       AND movement_type = 'sale'`,
        [limited.productId]
    );

    const evidence = {
        concurrentWorkers: 12,
        initialStock: 100,
        requestedUnits: 120,
        successfulCheckouts: successful.length,
        rejectedCheckouts: rejected.length,
        unexpectedResponses: unexpected.length,
        soldUnits: Number(sold.total),
        inventoryMovementTotal: Number(movements.total),
        remainingStock: finalStock.quantity_on_hand,
        durationMs: Number(durationMs.toFixed(2))
    };

    console.log('\nLAST 100 UNITS EVIDENCE:');
    console.log(JSON.stringify(evidence, null, 2));

    assert.equal(successful.length, 10);
    assert.equal(rejected.length, 2);
    assert.equal(unexpected.length, 0);
    assert.equal(finalStock.quantity_on_hand, 0);
    assert.equal(Number(sold.total), 100);
    assert.equal(Number(movements.total), -100);

    for (let i = 0; i < buyers.length; i++) {
        const cart = await getCart(buyers[i]);

        if (results[i].status === 201) {
            assert.equal(cart.items.length, 0);
        } else {
            assert.equal(cart.items[0].quantity, 10);
        }
    }

    pass('Last 100 units: no overselling under concurrent checkout');

    // 13. Customer order history.

    const history = await request(
        'GET',
        '/customer/orders',
        customer.token
    );

    assert.equal(history.status, 200);
    assert.equal(history.body.orders.length, 2);

    pass('Customer sees own order history');

    // 14. Customer order details.

    const usdOrder = created.body.orders.find(
        order => order.currency === 'USD'
    );

    const ilsOrder = created.body.orders.find(
        order => order.currency === 'ILS'
    );

    const detail = await request(
        'GET',
        `/customer/orders/${usdOrder.orderId}`,
        customer.token
    );

    assert.equal(detail.status, 200);
    assert.equal(detail.body.order.items.length, 1);
    assert.equal(detail.body.order.total, '59.97');
    assert.equal(detail.body.order.payments.length, 1);

    pass('Order details include snapshots and payments');

    // 15. Customer isolation.

    const foreignOrder = await request(
        'GET',
        `/customer/orders/${usdOrder.orderId}`,
        other.token
    );

    assert.equal(foreignOrder.status, 404);

    pass('Customer cannot read another customer order');

    // 16. Concurrent duplicate cancellation.

    const cancelPath =
        `/customer/orders/${usdOrder.orderId}/cancel`;

    const cancellations = await Promise.all([
        request('POST', cancelPath, customer.token),
        request('POST', cancelPath, customer.token)
    ]);

    assert.ok(
        cancellations.every(result => result.status === 200)
    );

    assert.equal(
        cancellations.filter(
            result => result.body.order.changed
        ).length,
        1
    );

    assert.equal(
        (await stock(first.productId)).quantity_on_hand,
        20
    );

    assert.equal(
        (await stock(first.productId)).reserved_quantity,
        2
    );

    const [[returned]] = await db.execute(
        `SELECT COALESCE(SUM(quantity_delta), 0) AS total
   FROM inventory_movements
   WHERE product_id = ?
     AND movement_type = 'return'`,
        [first.productId]
    );

    assert.equal(Number(returned.total), 3);

    pass('Concurrent cancellation restores stock exactly once');

    // 17. Cancellation payment consistency.

    const cancelled = await request(
        'GET',
        `/customer/orders/${usdOrder.orderId}`,
        customer.token
    );

    assert.equal(cancelled.body.order.status, 'cancelled');
    assert.equal(cancelled.body.order.paymentStatus, 'failed');
    assert.equal(cancelled.body.order.payments[0].status, 'failed');

    pass('Cancellation updates order and payment atomically');

    // Create a merchant belonging to the second tenant.

    const merchant = await seedCustomer();

    await db.execute(
        `INSERT INTO tenant_memberships (
     tenant_id,
     user_id,
     role
   ) VALUES (?, ?, 'owner')`,
        [second.tenantId, merchant.userId]
    );

    const merchantPath =
        `/tenants/${second.tenantId}/stores/${second.storeId}/orders`;

    // 18. Merchant order listing.

    const sellerOrders = await request(
        'GET',
        merchantPath,
        merchant.token
    );

    assert.equal(sellerOrders.status, 200);
    assert.equal(sellerOrders.body.orders.length, 1);
    assert.equal(
        sellerOrders.body.orders[0].id,
        ilsOrder.orderId
    );

    pass('Merchant sees orders belonging to own store');

    // 19. Tenant isolation.

    const denied = await request(
        'GET',
        `/tenants/${first.tenantId}/stores/${first.storeId}/orders`,
        merchant.token
    );

    assert.equal(denied.status, 403);

    pass('Merchant cannot access another tenant orders');

    // 20. Unauthorized order modification.

    const statusPath =
        `${merchantPath}/${ilsOrder.orderId}/status`;

    const unauthorized = await request(
        'PATCH',
        statusPath,
        other.token,
        { status: 'confirmed' }
    );

    assert.equal(unauthorized.status, 403);

    pass('Non-member cannot update merchant orders');

    // 21. Reject invalid transitions.

    const invalidTransition = await request(
        'PATCH',
        statusPath,
        merchant.token,
        { status: 'delivered' }
    );

    assert.equal(invalidTransition.status, 409);

    pass('Invalid order status transitions rejected');

    // 22. Valid order lifecycle.

    for (const status of [
        'confirmed',
        'processing',
        'shipped',
        'delivered'
    ]) {
        const updated = await request(
            'PATCH',
            statusPath,
            merchant.token,
            { status }
        );

        assert.equal(updated.status, 200);
        assert.equal(updated.body.order.status, status);
    }

    pass('Merchant completes valid order lifecycle');

    // 23. Payment recorded on delivery.

    const delivered = await request(
        'GET',
        `${merchantPath}/${ilsOrder.orderId}`,
        merchant.token
    );

    assert.equal(delivered.status, 200);
    assert.equal(delivered.body.order.status, 'delivered');
    assert.equal(delivered.body.order.paymentStatus, 'paid');
    assert.equal(
        delivered.body.order.payments[0].status,
        'succeeded'
    );

    pass('Cash on delivery payment recorded on delivery');

    // 24. Delivered orders cannot be cancelled.

    const tooLate = await request(
        'POST',
        `/customer/orders/${ilsOrder.orderId}/cancel`,
        customer.token
    );

    assert.equal(tooLate.status, 409);
    assert.equal(
        (await stock(second.productId)).quantity_on_hand,
        8
    );

    pass('Delivered order cannot be cancelled or restocked');

    console.log(
        `\nALL ${passed} CHECKOUT AND ORDER CHECKS PASSED`
    );

} finally {
    try {
        if (server) {
            await new Promise(resolve => server.close(resolve));
        }

        if (verified) {
            await cleanup();
        }
    } finally {
        await db.end();
    }
}