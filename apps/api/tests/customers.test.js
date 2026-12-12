import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';

const secret = 'a'.repeat(40);

function token(userId) {
  return jwt.sign({}, secret, {
    subject: String(userId),
    expiresIn: '1h'
  });
}

test('customer profile requires authentication and customer role', async () => {
  const queries = [];

  const db = {
    execute: async (sql, params) => {
      queries.push({ sql, params });

      if (sql.includes('FROM users WHERE id = ?')) {
        const userId = String(params[0]);

        return [[{
          id: userId,
          fullName: 'Test User',
          email: 'test@example.com',
          platformRole: userId === '2' ? 'platform_admin' : 'customer',
          status: 'active'
        }]];
      }

      if (sql.includes('LEFT JOIN customers')) {
        return [[{
          customerId: '10',
          userId: '1',
          fullName: 'Test User',
          email: 'test@example.com',
          phone: '0599000000'
        }]];
      }

      return [[]];
    }
  };

  const server = createApp({ db, jwtSecret: secret }).listen(0);
  await new Promise(resolve => server.once('listening', resolve));

  try {
    const base = `http://127.0.0.1:${server.address().port}`;

    const visitor = await fetch(`${base}/api/customers/me`);
    assert.equal(visitor.status, 401);

    const admin = await fetch(`${base}/api/customers/me`, {
      headers: { authorization: `Bearer ${token('2')}` }
    });
    assert.equal(admin.status, 403);

    const customer = await fetch(`${base}/api/customers/me`, {
      headers: { authorization: `Bearer ${token('1')}` }
    });
    assert.equal(customer.status, 200);

    const body = await customer.json();

    assert.equal(body.customer.customerId, '10');
    assert.equal(body.customer.fullName, 'Test User');
    assert.equal(body.customer.phone, '0599000000');

    const profileQuery = queries.find(q =>
      q.sql.includes('LEFT JOIN customers')
    );

    assert.ok(profileQuery);
    assert.deepEqual(profileQuery.params, ['1']);

  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('new customer without a profile record can view account', async () => {
  const db = {
    execute: async sql => {
      if (sql.includes('FROM users WHERE id = ?')) {
        return [[{
          id: '3',
          fullName: 'New Customer',
          email: 'new@example.com',
          platformRole: 'customer',
          status: 'active'
        }]];
      }

      if (sql.includes('LEFT JOIN customers')) {
        return [[{
          customerId: null,
          userId: '3',
          fullName: 'New Customer',
          email: 'new@example.com',
          phone: null
        }]];
      }

      return [[]];
    }
  };

  const server = createApp({ db, jwtSecret: secret }).listen(0);
  await new Promise(resolve => server.once('listening', resolve));

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/customers/me`,
      { headers: { authorization: `Bearer ${token('3')}` } }
    );

    assert.equal(response.status, 200);

    const body = await response.json();
    assert.equal(body.customer.customerId, null);
    assert.equal(body.customer.fullName, 'New Customer');

  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('customer can update phone securely', async () => {
  const queries = [];

  const db = {
    execute: async (sql, params) => {
      queries.push({ sql, params });

      if (sql.includes('FROM users WHERE id = ?')) {
        const userId = String(params[0]);

        return [[{
          id: userId,
          fullName: 'Test User',
          email: 'test@example.com',
          platformRole: userId === '2' ? 'platform_admin' : 'customer',
          status: 'active'
        }]];
      }

      return [[]];
    }
  };

  const server = createApp({ db, jwtSecret: secret }).listen(0);
  await new Promise(resolve => server.once('listening', resolve));

  try {
    const url = `http://127.0.0.1:${server.address().port}/api/customers/me`;

    const patch = (userId, body) => fetch(url, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token(userId)}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    // 1. Unauthenticated visitors cannot update a profile.
    const visitor = await fetch(url, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: '0599000000' })
    });
    assert.equal(visitor.status, 401);

    // 2. Platform admins cannot use customer profile updates.
    const admin = await patch('2', { phone: '0599000000' });
    assert.equal(admin.status, 403);

    // 3. Missing and invalid phone values are rejected.
    const missing = await patch('1', {});
    assert.equal(missing.status, 400);

    const invalid = await patch('1', { phone: 'abc!' });
    assert.equal(invalid.status, 400);

    const tooLong = await patch('1', { phone: '1'.repeat(31) });
    assert.equal(tooLong.status, 400);

    // Invalid requests must not write anything.
    assert.equal(
      queries.filter(q => q.sql.includes('INSERT INTO customers')).length,
      0
    );

    // 4. Customer can save a valid phone number.
    const updated = await patch('1', { phone: '0599123456' });
    assert.equal(updated.status, 200);

    const result = await updated.json();
    assert.equal(result.phone, '0599123456');

    // 5. Customer can remove the phone number.
    const cleared = await patch('1', { phone: null });
    assert.equal(cleared.status, 200);

    const clearedBody = await cleared.json();
    assert.equal(clearedBody.phone, null);

    // 6. Database writes must target the authenticated user.
    const writes = queries.filter(q =>
      q.sql.includes('INSERT INTO customers')
    );

    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0].params, [
      '1', '0599123456', '0599123456'
    ]);
    assert.deepEqual(writes[1].params, [
      '1', null, null
    ]);

  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('customer can view only their own addresses', async () => {
  const queries = [];

  const db = {
    execute: async (sql, params) => {
      queries.push({ sql, params });

      if (sql.includes('FROM users WHERE id = ?')) {
        const userId = String(params[0]);

        return [[{
          id: userId,
          fullName: 'Test User',
          email: 'test@example.com',
          platformRole: userId === '2' ? 'platform_admin' : 'customer',
          status: 'active'
        }]];
      }

      if (sql.includes('FROM customer_addresses a')) {
        return [[{
          id: '10',
          label: 'Home',
          recipientName: 'Test User',
          line1: 'Test Street',
          line2: null,
          city: 'Gaza',
          country: 'Palestine',
          postalCode: null,
          isDefault: 1
        }]];
      }

      return [[]];
    }
  };

  const server = createApp({ db, jwtSecret: secret }).listen(0);
  await new Promise(resolve => server.once('listening', resolve));

  try {
    const url =
      `http://127.0.0.1:${server.address().port}/api/customers/me/addresses`;

    // Visitors must sign in.
    const visitor = await fetch(url);
    assert.equal(visitor.status, 401);

    // Platform admins cannot access customer addresses.
    const admin = await fetch(url, {
      headers: { authorization: `Bearer ${token('2')}` }
    });
    assert.equal(admin.status, 403);

    // Customer can view addresses.
    const customer = await fetch(url, {
      headers: { authorization: `Bearer ${token('1')}` }
    });

    assert.equal(customer.status, 200);

    const body = await customer.json();

    assert.equal(body.addresses.length, 1);
    assert.equal(body.addresses[0].label, 'Home');
    assert.equal(body.addresses[0].city, 'Gaza');

    // Database query must use the authenticated user's ID.
    const addressQuery = queries.find(q =>
      q.sql.includes('FROM customer_addresses a')
    );

    assert.ok(addressQuery);
    assert.match(addressQuery.sql, /WHERE c\.user_id = \?/);
    assert.deepEqual(addressQuery.params, ['1']);

  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('customer can create a non-default address securely', async () => {
  const queries = [];

  const db = {
    execute: async (sql, params) => {
      queries.push({ sql, params });

      if (sql.includes('FROM users WHERE id = ?')) {
        const userId = String(params[0]);

        return [[{
          id: userId,
          fullName: 'Test User',
          email: 'test@example.com',
          platformRole: userId === '2' ? 'platform_admin' : 'customer',
          status: 'active'
        }]];
      }

      if (sql.includes('INSERT INTO customer_addresses')) {
        return [{ affectedRows: 1, insertId: 15 }];
      }

      return [[]];
    }
  };

  const server = createApp({ db, jwtSecret: secret }).listen(0);
  await new Promise(resolve => server.once('listening', resolve));

  try {
    const url =
      `http://127.0.0.1:${server.address().port}/api/customers/me/addresses`;

    const validAddress = {
      label: 'Work',
      recipientName: 'Test User',
      line1: 'Office Street 25',
      city: 'Gaza',
      country: 'Palestine'
    };

    const post = (userId, body) => fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token(userId)}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    const visitor = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(validAddress)
    });
    assert.equal(visitor.status, 401);

    const admin = await post('2', validAddress);
    assert.equal(admin.status, 403);

    const missingCity = await post('1', {
      ...validAddress,
      city: ''
    });
    assert.equal(missingCity.status, 400);

    const tooLong = await post('1', {
      ...validAddress,
      label: 'A'.repeat(61)
    });
    assert.equal(tooLong.status, 400);

    const invalidType = await post('1', {
      ...validAddress,
      recipientName: 123
    });
    assert.equal(invalidType.status, 400);

    const writesBeforeValidRequest = queries.filter(q =>
      q.sql.includes('INSERT INTO customer_addresses')
    );
    assert.equal(writesBeforeValidRequest.length, 0);

    const created = await post('1', validAddress);
    assert.equal(created.status, 201);

    const result = await created.json();
    assert.equal(result.addressId, '15');

    const writes = queries.filter(q =>
      q.sql.includes('INSERT INTO customer_addresses')
    );

    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].params, [
      'Work',
      'Test User',
      'Office Street 25',
      null,
      'Gaza',
      'Palestine',
      null,
      '1'
    ]);

    assert.match(writes[0].sql, /WHERE c\.user_id = \?/);
    assert.match(writes[0].sql, /is_default\)/);

  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
