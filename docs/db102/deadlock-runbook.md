# Matjari — Deadlock Diagnostics Runbook

## Objective

Identify transaction contention, diagnose deadlocks and preserve order and inventory consistency during concurrent marketplace operations.

## 1. Identify symptoms

Monitor:

- MySQL error 1213: deadlock detected.
- MySQL error 1205: lock wait timeout.
- Increasing checkout response times.
- Long-running transactions.
- Frequent contention on popular products.

## 2. Inspect current lock waits

```sql
SELECT *
FROM sys.innodb_lock_waits;
```

Identify waiting transactions, blocking transactions, affected tables and waiting duration.

## 3. Inspect active transactions

```sql
SELECT
    trx_id,
    trx_state,
    trx_started,
    trx_wait_started,
    trx_mysql_thread_id,
    trx_rows_locked,
    trx_query
FROM information_schema.innodb_trx
ORDER BY trx_started;
```

Look for long-running transactions, transactions waiting for locks and sessions holding excessive numbers of locks.

## 4. Inspect data locks

```sql
SELECT
    ENGINE_TRANSACTION_ID,
    OBJECT_SCHEMA,
    OBJECT_NAME,
    INDEX_NAME,
    LOCK_TYPE,
    LOCK_MODE,
    LOCK_STATUS,
    LOCK_DATA
FROM performance_schema.data_locks
WHERE OBJECT_SCHEMA = 'matjari_orders_test';
```

```sql
SELECT *
FROM performance_schema.data_lock_waits;
```

Use these queries to identify locked inventory records and their requesting and blocking transactions.

For other deployments, replace the database name with the authorized target database.

## 5. Inspect the latest deadlock

```sql
SHOW ENGINE INNODB STATUS\G
```

Examine the LATEST DETECTED DEADLOCK section, including:

- Participating transactions.
- Executed SQL statements.
- Held and requested locks.
- Conflicting records.
- The selected deadlock victim.

Preserve the output as diagnostic evidence.

## 6. Deadlock logging

Check the current configuration:

```sql
SHOW VARIABLES LIKE 'innodb_print_all_deadlocks';
SHOW VARIABLES LIKE 'innodb_deadlock_detect';
SHOW VARIABLES LIKE 'innodb_lock_wait_timeout';
```

On an authorized diagnostic instance, an administrator may temporarily enable logging:

```sql
SET GLOBAL innodb_print_all_deadlocks = ON;
```

After investigation, restore the original configuration.

Do not change shared or production server settings without authorization.

## 7. Application recovery

For deadlock error 1213:

1. Roll back the failed transaction.
2. Release acquired database resources.
3. Retry the entire transaction with bounded backoff.
4. Limit retries to three attempts.
5. Preserve checkout idempotency.
6. Return a controlled failure when retries are exhausted.

For lock wait timeout error 1205, explicitly roll back the transaction and investigate the blocking transaction.

Do not retry individual statements inside a failed checkout transaction.

## 8. Prevention strategy

- Acquire inventory locks in deterministic product-ID order.
- Keep transactions short.
- Use indexed primary and foreign key lookups.
- Avoid network calls inside database transactions.
- Use guarded atomic stock updates.
- Commit inventory movements, orders and payments together.
- Invalidate Redis caches after database commit.

## 9. Hot rows

| Resource | Contention source | Mitigation |
|---|---|---|
| Popular product inventory | Concurrent purchases of the same product | Short transactions and atomic updates |
| Customer cart | Multiple requests from the same customer | Customer-scoped serialization |
| Order record | Concurrent cancellation and status updates | Exclusive order locking |
| Checkout receipt | Duplicate checkout requests | Customer-scoped unique key |
| Tenant and store records | Shared validation and administrative updates | Appropriate shared locks and short write transactions |

Popular product inventory remains an inherently contended resource because the remaining stock must be authoritative.

Future scaling may evaluate inventory allocation across independent stock pools, but this is not part of the current implementation.

## 10. Experimental evidence

The eight-worker benchmark produced:

| Metric | Before | After |
|---|---:|---:|
| Commits | 40 | 80 |
| Deadlocks | 40 | 0 |
| Timeouts | 0 | 0 |
| Success rate | 50% | 100% |

Stock reconciliation passed in both benchmark configurations.

The corrected lock ordering eliminated deadlocks in the tested workload without claiming that every possible application deadlock has been eliminated.

## 11. Evidence locations

- evidence/t05-session-a.txt
- evidence/t05-session-b.txt
- evidence/t05-deadlock-status.txt
- evidence/t05-benchmark.txt
- apps/api/scripts/verify-deadlocks.mjs

Diagnostic queries require appropriate database privileges. Sensitive SQL statements and customer information must be removed from logs before sharing them outside the development team.