# P3.6 — Product category testing and evidence

**P3.6 documented. P3.5 partially verified.** The automated deletion-first lock observation remains unresolved and is deferred. The operator’s manual experiment independently observed an InnoDB wait in the deletion-first ordering. That observation does not change the automated scenario’s failed result.

## Automated test results

| Run | Result | Evidence |
|---|---|---|
| P3.4 focused API suite | 50 passed, 0 failed, 0 skipped | [Fake-DB HTTP tests](../../apps/api/tests/product-categories.test.js) |
| P3.4 full backend suite | 71 passed, 0 failed, 0 skipped, including the 50 focused tests | [Backend test entry point](../../apps/api/package.json) |
| P3.5 initial MySQL run | 6 passed, 1 failed, 1 intentionally skipped, 1 unexecuted. The original file omits an explicit record for the unexecuted revocation case. | [Original JSON](evidence/p35-1240ed404f174c81a091f279c1524896.json) |
| P3.5 diagnostic MySQL run | 6 passed, 1 failed, 1 intentionally skipped, 1 unexecuted | [Diagnostic JSON](evidence/p35-f4bd6be5cab04be8859fd13c1300d275.json) |

The mocked suite used real HTTP handlers with an injected fake DB. It covered response contracts, authorization and revocation paths, scope predicates and bound parameters, unsigned BIGINT validation and string preservation, slug behavior, transaction and retry control flow, and audit redaction. The historical commands were `node --test apps/api/tests/product-categories.test.js` and `npm --prefix apps/api test`. This evidence covers application behavior under simulated database responses.

The opt-in integration runner injected a socket-only MySQL pool into `createApp` and listened on an ephemeral loopback port. Both runs used local `matjari_dev`, MySQL 8.0.46, InnoDB, REPEATABLE READ, and enabled FK checks. Both verified zero remaining fixtures across audit logs, products, categories, memberships, stores, tenants, and users. The runner and original evidence are retained for reproduction. [Integration runner](../../database/experiments/review-product-categories.mjs)

| Scenario | Expected | Actual in both MySQL runs |
|---|---|---|
| CRUD, owner/seller, suspended store, and audit | Successful CRUD, audit for committed changes, no extra audit for a no-op | Passed |
| Tenant and store isolation | Reject unauthorized or wrong-scope requests and reject an invalid scoped assignment | Passed. HTTP 403 and 404, and MySQL 1452 for the direct FK check |
| Arabic slug fallback and uniqueness | Generated fallback, same-store collision, duplication allowed across stores, case/accent uniqueness in MySQL | Passed. Duplicate key error 1062 and HTTP 409 where applicable |
| Active and inactive product references | Restrict category deletion and leave references intact | Passed. MySQL 1451 on `fk_products_category` mapped to HTTP 409 |
| Audit failure | Roll back the real category insert if the audit step fails | Passed. The adapter injected the failure before sending the audit SQL. The API returned 500, rollback occurred, and committed category, product, and audit snapshots were unchanged |
| Assignment first | Observe an InnoDB wait, let assignment commit, then reject the delete | Passed. Delete waited on `categories.uq_categories_scope_id`, with `X,REC_NOT_GAP` waiting on `S,REC_NOT_GAP`. MySQL 1451, HTTP 409, and API rollback followed. The category and assignment survived |
| Deletion first | Observe the assignment wait, let deletion commit, then verify the FK rejection and final state | Failed the lock observation in both runs. DELETE committed and returned HTTP 204, while assignment received MySQL 1452. The diagnostic run recorded the category absent, the product unassigned, and one deletion audit before cleanup |
| Explicit large ID | Round-trip an actual ID above JavaScript’s safe integer range | Intentionally skipped to avoid raising the local category ID counter |
| Revoke membership between middleware and mutation | Reject the request after the transactional authorization recheck | Unexecuted. Both runs stopped at the preceding failed race |

For the automated races, the competing SQL was a scoped product assignment (`UPDATE products SET category_id=? WHERE tenant_id=? AND store_id=? AND id=?`). The API locked the scoped category with `SELECT … FOR UPDATE` before `DELETE FROM categories WHERE tenant_id=? AND store_id=? AND id=?`. An adapter gate controlled ordering while independent connections executed real SQL. The diagnostic deletion-first run polled 130 times in approximately 5026.3 ms. The assignment was still pending. The broader joined Performance Schema snapshot returned no rows, with no recorded query error. This does not establish why the observer missed the wait. The required lock observation remains a failed assertion.

