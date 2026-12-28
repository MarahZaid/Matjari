import mysql from 'mysql2/promise';
import { assertDisposableDb } from './disposable-db.mjs';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

const WORKERS = 8;
const ITERATIONS = 10;
const INITIAL_STOCK = 1000;

const sleep = ms =>
    new Promise(resolve => setTimeout(resolve, ms));

const db = mysql.createPool({
    host: '127.0.0.1',
    port: 3308,
    user: 'matjari_orders_test_app',
    password: process.env.DB_PASSWORD,
    database: 'matjari_orders_test',
    connectionLimit: WORKERS,
    supportBigNumbers: true,
    bigNumberStrings: true
});

let ids;
let originalStock;

async function readStock() {
    const [rows] = await db.execute(`
    SELECT product_id, quantity_on_hand
    FROM inventory
    WHERE product_id IN (?, ?)
    ORDER BY product_id
  `, ids);

    return rows.map(row =>
        Number(row.quantity_on_hand)
    );
}

async function resetStock(value) {
    await db.execute(`
    UPDATE inventory
    SET quantity_on_hand = ?
    WHERE product_id IN (?, ?)
  `, [value, ...ids]);
}

async function runBenchmark(fixed) {
    await resetStock(INITIAL_STOCK);

    const metrics = {
        mode: fixed ? 'AFTER_FIX' : 'BEFORE_FIX',
        workers: WORKERS,
        requestedTransactions: WORKERS * ITERATIONS,
        attempts: 0,
        commits: 0,
        deadlocks1213: 0,
        timeouts1205: 0,
        retries: 0,
        failedTransactions: 0,
        unexpectedErrors: 0
    };

    const started = performance.now();

    async function worker(workerId) {
        const conn = await db.getConnection();

        try {
            await conn.query(`
        SET SESSION innodb_lock_wait_timeout = 5
      `);

            await conn.query(`
        SET SESSION TRANSACTION
        ISOLATION LEVEL REPEATABLE READ
      `);

            const order = fixed || workerId % 2 === 0
                ? [...ids]
                : [...ids].reverse();

            for (let i = 0; i < ITERATIONS; i++) {
                const maxAttempts = fixed ? 3 : 1;

                for (
                    let attempt = 1;
                    attempt <= maxAttempts;
                    attempt++
                ) {
                    metrics.attempts++;

                    try {
                        await conn.beginTransaction();

                        await conn.execute(`
              SELECT product_id
              FROM inventory
              WHERE product_id = ?
              FOR UPDATE
            `, [order[0]]);

                        // Artificial overlap for the experiment.
                        await sleep(15);

                        await conn.execute(`
              SELECT product_id
              FROM inventory
              WHERE product_id = ?
              FOR UPDATE
            `, [order[1]]);

                        for (const id of order) {
                            const [result] = await conn.execute(`
                UPDATE inventory
                SET quantity_on_hand =
                    quantity_on_hand - 1
                WHERE product_id = ?
                AND quantity_on_hand >
                    reserved_quantity
              `, [id]);

                            assert.equal(result.affectedRows, 1);
                        }

                        await conn.commit();

                        metrics.commits++;
                        break;

                    } catch (error) {
                        await conn.rollback();

                        if (error.errno === 1213) {
                            metrics.deadlocks1213++;

                            if (attempt < maxAttempts) {
                                metrics.retries++;
                                await sleep(10 * attempt);
                                continue;
                            }

                        } else if (error.errno === 1205) {
                            metrics.timeouts1205++;

                        } else {
                            metrics.unexpectedErrors++;

                            console.error(
                                'Unexpected error:',
                                error.message
                            );
                        }

                        metrics.failedTransactions++;
                        break;
                    }
                }
            }

        } finally {
            conn.release();
        }
    }

    const workers = await Promise.allSettled(
        Array.from(
            { length: WORKERS },
            (_, index) => worker(index)
        )
    );

    for (const result of workers) {
        if (result.status === 'rejected') {
            throw result.reason;
        }
    }

    metrics.durationMs = Number(
        (performance.now() - started).toFixed(2)
    );

    metrics.commitsPerSecond = Number(
        (
            metrics.commits /
            (metrics.durationMs / 1000)
        ).toFixed(2)
    );

    metrics.finalStock = await readStock();

    metrics.expectedStock =
        INITIAL_STOCK - metrics.commits;

    metrics.stockConsistent =
        metrics.finalStock.every(
            stock => stock === metrics.expectedStock
        );

    console.log(JSON.stringify(metrics, null, 2));

    assert.equal(metrics.stockConsistent, true);

    assert.equal(metrics.unexpectedErrors, 0);

    assert.equal(
        metrics.commits + metrics.failedTransactions,
        WORKERS * ITERATIONS
    );

    return metrics;
}

try {
    const [[server]] = await db.query(`
    SELECT
      DATABASE() AS databaseName,
      @@port AS port,
      VERSION() AS version
  `);

    await assertDisposableDb(db);
    assert.equal(
        server.databaseName,
        'matjari_orders_test'
    );

    assert.equal(Number(server.port), 3308);
    assert.match(server.version, /^8\.4\./);

    console.log('Local database verified:', server);

    const [products] = await db.execute(`
    SELECT id
    FROM products
    WHERE (
      id = 18
      AND name = 'T04 Isolation Test Product'
    )
    OR (
      sku = 'T05-LOCK-PAIR'
      AND name = 'T05 Deadlock Test Product'
    )
    ORDER BY id
  `);

    assert.equal(products.length, 2);

    ids = products.map(product =>
        String(product.id)
    );

    originalStock = await readStock();

    assert.equal(originalStock.length, 2);

    console.log('Experiment products:', ids);

    const before = await runBenchmark(false);
    const after = await runBenchmark(true);

    console.table([
        before,
        after
    ]);

    assert.ok(
        before.deadlocks1213 > 0,
        'No deadlock reproduced in baseline'
    );

    assert.equal(after.deadlocks1213, 0);
    assert.equal(after.timeouts1205, 0);

    assert.equal(
        after.commits,
        WORKERS * ITERATIONS
    );

    console.log(
        'ALL DEADLOCK BENCHMARK CHECKS PASSED'
    );

} finally {
    try {
        if (ids && originalStock?.length === 2) {
            for (let i = 0; i < ids.length; i++) {
                await db.execute(`
          UPDATE inventory
          SET quantity_on_hand = ?
          WHERE product_id = ?
        `, [originalStock[i], ids[i]]);
            }

            console.log('Original stock restored');
        }
    } finally {
        await db.end();
    }
}