# Matjari — Orders and Transactions

## 1. Scope

This feature implements the customer shopping lifecycle and merchant order management for Matjari's multi-tenant e-commerce platform.

The implementation includes:

- Customer profiles and shipping addresses.
- Persistent shopping carts.
- Redis-backed cart caching and session management.
- Atomic multi-store checkout.
- Checkout idempotency.
- Customer order history and order details.
- Tenant-scoped merchant order management.
- Cash-on-delivery payment lifecycle.
- Transactional cancellation and inventory restoration.
- Transaction isolation, concurrency and crash recovery experiments.

## 2. Transaction Inventory

| Transaction | Required invariant | Correctness mechanism |
|---|---|---|
| Customer profile update | Customers can modify only their own profiles | Ownership validation and row locking |
| Address creation and update | Addresses belong to the authenticated customer | Foreign keys and customer-scoped transactions |
| Default address selection | Only one default address per customer | Serialized address modifications |
| Cart modification | Quantities must be positive and available | Validation, row locking and transactions |
| Checkout | No partial orders or overselling | Atomic transaction, ordered locks and guarded inventory updates |
| Payment creation | Payment records must match their orders | Created within the checkout transaction |
| Order status update | Invalid lifecycle transitions are prohibited | State validation and order row locking |
| Order cancellation | Inventory must be restored exactly once | Locked order state and atomic stock restoration |
| Delivery confirmation | Order and payment states remain consistent | Atomic order and payment updates |

## 3. Isolation Strategy

The observed MySQL 8.4.11 server default is REPEATABLE READ.

Application transactions inherit the database connection's configured isolation level. Correctness does not depend exclusively on snapshot isolation.

The implementation uses:

- SELECT FOR UPDATE for records that require exclusive modification.
- SELECT FOR SHARE for relevant catalogue and ownership validation.
- Deterministic inventory lock ordering.
- Guarded atomic inventory updates.
- Database constraints and foreign keys.
- Rollback on transactional failure.
- Bounded retry of transactions encountering MySQL error 1213.

The inventory invariant is:

`quantity_on_hand >= reserved_quantity >= 0`

The available stock is:

`available_quantity = quantity_on_hand - reserved_quantity`

Shopping carts do not reserve inventory. Stock availability is checked again during checkout.

## 4. Atomic Checkout

Checkout executes its database operations within one transaction:

1. Validate the authenticated customer and lock the cart.
2. Check the existing idempotency receipt.
3. Validate shipping address ownership.
4. Lock and validate the relevant tenants, stores, products and inventory.
5. Verify available quantities and calculate current prices.
6. Group purchases by tenant, store and currency.
7. Create orders and immutable order-item snapshots.
8. Deduct inventory using guarded atomic updates.
9. Record inventory movements.
10. Create pending cash-on-delivery payments.
11. Clear the shopping cart.
12. Save the idempotency receipt.
13. Commit the transaction.

A failed checkout rolls back the complete operation.

Redis cart invalidation occurs after a successful database transaction. MySQL remains the authoritative source of inventory, orders and payments.

### Idempotency

Checkout requests require an Idempotency-Key header.

The checkout_requests table uses a customer-scoped primary key consisting of customer_id and idempotency_key.

Repeated requests with the same key and normalized request parameters return the stored checkout result instead of creating duplicate orders.

Reusing the same key with different request parameters is rejected.

## 5. Order and Payment Lifecycle

The supported order lifecycle is:

`pending → confirmed → processing → shipped → delivered`

Cancellation is permitted from pending and confirmed states.

| Order operation | Order status | Payment status |
|---|---|---|
| Checkout | pending | unpaid |
| Merchant confirmation | confirmed | unpaid |
| Processing | processing | unpaid |
| Shipping | shipped | unpaid |
| Delivery | delivered | paid |
| Cancellation | cancelled | failed |

Cancellation restores inventory and records return movements within the same transaction.

Delivery confirmation marks the pending cash-on-delivery payment as succeeded and updates the order payment status to paid.

This implementation does not integrate an external payment gateway or execute real financial refunds.

## 6. T04 — Isolation Anomalies

The experiments were executed using two independent database sessions against Matjari's inventory table on an isolated local MySQL 8.4.11 database.

### 6.1 Lost Update

Initial stock: 100 units.

Transaction A deducts three units, while Transaction B deducts two units.

Both transactions initially read 100 units and subsequently write their independently calculated values.

| Metric | Observed result |
|---|---:|
| Initial stock | 100 |
| Correct final stock | 95 |
| Unsafe final stock | 98 |
| Lost quantity | 3 |
| Final stock after guarded atomic updates | 95 |

REPEATABLE READ alone did not prevent the lost update.

The fix performs the arithmetic inside the SQL UPDATE statement and checks the available inventory before applying the deduction.

### 6.2 Non-repeatable Read

Transaction A reads the same inventory record twice. Transaction B changes the stock from 100 to 90 and commits between the two reads.

| Isolation level | First read | Second read |
|---|---:|---:|
| READ COMMITTED | 100 | 90 |
| REPEATABLE READ | 100 | 100 |

Under REPEATABLE READ, a new transaction after the original transaction committed observed the updated value of 90.

The experiment demonstrates the difference between statement-level and transaction-level consistent snapshots.

Evidence:

- evidence/t04-session-a.txt
- evidence/t04-session-b.txt

