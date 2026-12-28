import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import mysql from 'mysql2/promise';

import { createApp } from '../src/app.js';
import { assertDisposableDb, disposableTarget } from './disposable-db.mjs';

// Needs a disposable database with the schema: TEST_DB_SOCKET or TEST_DB_PORT on this machine, TEST_DB_NAME,
// TEST_DB_USER and TEST_DB_PASSWORD. It never runs against the shared server.

const runId = randomUUID();
const name = `OT Customer Test ${runId}`;

const emails = [
    `ot-${runId}-a@example.test`,
    `ot-${runId}-b@example.test`
];

const password = randomBytes(24).toString('hex');

const db = mysql.createPool({
    ...disposableTarget(process.env, process.env.TEST_DB_NAME || 'matjari_customers_test'),
    user: process.env.TEST_DB_USER,
    password: process.env.TEST_DB_PASSWORD,
    connectionLimit: 5,
    supportBigNumbers: true,
    bigNumberStrings: true
});

let server;
let fixturesStarted = false;
let passed = 0;

function pass(message) {
    passed++;
    console.log(`PASS ${passed}: ${message}`);
}

async function cleanup() {
    const conn = await db.getConnection();

    try {
        await conn.beginTransaction();

        const [users] = await conn.execute(
            `SELECT CAST(id AS CHAR) AS id
       FROM users
       WHERE email IN (?, ?)
         AND full_name = ?
       FOR UPDATE`,
            [...emails, name]
        );

        for (const user of users) {
            // Customer addresses are removed by ON DELETE CASCADE.
            await conn.execute(
                'DELETE FROM customers WHERE user_id = ?',
                [user.id]
            );

            await conn.execute(
                `DELETE FROM users
         WHERE id = ?
           AND email IN (?, ?)
           AND full_name = ?`,
                [user.id, ...emails, name]
            );
        }

        await conn.commit();

        const [[remaining]] = await conn.execute(
            `SELECT COUNT(*) AS total
       FROM users
       WHERE email IN (?, ?)`,
            emails
        );

        assert.equal(Number(remaining.total), 0);

        console.log('CLEANUP PASSED: No fixture users remain');
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        conn.release();
    }
}

try {
    // Verify the database target before writing anything.

    const [[target]] = await db.query(`
    SELECT
      DATABASE() AS dbName,
      @@hostname AS hostname,
      @@port AS port,
      VERSION() AS version
  `);

    await assertDisposableDb(db);

    console.log('Verified database:', target);
    console.log('Run ID:', runId);

    const app = createApp({
        db,
        jwtSecret: randomBytes(32).toString('hex')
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
                fullName: name,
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

    fixturesStarted = true;

    const tokenA = await createAccount(emails[0]);
    const tokenB = await createAccount(emails[1]);

    pass('Real registration and JWT authentication');

    const profile = '/customer/profile';
    const addresses = '/customer/addresses';

    // Test 1: Authentication

    assert.equal(
        (await request('GET', profile)).status,
        401
    );

    pass('Unauthenticated request rejected');

    // Test 2: Lazy customer creation

    const initial = await request('GET', profile, tokenA);

    assert.equal(initial.status, 200);
    assert.equal(initial.body.profile.customerId, null);

    pass('Customer profile is initially absent');

    // Test 3: Profile creation

    const created = await request(
        'PATCH',
        profile,
        tokenA,
        { phone: '0500000000' }
    );

    assert.equal(created.status, 200);
    assert.ok(created.body.profile.customerId);

    const customerId = created.body.profile.customerId;

    pass('Customer profile created in MySQL');

    // Test 4: Verify persistence independently

    const [[stored]] = await db.execute(
        'SELECT phone FROM customers WHERE id = ?',
        [customerId]
    );

    assert.equal(stored.phone, '0500000000');

    pass('Profile persistence verified directly in MySQL');

    // Test 5: Profile update

    const updated = await request(
        'PATCH',
        profile,
        tokenA,
        { phone: '0500000001' }
    );

    assert.equal(updated.status, 200);
    assert.equal(updated.body.profile.customerId, customerId);
    assert.equal(updated.body.profile.phone, '0500000001');

    pass('Profile updated without creating a duplicate');

    const address = {
        label: 'Home',
        recipientName: 'Test Recipient',
        line1: 'Test Street',
        city: 'Test City',
        country: 'Test Country'
    };

    // Test 6: First address

    const first = await request(
        'POST',
        addresses,
        tokenA,
        address
    );

    assert.equal(first.status, 201);
    assert.equal(first.body.address.isDefault, true);

    const firstId = first.body.address.id;

    pass('First address automatically becomes default');

    // Test 7: Second address

    const second = await request(
        'POST',
        addresses,
        tokenA,
        { ...address, label: 'Work' }
    );

    assert.equal(second.status, 201);
    assert.equal(second.body.address.isDefault, false);

    const secondId = second.body.address.id;

    pass('Second address created without changing default');

    // Test 8: Customer isolation

    const foreignList = await request(
        'GET',
        addresses,
        tokenB
    );

    assert.equal(foreignList.status, 200);
    assert.deepEqual(foreignList.body.addresses, []);

    const foreignDelete = await request(
        'DELETE',
        `${addresses}/${firstId}`,
        tokenB
    );

    assert.equal(foreignDelete.status, 404);

    pass('Customer B cannot access Customer A addresses');

    // Test 9: Concurrent default changes

    const results = await Promise.allSettled([
        request(
            'PUT',
            `${addresses}/${firstId}/default`,
            tokenA
        ),

        request(
            'PUT',
            `${addresses}/${secondId}/default`,
            tokenA
        )
    ]);

    for (const result of results) {
        assert.equal(result.status, 'fulfilled');
        assert.equal(result.value.status, 200);
    }

    const [[defaults]] = await db.execute(
        `SELECT COUNT(*) AS total
     FROM customer_addresses
     WHERE customer_id = ?
       AND is_default = 1`,
        [customerId]
    );

    assert.equal(Number(defaults.total), 1);

    pass('Concurrent requests preserve exactly one default address');

    // Test 10: Delete default address

    const list = await request('GET', addresses, tokenA);

    const currentDefault = list.body.addresses.find(
        item => item.isDefault
    );

    assert.ok(currentDefault);

    const deletion = await request(
        'DELETE',
        `${addresses}/${currentDefault.id}`,
        tokenA
    );

    assert.equal(deletion.status, 204);

    const remaining = await request('GET', addresses, tokenA);

    assert.equal(remaining.body.addresses.length, 1);
    assert.equal(remaining.body.addresses[0].isDefault, true);

    pass('Deleting default automatically assigns another address');

    console.log(`\nALL ${passed} CHECKS PASSED`);

} finally {
    try {
        if (server) {
            await new Promise(resolve => server.close(resolve));
        }

        if (fixturesStarted) {
            await cleanup();
        }
    } finally {
        await db.end();
    }
}