## Operator-reported manual DBeaver experiment

**Setup.** Local `matjari_dev`, MySQL 8.0.46, REPEATABLE READ, FK checks enabled. Three independent sessions participated.

| Session | Connection ID | Performance Schema thread ID | Role |
|---|---:|---:|---|
| A | 25 | 76 | Category deletion |
| B | 26 | 77 | Product assignment |
| C | 27 | 78 | Read-only lock observer |

The disposable fixtures were tenant **7**, store **10**, category **29**, and product **17**. The following SQL reconstructs the relevant statements and predicates for the report. It is not an exported DBeaver transcript. IDs describe this historical run. Use fresh, isolated fixtures for any authorized reproduction.

```sql
-- Session A, hold the deletion transaction open.
START TRANSACTION;
SELECT id FROM categories
WHERE tenant_id=7 AND store_id=10 AND id=29 FOR UPDATE;
DELETE FROM categories WHERE tenant_id=7 AND store_id=10 AND id=29;

-- Session B, attempt the assignment while A holds the delete open.
START TRANSACTION;
UPDATE products SET category_id=29
WHERE tenant_id=7 AND store_id=10 AND id=17;

-- Session C, while B is pending, observe raw waits and transaction lock rows.
SELECT ENGINE, REQUESTING_THREAD_ID, BLOCKING_THREAD_ID,
       REQUESTING_ENGINE_LOCK_ID, BLOCKING_ENGINE_LOCK_ID
FROM performance_schema.data_lock_waits
WHERE REQUESTING_THREAD_ID IN (76,77) OR BLOCKING_THREAD_ID IN (76,77);

SELECT THREAD_ID, OBJECT_SCHEMA, OBJECT_NAME, INDEX_NAME,
       LOCK_TYPE, LOCK_MODE, LOCK_STATUS
FROM performance_schema.data_locks
WHERE THREAD_ID IN (76,77);
```

| Attempt | Expected outcome | Operator-reported observation |
|---|---|---|
| 1. Keep deletion open through the assignment lock deadline | The assignment waits and can fail with 1205. Rolling back both transactions restores the category. | A raw InnoDB wait was observed in `data_lock_waits`. Nine lock records were observed across the two transaction threads. B received MySQL 1205 while A remained open. Both sessions rolled back and category 29 was restored. |
| 2. Repeat the race and commit deletion | After A commits, the assignment fails the FK because its target category is gone. | B received MySQL 1452 on `fk_products_category` after A committed, then B executed `ROLLBACK`. |
| Cleanup | Remove only the disposable fixtures and check their IDs | The operator reported zero records for all four fixture IDs after cleanup. |

Manual cleanup verification can be expressed as the scoped counts below. The result is operator-reported. There is no raw manual export attached here.

```sql
SELECT
  (SELECT COUNT(*) FROM tenants WHERE id=7) AS tenant_rows,
  (SELECT COUNT(*) FROM stores WHERE tenant_id=7 AND id=10) AS store_rows,
  (SELECT COUNT(*) FROM categories WHERE tenant_id=7 AND store_id=10 AND id=29) AS category_rows,
  (SELECT COUNT(*) FROM products WHERE tenant_id=7 AND store_id=10 AND id=17) AS product_rows;
```

The nine records are lock rows, not nine waits. Exact manual lock modes, joined-query output, wait duration, and a manual pre-cleanup state snapshot were not supplied. The raw wait confirms that blocking occurred in the manual deletion-first experiment. It does not identify the cause of the automated observer’s timeout.

## DB102 mapping and deferred work

| Topic | Supported conclusion |
|---|---|
| T03 — Multi-tenancy, scoped keys, referential integrity | Real API scope checks, real scoped FK rejection, per-store uniqueness and collation, and restrictive category deletion for both active and inactive references |
| T04 — Atomicity, rollback, isolation, transaction invariants | Real category and audit outcomes, unchanged committed state after injected audit failure, manual restoration after rollback, and automated pre-cleanup state after deletion-first settlement |
| T05 — Locking and concurrent transactions | Automated assignment-first lock modes and index, manual deletion-first raw wait and 1205, and FK outcomes in both orderings. Automated deletion-first lock observation remains incomplete. |

Real mid-request membership revocation, explicit large BIGINT fixtures, and MySQL 8.4 compatibility remain unverified. Shared deployment remains deferred. These experiments do not replace dedicated performance, isolation-anomaly, deadlock/retry, durability, or overselling experiments. See the [products and inventory checklist](products-inventory-checklist.md).
