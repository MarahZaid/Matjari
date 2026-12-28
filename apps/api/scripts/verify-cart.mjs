import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import mysql from 'mysql2/promise';
import { assertDisposableDb } from './disposable-db.mjs';

import { createApp } from '../src/app.js';
import { createRedisServices } from '../src/redis.js';
const runId = randomUUID();

const emails = [
    `cart-${runId}-a@example.test`,
    `cart-${runId}-b@example.test`
];

const password = randomBytes(24).toString('hex');

const db = mysql.createPool({
    host: '127.0.0.1',
    port: 3308,
    user: 'matjari_orders_test_app',
    password: process.env.DB_PASSWORD,
    database: 'matjari_orders_test',
    connectionLimit: 10,
    supportBigNumbers: true,
    bigNumberStrings: true
});

let server;
let redis = null;
let passed = 0;
let verified = false;

const fixtures = [];

function pass(message) {
    console.log(`PASS ${++passed}: ${message}`);
}

async function seedProduct(currency, price, stock, reserved) {
    const conn = await db.getConnection();

    try {
        await conn.beginTransaction();

        const slug = `cart-test-${randomUUID()}`;

        const [tenant] = await conn.execute(
            `INSERT INTO tenants (name, slug)
       VALUES (?, ?)`,
            ['Cart Test Tenant', slug]
        );

        const tenantId = String(tenant.insertId);

        const [store] = await conn.execute(
            `INSERT INTO stores (
         tenant_id, name, slug, currency
       ) VALUES (?, ?, ?, ?)`,
            [tenantId, 'Cart Test Store', slug, currency]
        );

        const storeId = String(store.insertId);

        const [product] = await conn.execute(
            `INSERT INTO products (
         tenant_id, store_id, sku,
         name, price, currency
       ) VALUES (?, ?, ?, ?, ?, ?)`,
            [
                tenantId,
                storeId,
                'TEST-SKU',
                'Cart Test Product',
                price,
                currency
            ]
        );

        const productId = String(product.insertId);

        await conn.execute(
            `INSERT INTO inventory (
         product_id, tenant_id, store_id,
         quantity_on_hand, reserved_quantity
       ) VALUES (?, ?, ?, ?, ?)`,
            [
                productId,
                tenantId,
                storeId,
                stock,
                reserved
            ]
        );

        await conn.commit();

        const fixture = {
            tenantId,
            storeId,
            productId,
            slug
        };

        fixtures.push(fixture);

        return fixture;

    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        conn.release();
    }
}

