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
