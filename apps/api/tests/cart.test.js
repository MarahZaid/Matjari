import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';

import { registerCart } from '../src/cart.js';

async function setup(t, options = {}) {
    const products = {
        '15': {
            tenantId: '1',
            storeId: '10',
            name: 'Keyboard',
            sku: 'KB-01',
            primaryImageKey: '91:20261227231500123',
            price: '19.99',
            currency: 'USD',
            storeName: 'Electronics',
            storeSlug: 'electronics',
            active: 1,
            quantityOnHand: 10,
            reservedQuantity: 2
        },

        '16': {
            tenantId: '2',
            storeId: '20',
            name: 'Notebook',
            sku: 'NB-01',
            price: '12.50',
            currency: 'ILS',
            storeName: 'Stationery',
            storeSlug: 'stationery',
            active: 1,
            quantityOnHand: 100,
            reservedQuantity: 0
        },

        '17': {
            tenantId: '1',
            storeId: '10',
            name: 'Unavailable Product',
            sku: 'UP-01',
            price: '10.00',
            currency: 'USD',
            storeName: 'Electronics',
            storeSlug: 'electronics',
            active: 0,
            quantityOnHand: 50,
            reservedQuantity: 0
        }
    };

    let state = {
        events: [],
        customers: {
            '102': '202'
        },

        carts: {
            '202': '302'
        },

        items: [
            {
                id: '900',
                cartId: '302',
                productId: '15',
                quantity: 2
            }
        ]
    };

    let snapshot;
    let nextItemId = 1000;

    const calls = [];

    const ownedItems = cartId =>
        state.items.filter(
            item => item.cartId === cartId
        );

    async function execute(rawSql, params = []) {
        const sql = rawSql.replace(/\s+/g, ' ').trim();

        // Read cart using authenticated user ID.

        if (sql.includes('LEFT JOIN customers c')) {
            const customerId = state.customers[params[0]];
            const cartId = state.carts[customerId] ?? null;

            const items = ownedItems(cartId);

            if (!items.length) {
                return [[{
                    cartId,
                    itemId: null
                }]];
            }

            return [
                items.map(item => {
                    const product = products[item.productId];

                    return {
                        cartId,
                        itemId: item.id,
                        productId: item.productId,
                        quantity: item.quantity,
                        ...product,
                        productActive: product.active,
                        storeStatus: 'active',
                        tenantStatus: 'active'
                    };
                })
            ];
        }

        // Lock authenticated user.

        if (sql.includes('FROM users') &&
            sql.includes('FOR UPDATE')) {
            calls.push('lock-user');

            return [[{ id: params[0] }]];
        }

        // Lazy customer creation.

        if (sql.startsWith('INSERT INTO customers')) {
            const userId = params[0];

            state.customers[userId] ??= '201';

            return [{ affectedRows: 1 }];
        }

        if (sql.includes('FROM customers') &&
            sql.includes('FOR UPDATE')) {
            calls.push('lock-customer');

            const id = state.customers[params[0]];

            return [id ? [{ id }] : []];
        }

        // Lazy cart creation.

        if (sql.startsWith('INSERT INTO carts')) {
            const customerId = params[0];

            state.carts[customerId] ??= '301';

            return [{ affectedRows: 1 }];
        }

        if (sql.includes('FROM carts') &&
            sql.includes('FOR UPDATE')) {
            calls.push('lock-cart');

            const id = state.carts[params[0]];

            return [id ? [{ id }] : []];
        }

        // Find existing cart item.

        if (sql.startsWith('SELECT quantity FROM cart_items')) {
            const [cartId, productId] = params;

            return [
                ownedItems(cartId)
                    .filter(item => item.productId === productId)
            ];
        }

        // Cart item limit.

        if (sql.startsWith('SELECT id FROM cart_items')) {
            if (options.cartFull) {
                return [
                    Array.from(
                        { length: 100 },
                        (_, i) => ({ id: String(i + 1) })
                    )
                ];
            }

            return [ownedItems(params[0])];
        }

        // Discover product scope.

        if (
            sql.includes('FROM products') &&
            sql.includes('AS tenantId')
        ) {
            const product = products[params[0]];

            return [
                product
                    ? [{
                        tenantId: product.tenantId,
                        storeId: product.storeId
                    }]
                    : []
            ];
        }

        // Tenant validation.

        if (sql.includes('FROM tenants')) {
            calls.push('lock-tenant');

            return [[{ status: 'active' }]];
        }

        // Store validation.

        if (sql.includes('FROM stores')) {
            calls.push('lock-store');

            return [[{ status: 'active' }]];
        }

        // Product validation.

        if (sql.includes('FROM products')) {
            calls.push('lock-product');

            const [tenantId, storeId, productId] = params;
            const product = products[productId];

            return [
                product &&
                    product.tenantId === tenantId &&
                    product.storeId === storeId
                    ? [{ active: product.active }]
                    : []
            ];
        }

        // Inventory validation.

        if (sql.includes('FROM inventory')) {
            calls.push('lock-inventory');

            const product = products[params[2]];

            return [
                product
                    ? [{
                        quantityOnHand: product.quantityOnHand,
                        reservedQuantity: product.reservedQuantity
                    }]
                    : []
            ];
        }

        // Add item.

        if (sql.startsWith('INSERT INTO cart_items')) {
            const [
                cartId,
                tenantId,
                storeId,
                productId,
                quantity
            ] = params;

            assert.equal(
                products[productId].tenantId,
                tenantId
            );

            assert.equal(
                products[productId].storeId,
                storeId
            );

            state.items.push({
                id: String(nextItemId++),
                cartId,
                productId,
                quantity
            });

            return [{ affectedRows: 1 }];
        }

        // Update quantity.

        if (sql.startsWith('UPDATE cart_items')) {
            const [quantity, cartId, productId] = params;

            const item = ownedItems(cartId)
                .find(item => item.productId === productId);

            if (!item) {
                return [{ affectedRows: 0 }];
            }

            item.quantity = quantity;

            return [{ affectedRows: 1 }];
        }

        // Delete item or clear cart.

        if (sql.startsWith('DELETE FROM cart_items')) {
            const [cartId, productId] = params;

            const before = state.items.length;

            state.items = state.items.filter(item =>
                !(
                    item.cartId === cartId &&
                    (
                        productId === undefined ||
                        item.productId === productId
                    )
                )
            );

            return [{
                affectedRows: before - state.items.length
            }];
        }

        if (sql.startsWith('INSERT INTO events')) {
            if (options.eventFailure) throw new Error('Simulated analytics failure');
            state.events.push(params);
            return [{ affectedRows: 1 }];
        }

        // Update cart timestamp.

        if (sql.startsWith('UPDATE carts')) {
            if (options.writeFailure) {
                throw new Error('Simulated database failure');
            }

            return [{ affectedRows: 1 }];
        }

        throw new Error(`Unexpected SQL: ${sql}`);
    }

    const connection = {
        execute,

        async query(sql) { assert.equal(sql, 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED'); return [{}]; },
        async beginTransaction() {
            calls.push('begin');

            snapshot = structuredClone(state);
        },

        async commit() {
            calls.push('commit');
        },

        async rollback() {
            calls.push('rollback');

            state = snapshot;
        },

        release() {
            calls.push('release');
        }
    };

    const db = {
        execute,

        async getConnection() {
            return connection;
        }
    };

    const app = express();

    app.use(express.json());

    function auth(req, res, next) {
        if (options.unauthenticated) {
            return res.status(401).json({
                error: 'Authentication required'
            });
        }

        req.user = {
            id: req.get('X-Test-User') ?? '101',
            platformRole: options.role ?? 'customer'
        };

        next();
    }

    registerCart(app, db, auth);

    app.use((err, req, res, next) => {
        res.status(500).json({
            error: 'Internal server error'
        });
    });

    const server = app.listen(0, '127.0.0.1');

    await once(server, 'listening');

    t.after(() => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
    }));

    const base =
        `http://127.0.0.1:${server.address().port}/api/cart`;

    async function request(
        method = 'GET',
        path = '',
        body,
        userId = '101'
    ) {
        const response = await fetch(base + path, {
            method,

            headers: {
                'Content-Type': 'application/json',
                'X-Test-User': userId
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

    async function add(productId = '15', quantity = 1) {
        return request('POST', '/items', {
            productId,
            quantity
        });
    }

    return {
        request,
        add,
        calls,
        products,
        getState: () => structuredClone(state)
    };
}
test('C01: unauthenticated requests are rejected', async t => {
    const { request } = await setup(t, {
        unauthenticated: true
    });

    assert.equal((await request()).status, 401);
});


test('C02: platform admin cannot access customer cart', async t => {
    const { request } = await setup(t, {
        role: 'platform_admin'
    });

    assert.equal((await request()).status, 403);
});


test('C03: customer without cart receives empty cart', async t => {
    const { request, getState } = await setup(t);

    const result = await request();

    assert.equal(result.status, 200);
    assert.equal(result.body.cart.cartId, null);
    assert.deepEqual(result.body.cart.items, []);
    assert.equal(result.body.cart.canCheckout, false);

    assert.equal(
        getState().customers['101'],
        undefined
    );
});


test('C04: adding first product creates customer and cart', async t => {
    const {
        add,
        request,
        products,
        calls
    } = await setup(t);

    assert.equal((await add('15', 3)).status, 201);

    const result = await request();

    assert.equal(result.body.cart.cartId, '301');
    assert.equal(result.body.cart.items.length, 1);
    assert.equal(result.body.cart.items[0].quantity, 3);
    assert.equal(result.body.cart.canCheckout, true);

    // Adding to cart must not deduct or reserve stock.

    assert.equal(products['15'].quantityOnHand, 10);
    assert.equal(products['15'].reservedQuantity, 2);

    assert.deepEqual(calls, [
        'begin',
        'lock-user',
        'lock-customer',
        'lock-cart',
        'lock-tenant',
        'lock-store',
        'lock-product',
        'lock-inventory',
        'commit',
        'release'
    ]);
});


test('C05: adding existing product increases quantity', async t => {
    const { add, request } = await setup(t);

    assert.equal((await add('15', 2)).status, 201);
    assert.equal((await add('15', 3)).status, 201);

    const result = await request();

    assert.equal(result.body.cart.items.length, 1);
    assert.equal(result.body.cart.items[0].quantity, 5);
});


test('C06: PATCH replaces existing quantity', async t => {
    const { add, request } = await setup(t);

    await add('15', 2);

    const updated = await request(
        'PATCH',
        '/items/15',
        { quantity: 4 }
    );

    assert.equal(updated.status, 200);
    assert.equal(updated.body.item.quantity, 4);

    const result = await request();

    assert.equal(result.body.cart.items[0].quantity, 4);
});


test('C07: reserved stock is excluded from available stock', async t => {
    const { add, getState, calls } = await setup(t);

    // On hand = 10, reserved = 2.
    // Available = 8.

    const result = await add('15', 9);

    assert.equal(result.status, 409);

    assert.equal(
        getState().customers['101'],
        undefined
    );

    assert.deepEqual(calls.slice(-2), [
        'rollback',
        'release'
    ]);

    assert.equal((await add('15', 8)).status, 201);
    assert.equal((await add('15', 1)).status, 409);
});


test('C08: unavailable and missing products are rejected', async t => {
    const { add, getState } = await setup(t);

    assert.equal((await add('17', 1)).status, 409);
    assert.equal((await add('999', 1)).status, 404);

    assert.equal(
        getState().customers['101'],
        undefined
    );
});


test('C09: invalid quantities and fields are rejected', async t => {
    const { request, calls } = await setup(t);

    for (const quantity of [
        0,
        -1,
        1.5,
        '2',
        null,
        4294967296
    ]) {
        const result = await request(
            'POST',
            '/items',
            {
                productId: '15',
                quantity
            }
        );

        assert.equal(result.status, 400);
    }

    const invalid = await request(
        'POST',
        '/items',
        {
            productId: '15',
            quantity: 1,
            price: '0.01'
        }
    );

    assert.equal(invalid.status, 400);
    assert.deepEqual(calls, []);
});


test('C10: multi-currency totals use exact arithmetic', async t => {
    const { add, request } = await setup(t);

    await add('15', 3);
    await add('16', 2);

    const result = await request();

    const { items, totals, itemCount } = result.body.cart;

    assert.equal(items.length, 2);
    assert.equal(itemCount, 5);

    assert.equal(items[0].lineTotal, '59.97');
    assert.equal(items[1].lineTotal, '25.00');

    assert.deepEqual(totals, [
        {
            currency: 'USD',
            amount: '59.97'
        },
        {
            currency: 'ILS',
            amount: '25.00'
        }
    ]);
});


test('C11: customer can remove items and clear cart', async t => {
    const { add, request } = await setup(t);

    await add('15', 2);
    await add('16', 1);

    assert.equal(
        (await request('DELETE', '/items/15')).status,
        204
    );

    let result = await request();

    assert.equal(result.body.cart.items.length, 1);

    assert.equal(
        result.body.cart.items[0].productId,
        '16'
    );

    assert.equal(
        (await request('DELETE')).status,
        204
    );

    result = await request();

    assert.deepEqual(result.body.cart.items, []);
    assert.equal(result.body.cart.canCheckout, false);
});


test('C12: customers cannot modify each other carts', async t => {
    const { add, request } = await setup(t);

    const before = await request(
        'GET',
        '',
        undefined,
        '102'
    );

    assert.equal(before.body.cart.items[0].quantity, 2);

    const foreignUpdate = await request(
        'PATCH',
        '/items/15',
        { quantity: 7 }
    );

    assert.equal(foreignUpdate.status, 404);

    await add('15', 1);

    await request('DELETE');

    const after = await request(
        'GET',
        '',
        undefined,
        '102'
    );

    assert.deepEqual(
        after.body.cart,
        before.body.cart
    );
});


test('C13: database failure rolls back all changes', async t => {
    const { add, getState, calls } = await setup(t, {
        writeFailure: true
    });

    const before = getState();

    const result = await add('15', 3);

    assert.equal(result.status, 500);

    assert.deepEqual(getState(), before);

    assert.deepEqual(calls.slice(-2), [
        'rollback',
        'release'
    ]);
});


test('C14: cart cannot exceed distinct product limit', async t => {
    const { add } = await setup(t, {
        cartFull: true
    });

    const result = await add('15', 1);

    assert.equal(result.status, 409);

    assert.equal(
        result.body.error,
        'Cart item limit reached'
    );
});


test('C15: unavailable cart item disables checkout', async t => {
    const { add, request, products } = await setup(t);

    await add('15', 5);

    // Another customer purchased stock.

    products['15'].quantityOnHand = 4;

    const result = await request();

    assert.equal(result.body.cart.items.length, 1);

    assert.equal(
        result.body.cart.items[0].availableQuantity,
        2
    );

    assert.equal(
        result.body.cart.items[0].purchasable,
        false
    );

    assert.equal(result.body.cart.canCheckout, false);
});
test('add-to-cart event is transactional and cart returns scoped primary image', async t => {
    const { add, request, getState } = await setup(t);
    assert.equal((await add()).status,201);
    assert.deepEqual(getState().events,[['1','10','add_to_cart',JSON.stringify({productId:'15',quantity:1})]]);
    const { body } = await request();
    assert.deepEqual(body.cart.items[0].primaryImage,{id:'91',url:'/api/products/15/media/91?v=20261227231500123'});
    assert.equal((await add('15',100)).status,409);
    assert.equal(getState().events.length,1);
});
test('failed event write rolls back cart change', async t => {
    const { add, getState } = await setup(t,{eventFailure:true});
    const before=getState();
    assert.equal((await add()).status,500);
    assert.deepEqual(getState(),before);
});