## 7. T04 — Last 100 Units

The actual checkout API was tested with concurrent customers competing for limited inventory.

| Metric | Observed result |
|---|---:|
| Initial available stock | 100 |
| Concurrent customers | 12 |
| Quantity requested per customer | 10 |
| Total requested quantity | 120 |
| Successful checkouts | 10 |
| Rejected checkouts | 2 |
| Units sold | 100 |
| Final stock | 0 |
| Oversold units | 0 |

The successful transactions deducted exactly 100 units. Unsuccessful checkouts did not produce partial orders or inventory deductions.

Evidence:

- evidence/checkout-integration.txt
- scripts: apps/api/scripts/verify-checkout.mjs

## 8. T05 — Deadlock Prevention

Two transactions reproduced a circular inventory lock dependency by attempting to acquire the same two product locks in opposite orders.

The solution acquires product locks in ascending product-ID order and implements bounded transaction retry for deadlock error 1213.

### Concurrent benchmark

Eight workers executed ten transactions each using two dedicated inventory records.

| Metric | Before fix | After fix |
|---|---:|---:|
| Workers | 8 | 8 |
| Requested transactions | 80 | 80 |
| Successful commits | 40 | 80 |
| Deadlocks (1213) | 40 | 0 |
| Timeouts (1205) | 0 | 0 |
| Failed transactions | 40 | 0 |
| Success rate | 50% | 100% |
| Duration (ms) | 1005.97 | 2114.24 |
| Commits per second | 39.76 | 37.84 |
| Stock consistency | Passed | Passed |

Fixed lock ordering eliminated deadlocks in the measured workload and increased transaction completion from 50% to 100%.

The corrected workload did not increase throughput in this experiment. Conflicting transactions were serialized, and an artificial delay was introduced to demonstrate lock contention.

The retry mechanism was available in the corrected implementation, but no retries were required during the measured corrected run.

This benchmark uses simplified inventory transactions rather than complete checkout API requests.

Evidence:

- evidence/t05-session-a.txt
- evidence/t05-session-b.txt
- evidence/t05-deadlock-status.txt
- evidence/t05-benchmark.txt
- scripts: apps/api/scripts/verify-deadlocks.mjs

## 9. T04 — Durability and Crash Recovery

### Observed local server configuration

| Setting | Value |
|---|---|
| MySQL version | 8.4.11 |
| Default transaction isolation | REPEATABLE READ |
| innodb_flush_log_at_trx_commit | 2 |
| sync_binlog | 1 |
| Binary logging | Enabled |
| innodb_deadlock_detect | Enabled |
| innodb_lock_wait_timeout | 50 seconds |

For production order and payment workloads, innodb_flush_log_at_trx_commit = 1 and sync_binlog = 1 are recommended.

The existing local server configuration was not modified.

### Crash recovery experiment

A separate disposable MySQL instance was initialized with the actual Matjari schema and independent data files.

The isolated instance used innodb_flush_log_at_trx_commit = 1 and sync_binlog = 1.

The experiment committed a three-unit stock deduction and held a separate two-unit deduction uncommitted before terminating the isolated MySQL process.

| Verification | Result |
|---|---:|
| Initial stock | 100 |
| Recovered stock | 97 |
| Committed movement records | 1 |
| Uncommitted movement records | 0 |
| Sum of committed movements | -3 |
| Recovery assertions | Passed |

The committed transaction survived the restart, and the uncommitted transaction was rolled back.

The experiment validates MySQL process-crash recovery under the tested configuration. It does not simulate operating-system failure, physical disk failure or power loss.

Evidence:

- evidence/t04-crash-recovery.txt
- evidence/t04-crash-mysql.log
- scripts: database/experiments/verify-orders-crash.sh

## 10. Redis Strategy

MySQL is the source of truth for persistent business data.

Redis provides:

- Short-lived customer cart caching.
- Cache invalidation after successful cart modifications.
- Session registration and validation.
- Session revocation on logout.

Cart caching uses a ten-second TTL. Checkout validates inventory directly against MySQL, regardless of cached cart information.

Redis failures allow cart reads to fall back to MySQL. Session validation fails closed when the configured session service is unavailable.

## 11. Integration and Verification

| Verification | Result |
|---|---:|
| Backend regression tests | 302 passed |
| Frontend regression tests | 60 passed |
| Redis integration checks | 10 passed |
| Redis-enabled cart checks | 13 passed |
| Checkout and order integration checks | 24 passed |
| Frontend production build | Passed |
| Browser order lifecycle | Passed |
| Isolation experiments | Passed |
| Deadlock benchmark | Passed |
| Crash recovery experiment | Passed |

The browser test created two orders of two units each.

Order 33 was cancelled, and Order 34 was delivered and marked paid.

The final inventory was 98 units from an initial stock of 100 units, confirming that cancellation restored the stock correctly.

## 12. Limitations and Deployment Notes

- Migration 011 must be applied to the shared database before enabling live checkout.
- Local verification used MySQL 8.4.11; the shared development server was previously observed running MySQL 8.0.46.
- Full-scale performance against the course dataset remains to be verified.
- Checkout recovery in the browser retains unresolved request information within the current browser session.
- Real online payments and financial refunds are outside the implemented scope.
- Dependency security audit findings require review before final deployment.
- The measured concurrency and recovery results apply to the specific experimental workloads and configurations described above.