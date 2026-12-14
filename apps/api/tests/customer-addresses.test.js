import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';

import {
    registerCustomerAddresses
} from '../src/customer-addresses.js';

const validAddress = {
    label: 'Home',
    recipientName: 'Test Customer',
    line1: 'Test Street',
    city: 'Nablus',
    country: 'Palestine'
};

async function setup(t, options = {}) {
    let customers = [
        { id: '202', userId: '102' }
    ];

    let addresses = [
        {
            id: '900',
            customerId: '202',
            ...validAddress,
            line2: null,
            postalCode: null,
            isDefault: 1
        }
    ];

    let nextAddressId = 1000;
    let lastInsertId;
    let snapshot;

    const calls = [];

    function fields(row) {
        const { customerId, ...address } = row;
        return { ...address };
    }

    function owned(customerId) {
        return addresses.filter(
            row => row.customerId === customerId
        );
    }

    async function execute(rawSql, params = []) {
        const sql = rawSql.replace(/\s+/g, ' ').trim();

        // Authorization lock

        if (sql.includes('FROM users') &&
            sql.includes('FOR UPDATE')) {
            calls.push('lock-user');

            return [[{ id: params[0] }]];
        }

        // Lazy customer creation

        if (sql.startsWith('INSERT INTO customers')) {
            const userId = params[0];

            if (!customers.some(c => c.userId === userId)) {
                customers.push({
                    id: '201',
                    userId
                });
            }

            return [{ affectedRows: 1 }];
        }

        // Customer lock

        if (sql.includes('FROM customers') &&
            sql.includes('FOR UPDATE')) {
            calls.push('lock-customer');

            return [
                customers.filter(c => c.userId === params[0])
            ];
        }

        // List authenticated customer's addresses

        if (sql.includes('JOIN customers c')) {
            const customer = customers.find(
                c => c.userId === params[0]
            );

            if (!customer) return [[]];

            return [
                owned(customer.id)
                    .sort((a, b) =>
                        b.isDefault - a.isDefault ||
                        Number(a.id) - Number(b.id)
                    )
                    .map(fields)
            ];
        }

        // Find existing default

        if (sql.includes('AND is_default = 1')) {
            return [
                owned(params[0])
                    .filter(a => a.isDefault === 1)
                    .slice(0, 1)
            ];
        }

        // Create address

        if (sql.startsWith('INSERT INTO customer_addresses')) {
            const [
                customerId,
                label,
                recipientName,
                line1,
                line2,
                city,
                country,
                postalCode,
                isDefault
            ] = params;

            lastInsertId = String(nextAddressId++);

            addresses.push({
                id: lastInsertId,
                customerId,
                label,
                recipientName,
                line1,
                line2,
                city,
                country,
                postalCode,
                isDefault
            });

            return [{ affectedRows: 1 }];
        }

        // Read newly created address

        if (sql.includes('LAST_INSERT_ID()')) {
            return [
                owned(params[0])
                    .filter(a => a.id === lastInsertId)
                    .map(fields)
            ];
        }

        // Set default address

        if (sql.includes('SET is_default = CASE')) {
            const [addressId, customerId] = params;

            for (const address of owned(customerId)) {
                address.isDefault =
                    Number(address.id === addressId);
            }

            return [{ affectedRows: 1 }];
        }

        // Assign oldest remaining address

        if (sql.includes('SET is_default = 1')) {
            if (options.reassignmentFailure) {
                throw new Error('Simulated reassignment failure');
            }

            const remaining = owned(params[0])
                .sort((a, b) => Number(a.id) - Number(b.id));

            if (remaining.length) {
                remaining[0].isDefault = 1;
            }

            return [{
                affectedRows: remaining.length ? 1 : 0
            }];
        }

        // Update address

        if (sql.startsWith('UPDATE customer_addresses') &&
            sql.includes('SET label = ?')) {
            const [
                label,
                recipientName,
                line1,
                line2,
                city,
                country,
                postalCode,
                customerId,
                addressId
            ] = params;

            const address = owned(customerId)
                .find(a => a.id === addressId);

            if (!address) return [{ affectedRows: 0 }];

            Object.assign(address, {
                label,
                recipientName,
                line1,
                line2,
                city,
                country,
                postalCode
            });

            return [{ affectedRows: 1 }];
        }

        // Delete owned address

        if (sql.startsWith('DELETE FROM customer_addresses')) {
            const [customerId, addressId] = params;

            addresses = addresses.filter(a =>
                !(a.customerId === customerId &&
                    a.id === addressId)
            );

            return [{ affectedRows: 1 }];
        }

        // Find address by owner and ID

        if (sql.includes('FROM customer_addresses') &&
            sql.includes('FOR UPDATE')) {
            const [customerId, addressId] = params;

            return [
                owned(customerId)
                    .filter(a => a.id === addressId)
                    .map(fields)
            ];
        }

        throw new Error(`Unexpected SQL: ${sql}`);
    }

    const connection = {
        execute,

        async beginTransaction() {
            calls.push('begin');

            snapshot = structuredClone({
                customers,
                addresses
            });
        },

        async commit() {
            calls.push('commit');
        },

        async rollback() {
            calls.push('rollback');

            customers = snapshot.customers;
            addresses = snapshot.addresses;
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
            id: '101',
            platformRole: options.role ?? 'customer'
        };

        next();
    }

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

    const base =
        `http://127.0.0.1:${server.address().port}` +
        '/api/customer/addresses';

    async function request(method = 'GET', path = '', body) {
        const response = await fetch(base + path, {
            method,

            headers: {
                'Content-Type': 'application/json'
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

    async function create(overrides = {}) {
        const result = await request('POST', '', {
            ...validAddress,
            ...overrides
        });

        assert.equal(result.status, 201);

        return result.body.address;
    }

    return {
        request,
        create,
        calls
    };
}
test('unauthenticated access is rejected', async t => {
    const { request } = await setup(t, {
        unauthenticated: true
    });

    assert.equal((await request()).status, 401);
});


test('platform admin cannot access customer addresses', async t => {
    const { request } = await setup(t, {
        role: 'platform_admin'
    });

    assert.equal((await request()).status, 403);
});


test('customer without profile receives an empty list', async t => {
    const { request } = await setup(t);

    const result = await request();

    assert.equal(result.status, 200);
    assert.deepEqual(result.body.addresses, []);
});


test('first address automatically becomes default', async t => {
    const { create, calls } = await setup(t);

    const address = await create();

    assert.equal(address.isDefault, true);

    assert.deepEqual(calls, [
        'begin',
        'lock-user',
        'lock-customer',
        'commit',
        'release'
    ]);
});


test('second address is not default', async t => {
    const { create } = await setup(t);

    const first = await create();

    const second = await create({
        label: 'Work'
    });

    assert.equal(first.isDefault, true);
    assert.equal(second.isDefault, false);
});


test('updating address preserves default status', async t => {
    const { create, request } = await setup(t);

    const address = await create();

    const result = await request(
        'PUT',
        `/${address.id}`,
        {
            ...validAddress,
            city: 'Ramallah'
        }
    );

    assert.equal(result.status, 200);
    assert.equal(result.body.address.city, 'Ramallah');
    assert.equal(result.body.address.isDefault, true);
});


test('changing default leaves exactly one default', async t => {
    const { create, request } = await setup(t);

    await create();

    const second = await create({
        label: 'Work'
    });

    const result = await request(
        'PUT',
        `/${second.id}/default`
    );

    assert.equal(result.status, 200);

    const list = await request();

    const defaults = list.body.addresses.filter(
        address => address.isDefault
    );

    assert.equal(defaults.length, 1);
    assert.equal(defaults[0].id, second.id);
});


test('deleting default assigns oldest remaining address', async t => {
    const { create, request } = await setup(t);

    const first = await create();

    const second = await create({
        label: 'Work'
    });

    await create({
        label: 'Other'
    });

    const result = await request(
        'DELETE',
        `/${first.id}`
    );

    assert.equal(result.status, 204);

    const list = await request();

    assert.equal(list.body.addresses.length, 2);

    const defaults = list.body.addresses.filter(
        address => address.isDefault
    );

    assert.equal(defaults.length, 1);
    assert.equal(defaults[0].id, second.id);
});


test('deleting last address returns empty list', async t => {
    const { create, request } = await setup(t);

    const address = await create();

    assert.equal(
        (await request('DELETE', `/${address.id}`)).status,
        204
    );

    const result = await request();

    assert.deepEqual(result.body.addresses, []);
});


test('another customer address cannot be modified', async t => {
    const { create, request } = await setup(t);

    await create();

    assert.equal(
        (await request('PUT', '/900', validAddress)).status,
        404
    );

    assert.equal(
        (await request('PUT', '/900/default')).status,
        404
    );

    assert.equal(
        (await request('DELETE', '/900')).status,
        404
    );

    const result = await request();

    assert.equal(
        result.body.addresses.some(a => a.id === '900'),
        false
    );
});


test('invalid address fields and IDs are rejected', async t => {
    const { request, calls } = await setup(t);

    const invalidBodies = [
        {},
        { ...validAddress, city: '' },
        { ...validAddress, line1: 123 },
        { ...validAddress, label: 'x'.repeat(61) },
        { ...validAddress, customerId: '202' },
        { ...validAddress, isDefault: true }
    ];

    for (const body of invalidBodies) {
        const result = await request('POST', '', body);

        assert.equal(result.status, 400);
    }

    for (const id of ['0', '-1', 'abc', '18446744073709551616']) {
        const result = await request('DELETE', `/${id}`);

        assert.equal(result.status, 400);
    }

    assert.deepEqual(calls, []);
});


test('failed default reassignment rolls back deletion', async t => {
    const { create, request, calls } = await setup(t, {
        reassignmentFailure: true
    });

    const first = await create();

    await create({
        label: 'Work'
    });

    const result = await request(
        'DELETE',
        `/${first.id}`
    );

    assert.equal(result.status, 500);

    const list = await request();

    assert.equal(list.body.addresses.length, 2);

    assert.equal(
        list.body.addresses.find(a => a.id === first.id)
            .isDefault,
        true
    );

    assert.deepEqual(calls.slice(-2), [
        'rollback',
        'release'
    ]);
});