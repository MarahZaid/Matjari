import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';

const CART_TTL = 10;
const SESSION_TTL = 8 * 60 * 60;

export async function createRedisServices(url, namespace) {
    const client = new Redis(url, {
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        autoResendUnfulfilledCommands: false,
        connectTimeout: 1000,
        commandTimeout: 1000,
        retryStrategy: times => Math.min(times * 200, 2000)
    });

    client.on('error', () => { });

    try {
        await client.connect();
        console.log('Redis connected');
    } catch {
        console.warn('Redis temporarily unavailable');
    }

    const cartKey = userId =>
        `${namespace}:cart:v2:${userId}`;

    const sessionKey = sessionId =>
        `${namespace}:session:${sessionId}`;

    return {
        async ping() { return await client.ping() === 'PONG'; },

        // Cart cache-aside

        async getCart(userId, loadFromDatabase) {
            const key = cartKey(userId);
            const marker = `pending:${randomUUID()}`;

            let cached;

            try {
                cached = await client.eval(`
          local current = redis.call('GET', KEYS[1])

          if current then
            return current
          end

          redis.call(
            'SET', KEYS[1], ARGV[1], 'EX', ARGV[2]
          )

          return ARGV[1]
        `, 1, key, marker, CART_TTL);

                if (cached.startsWith('data:')) {
                    return JSON.parse(cached.slice(5));
                }
            } catch {
                return loadFromDatabase();
            }

            const cart = await loadFromDatabase();

            if (cart !== null && cached === marker) {
                try {
                    await client.eval(`
            if redis.call('GET', KEYS[1]) == ARGV[1] then
              return redis.call(
                'SET', KEYS[1], ARGV[2], 'EX', ARGV[3]
              )
            end

            return 0
          `,
                        1,
                        key,
                        marker,
                        `data:${JSON.stringify(cart)}`,
                        CART_TTL);
                } catch {
                    // MySQL remains the source of truth.
                }
            }

            return cart;
        },

        async invalidateCart(userId) {
            try {
                await client.del(cartKey(userId));
            } catch {
                console.warn('Cart cache invalidation unavailable');
            }
        },

        // JWT session management

        async createSession(sessionId, userId) {
            await client.set(
                sessionKey(sessionId),
                String(userId),
                'EX',
                SESSION_TTL
            );
        },

        async validateSession(sessionId, userId) {
            const storedUserId = await client.get(
                sessionKey(sessionId)
            );

            return storedUserId === String(userId);
        },

        async destroySession(sessionId) {
            await client.del(sessionKey(sessionId));
        },

        close() {
            client.disconnect();
        }
    };
}