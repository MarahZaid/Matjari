import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { registerCustomerAddresses } from '../src/customer-addresses.js';
import { registerCustomers } from '../src/customers.js';

async function setup(t, options = {}) {
    let customer = options.customer ?? null;
    let transactionCustomer;

    const calls = [];

    const user = {
        id: '101',
        fullName: 'Test Customer',
        email: 'customer@example.test',
        platformRole: 'customer'
    };

    async function execute(sql, params) {
        if (sql.includes('FOR UPDATE')) {
            calls.push('lock-user');
            assert.deepEqual(params, [user.id]);

            return [options.disabled ? [] : [{ id: user.id }]];
        }

        if (sql.includes('INSERT INTO customers')) {
            calls.push('upsert-customer');

            assert.equal(params[0], user.id);

            if (options.writeFailure) {
                throw new Error('Simulated database failure');
            }

            customer = {
                id: customer?.id ?? '201',
                phone: params[1]
            };

            return [{ affectedRows: 1 }];
        }

        if (sql.includes('FROM customer_addresses a')) {
            assert.match(sql, /WHERE u\.id = CAST\(\? AS UNSIGNED\)/);
            assert.deepEqual(params, [user.id]);
            return [[{ id: '9007199254740993', label: 'Home', city: 'Gaza', isDefault: 1 }]];
        }

        if (sql.includes('LEFT JOIN customers')) {
            assert.deepEqual(params, [user.id]);

            return [[{
                userId: user.id,
                customerId: customer?.id ?? null,
                fullName: user.fullName,
                email: user.email,
                phone: customer?.phone ?? null
            }]];
        }

        throw new Error(`Unexpected SQL: ${sql}`);
    }

    const connection = {
        execute,

        async beginTransaction() {
            calls.push('begin');
            transactionCustomer = customer;
        },

        async commit() {
            calls.push('commit');
        },

        async rollback() {
            calls.push('rollback');
            customer = transactionCustomer;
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
            ...user,
            platformRole: options.role ?? 'customer'
        };

        next();
    }

    registerCustomers(app, db, auth);
    registerCustomerAddresses(app, db, auth);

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

    const base = `http://127.0.0.1:${server.address().port}`;

    async function request(method = 'GET', body, resource = 'profile') {
        const response = await fetch(
            `${base}/api/customer/${resource}`,
            {
                method,
                headers: {
                    'Content-Type': 'application/json'
                },
                ...(body !== undefined && {
                    body: JSON.stringify(body)
                })
            }
        );

        return {
            status: response.status,
            body: response.status === 204 ? null : await response.json()
        };
    }

    return {
        request,
        calls,
        getCustomer: () => customer
    };
}

test('unauthenticated requests are rejected', async t => {
    const { request } = await setup(t, {
        unauthenticated: true
    });

    assert.equal((await request()).status, 401);
});

test('platform admin cannot access customer profile', async t => {
    const { request } = await setup(t, {
        role: 'platform_admin'
    });

    assert.equal((await request()).status, 403);
});

test('GET returns identity without creating a customer', async t => {
    const { request, getCustomer, calls } = await setup(t);

    const result = await request();

    assert.equal(result.status, 200);
    assert.equal(result.body.profile.userId, '101');
    assert.equal(result.body.profile.customerId, null);
    assert.equal(result.body.profile.fullName, 'Test Customer');
    assert.equal(result.body.profile.email, 'customer@example.test');
    assert.equal(result.body.profile.phone, null);
    assert.equal(getCustomer(), null);
    assert.deepEqual(calls, []);
});

test('PATCH creates customer profile atomically', async t => {
    const { request, calls, getCustomer } = await setup(t);

    const result = await request('PATCH', {
        phone: '+970599123456'
    });

    assert.equal(result.status, 200);
    assert.equal(result.body.profile.customerId, '201');
    assert.equal(getCustomer().phone, '+970599123456');

    assert.deepEqual(calls, [
        'begin',
        'lock-user',
        'upsert-customer',
        'commit',
        'release'
    ]);
});

test('PATCH updates existing customer phone', async t => {
    const { request, getCustomer } = await setup(t, {
        customer: {
            id: '301',
            phone: '0599000000'
        }
    });

    const result = await request('PATCH', {
        phone: '0599111111'
    });

    assert.equal(result.status, 200);
    assert.equal(result.body.profile.customerId, '301');
    assert.equal(getCustomer().phone, '0599111111');
});

test('PATCH accepts null to remove phone', async t => {
    const { request, getCustomer } = await setup(t, {
        customer: {
            id: '301',
            phone: '0599000000'
        }
    });

    const result = await request('PATCH', {
        phone: null
    });

    assert.equal(result.status, 200);
    assert.equal(getCustomer().phone, null);
});

test('invalid phone numbers are rejected before transaction', async t => {
    const { request, calls } = await setup(t);

    for (const phone of ['abc', '123', '', 123456, '-----']) {
        const result = await request('PATCH', { phone });

        assert.equal(result.status, 400);
    }

    assert.deepEqual(calls, []);
});

test('client cannot override customer identity', async t => {
    const { request, calls } = await setup(t);

    const result = await request('PATCH', {
        userId: '999',
        phone: '0599111111'
    });

    assert.equal(result.status, 400);
    assert.deepEqual(calls, []);
});

test('disabled account is rejected inside transaction', async t => {
    const { request, calls, getCustomer } = await setup(t, {
        disabled: true
    });

    const result = await request('PATCH', {
        phone: '0599111111'
    });

    assert.equal(result.status, 403);
    assert.equal(getCustomer(), null);

    assert.deepEqual(calls, [
        'begin',
        'lock-user',
        'rollback',
        'release'
    ]);
});

test('database failure rolls back the transaction', async t => {
    const { request, calls, getCustomer } = await setup(t, {
        writeFailure: true
    });

    const result = await request('PATCH', {
        phone: '0599111111'
    });

    assert.equal(result.status, 500);
    assert.equal(getCustomer(), null);

    assert.deepEqual(calls, [
        'begin',
        'lock-user',
        'upsert-customer',
        'rollback',
        'release'
    ]);
});

test('account reads back the normalized phone and preserves a large customer ID', async t => {
    const { request } = await setup(t, {
        customer: { id: '9007199254740993', phone: null }
    });
    const saved = await request('PATCH', { phone: '  +970599123456  ' });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.profile.phone, '+970599123456');
    assert.equal(saved.body.profile.customerId, '9007199254740993');
    assert.deepEqual((await request()).body, saved.body);
});

test('address list is scoped to the signed-in user and maps the default flag', async t => {
    const { request } = await setup(t);
    const result = await request('GET', undefined, 'addresses');
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.addresses, [
        { id: '9007199254740993', label: 'Home', city: 'Gaza', isDefault: true }
    ]);
});

test('profile and address writes require the customer role before any transaction', async t => {
    for (const [options, status] of [[{ unauthenticated: true }, 401], [{ role: 'platform_admin' }, 403]]) {
        const { request, calls } = await setup(t, options);
        for (const [method, resource] of [
            ['PATCH', 'profile'], ['POST', 'addresses'], ['PUT', 'addresses/1'],
            ['PUT', 'addresses/1/default'], ['DELETE', 'addresses/1']
        ]) {
            assert.equal((await request(method, {}, resource)).status, status);
        }
        assert.deepEqual(calls, []);
    }
});