async function cleanup() {
    const conn = await db.getConnection();

    try {
        await conn.beginTransaction();

        // Removing fixture customers cascades to carts and items.

        await conn.execute(
            `DELETE FROM customers
       WHERE user_id IN (
         SELECT id FROM users
         WHERE email IN (?, ?)
       )`,
            emails
        );

        await conn.execute(
            'DELETE FROM users WHERE email IN (?, ?)',
            emails
        );

        for (const fixture of fixtures) {
            const { productId, storeId, tenantId, slug } = fixture;

            await conn.execute('DELETE FROM events WHERE tenant_id = ? AND store_id = ?', [tenantId, storeId]);

            await conn.execute(
                'DELETE FROM inventory WHERE product_id = ?',
                [productId]
            );

            await conn.execute(
                'DELETE FROM products WHERE id = ? AND store_id = ? AND tenant_id = ?',
                [productId, storeId, tenantId]
            );

            await conn.execute(
                'DELETE FROM stores WHERE id = ? AND tenant_id = ? AND slug = ?',
                [storeId, tenantId, slug]
            );

            await conn.execute(
                'DELETE FROM tenants WHERE id = ? AND slug = ?',
                [tenantId, slug]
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
    SELECT
      DATABASE() AS dbName,
      VERSION() AS version,
      @@hostname AS hostname,
      @@port AS port
  `);
    await assertDisposableDb(db);

    assert.equal(target.dbName, 'matjari_orders_test');
    assert.equal(target.hostname, 'DESKTOP-LUEKL7G');
    assert.equal(Number(target.port), 3308);
    assert.match(target.version, /^8\.4\./);

    verified = true;

    console.log('Verified database:', target);
    console.log('Run ID:', runId);

    const first = await seedProduct('USD', '19.99', 10, 2);
    const second = await seedProduct('ILS', '12.50', 100, 0);

    console.log('Fixture products:', fixtures);

    redis = process.env.CART_REDIS_TEST === '1'
        ? await createRedisServices(
            'redis://127.0.0.1:6379',
            `matjari:integration:${runId}`
        )
        : null;

    const app = createApp({
        db,
        jwtSecret: randomBytes(32).toString('hex'),
        redis
    });

    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const base = `http://127.0.0.1:${server.address().port}/api`;

    async function request(method, path, token, body) {
        const response = await fetch(base + path, {
            method,

            headers: {
                'Content-Type': 'application/json',

                ...(token && {
                    Authorization: `Bearer ${token}`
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

    async function createAccount(email) {
        const registration = await request(
            'POST',
            '/auth/register',
            null,
            {
                fullName: 'Cart Integration Test',
                email,
                password,
                passwordConfirmation: password
            }
        );

        assert.equal(registration.status, 201);

        const login = await request(
            'POST',
            '/auth/login',
            null,
            { email, password }
        );

        assert.equal(login.status, 200);
        assert.ok(login.body.token);

        return login.body.token;
    }

    const tokenA = await createAccount(emails[0]);
    const tokenB = await createAccount(emails[1]);

    function add(token, productId, quantity) {
        return request('POST', '/cart/items', token, {
            productId,
            quantity
        });
    }

    async function getCart(token) {
        const result = await request('GET', '/cart', token);

        assert.equal(result.status, 200);

        return result.body.cart;
    }

    // Test 1: Empty cart

    const empty = await getCart(tokenA);

    assert.equal(empty.cartId, null);
    assert.deepEqual(empty.items, []);

    pass('Empty cart without automatic database creation');

    // Test 2: First product

    const added = await add(tokenA, first.productId, 1);

    assert.equal(added.status, 201);

    let cart = await getCart(tokenA);

    assert.ok(cart.cartId);
    assert.equal(cart.items[0].quantity, 1);

    pass('Lazy customer and cart creation');

    // Test 3: Concurrent additions

    const concurrent = await Promise.allSettled(
        Array.from({ length: 4 }, () =>
            add(tokenA, first.productId, 1)
        )
    );

    for (const result of concurrent) {
        assert.equal(result.status, 'fulfilled');
        assert.equal(result.value.status, 201);
    }

    cart = await getCart(tokenA);

    assert.equal(cart.items.length, 1);
    assert.equal(cart.items[0].quantity, 5);

    pass('Concurrent additions without lost updates');

    // Test 4: Reserved inventory

    const rejected = await add(
        tokenA,
        first.productId,
        4
    );

    assert.equal(rejected.status, 409);

    cart = await getCart(tokenA);

    assert.equal(cart.items[0].quantity, 5);
    assert.equal(cart.items[0].availableQuantity, 8);

    pass('Insufficient available stock rejected without changing cart');

    // Test 5: Independent customer carts

    assert.deepEqual((await getCart(tokenB)).items, []);

    assert.equal(
        (await add(tokenB, first.productId, 8)).status,
        201
    );

    assert.equal((await getCart(tokenA)).items[0].quantity, 5);
    assert.equal((await getCart(tokenB)).items[0].quantity, 8);

    pass('Customer isolation and independent quantities');

    // Test 6: Adding to cart does not modify inventory

    const [[stock]] = await db.execute(
        `SELECT quantity_on_hand, reserved_quantity
     FROM inventory
     WHERE product_id = ?`,
        [first.productId]
    );

    assert.equal(stock.quantity_on_hand, 10);
    assert.equal(stock.reserved_quantity, 2);

    pass('Inventory unchanged after cart operations');

    // Test 7: Multi-store and multi-currency cart

    assert.equal(
        (await add(tokenA, second.productId, 2)).status,
        201
    );

    cart = await getCart(tokenA);

    assert.equal(cart.items.length, 2);

    const totals = Object.fromEntries(
        cart.totals.map(item => [
            item.currency,
            item.amount
        ])
    );

    assert.deepEqual(totals, {
        USD: '99.95',
        ILS: '25.00'
    });

    pass('Exact multi-currency totals across separate tenants');

    // Test 8: Replace quantity

    const updated = await request(
        'PATCH',
        `/cart/items/${first.productId}`,
        tokenA,
        { quantity: 3 }
    );

    assert.equal(updated.status, 200);
    assert.equal(updated.body.item.quantity, 3);

    pass('Cart quantity replacement');

    // Test 9: Inventory changes after adding product

    await db.execute(
        `UPDATE inventory
     SET quantity_on_hand = 4
     WHERE product_id = ?`,
        [first.productId]
    );
    if (redis) {
        await new Promise(resolve => setTimeout(resolve, 10500));
    }
    cart = await getCart(tokenA);

    const unavailable = cart.items.find(
        item => item.productId === first.productId
    );

    assert.equal(unavailable.availableQuantity, 2);
    assert.equal(unavailable.purchasable, false);
    assert.equal(cart.canCheckout, false);

    pass('Cart detects stock changes and prevents checkout');

    // Test 10: Suspended tenant

    await db.execute(
        `UPDATE tenants
     SET status = 'suspended'
     WHERE id = ?`,
        [second.tenantId]
    );

    assert.equal(
        (await add(tokenB, second.productId, 1)).status,
        409
    );

    pass('Suspended tenant products cannot be added');

    // Test 11: Remove and clear

    assert.equal(
        (await request(
            'DELETE',
            `/cart/items/${first.productId}`,
            tokenA
        )).status,
        204
    );

    assert.equal((await getCart(tokenA)).items.length, 1);

    assert.equal(
        (await request('DELETE', '/cart', tokenA)).status,
        204
    );

    assert.deepEqual((await getCart(tokenA)).items, []);

    assert.equal((await getCart(tokenB)).items.length, 1);

    pass('Remove and clear preserve other customer carts');
    if (redis) {
        const logout = await request(
            'POST',
            '/auth/logout',
            tokenA
        );

        assert.equal(logout.status, 204);

        const revoked = await request(
            'GET',
            '/cart',
            tokenA
        );

        assert.equal(revoked.status, 401);

        pass('Logout revokes the JWT session');

        assert.equal(
            (await request('GET', '/cart', tokenB)).status,
            200
        );

        assert.equal(
            (await request('POST', '/auth/logout', tokenB)).status,
            204
        );

        pass('Revoking one session preserves other sessions');
    }
    console.log(`\nALL ${passed} CHECKS PASSED`);

} finally {
    try {
        if (server) {
            await new Promise(resolve => server.close(resolve));
        }

        if (verified) {
            await cleanup();
        }
    } finally {
        redis?.close();
        await db.end();
    }
}