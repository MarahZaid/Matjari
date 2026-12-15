import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRedisServices } from '../src/redis.js';

const redis = await createRedisServices(
    'redis://127.0.0.1:6379',
    `matjari:test:${randomUUID()}`
);

const userId = '101';
const sessionId = randomUUID();

let passed = 0;
let databaseReads = 0;

function pass(message) {
    console.log(`PASS ${++passed}: ${message}`);
}

async function loadCart() {
    databaseReads++;

    return {
        items: [{ productId: '15', quantity: 2 }]
    };
}

try {
    // 1. Cache miss

    const first = await redis.getCart(userId, loadCart);

    assert.equal(first.items[0].quantity, 2);
    assert.equal(databaseReads, 1);

    pass('Cache miss loads cart from database');

    // 2. Cache hit

    await redis.getCart(userId, loadCart);

    assert.equal(databaseReads, 1);

    pass('Cache hit avoids additional database read');

    // 3. Cache invalidation

    await redis.invalidateCart(userId);
    await redis.getCart(userId, loadCart);

    assert.equal(databaseReads, 2);

    pass('Cache invalidation forces fresh database read');

    // 4. Customer isolation

    const otherCart = await redis.getCart('102', async () => ({
        items: []
    }));

    assert.deepEqual(otherCart.items, []);

    pass('Separate cache keys for different customers');

    // 5. Prevent stale cache refill

    await redis.invalidateCart(userId);

    let releaseOldRead;
    let signalStarted;

    const started = new Promise(resolve => {
        signalStarted = resolve;
    });

    const oldRead = redis.getCart(userId, async () => {
        signalStarted();

        return new Promise(resolve => {
            releaseOldRead = resolve;
        });
    });

    await started;

    await redis.invalidateCart(userId);

    const newCart = {
        items: [{ productId: '15', quantity: 5 }]
    };

    await redis.getCart(userId, async () => newCart);

    releaseOldRead({
        items: [{ productId: '15', quantity: 2 }]
    });

    await oldRead;

    const current = await redis.getCart(userId, async () => {
        throw new Error('Expected cache hit');
    });

    assert.equal(current.items[0].quantity, 5);

    pass('Old database read cannot overwrite fresh cache');

    // 6. Session creation

    await redis.createSession(sessionId, userId);

    assert.equal(
        await redis.validateSession(sessionId, userId),
        true
    );

    pass('Redis session created and validated');

    // 7. Session ownership

    assert.equal(
        await redis.validateSession(sessionId, '102'),
        false
    );

    pass('Session cannot be used by another user');

    // 8. Session revocation

    await redis.destroySession(sessionId);

    assert.equal(
        await redis.validateSession(sessionId, userId),
        false
    );

    pass('Revoked session is rejected');

    // Clean up temporary cache keys.

    await redis.invalidateCart(userId);
    await redis.invalidateCart('102');

    // 9. Redis connection failure

    redis.close();

    const fallback = await redis.getCart(userId, async () => ({
        items: [{ productId: '15', quantity: 7 }]
    }));

    assert.equal(fallback.items[0].quantity, 7);

    pass('Cart falls back to database when Redis is unavailable');

    // 10. Session service fails closed

    await assert.rejects(
        redis.validateSession(sessionId, userId)
    );

    pass('Unavailable session service does not authorize users');

    console.log(`\nALL ${passed} REDIS CHECKS PASSED`);

} finally {
    redis.close();
}