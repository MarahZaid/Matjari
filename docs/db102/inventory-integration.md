# P5.2 — Local migration 008 and inventory verification

**P5 complete for local implementation and verification.** The operator completed preflight, reported a local backup, applied and verified 008, and passed all nine integration scenarios. The runbook below is retained for reproduction. Use the [inventory runner](../../database/experiments/review-inventory.mjs) on the approved local instance only. P5.1 recorded 53 focused and 231 full backend mocked test passes.

## Local setup and permissions

Prerequisites are the existing repository API dependencies, the local MySQL **8.0.46** server on `DESKTOP-FEQILQQ`, the Unix socket at `/run/mysqld/mysqld.sock`, and `matjari_dev` with baseline tables and migrations 005–007 already available. The runner accepts only `matjari_dev_user@localhost`. It checks database, hostname, version, server-reported socket, authenticated account, strict SQL mode, and session FK enforcement. It records isolation level, verifies InnoDB definitions, checks stock and product constraints, and requires migration 006's signed BIGINT delta and enforced nonzero check. It does not read application environment files.

- Preflight needs `SELECT` on the local prerequisite tables and metadata visibility for `SHOW CREATE TABLE` and `information_schema`.
- Application of 008 also needs `CREATE` in `matjari_dev` and `REFERENCES` on `products` and `users`. If the approved local account lacks these, stop and report the permission error to the database owner. This procedure makes no grant or credential changes.
- The exercise mode needs fixture DML and read permissions on local tenants, users, memberships, stores, products, inventory, movements, audit logs, and inventory adjustment requests. Product creation uses existing API DML. Read access to `performance_schema.threads`, `data_lock_waits`, and `data_locks` is needed to capture lock evidence for the runner sessions. Missing visibility is recorded separately from business outcomes.

### Operator commands, in order

Run from the repository root in WSL **after approval**. Each invocation prompts for a password without echo. The password is sent through stdin and is not placed in a command argument, environment variable, or evidence file.

1. **Read-only preflight.** Review the verified hash, current table state, and schema in the emitted evidence. If target checks fail or a table/view of the same name is incompatible, stop. A compatible existing table is reported and does not need another CREATE.

   ```bash
   (
     set +x
     IFS= read -rsp 'Password for local matjari_dev_user: ' p52_password || exit 1
     printf '\n' >&2
     printf '%s' "$p52_password" | node database/experiments/review-inventory.mjs --check-008
   )
   ```

2. **Apply 008 locally only after reviewing preflight and obtaining execution approval.** Record a restorable local backup or restore point and coordinate a window without other schema changes. The apply command repeats the target and dependency checks in the same session used for the DDL. It verifies the SHA-256 of the exact reviewed migration file, `ac61c0685fdfaa4c48466693f4d8c380f745d5d9c6495b08d205fbc63c5e0adb`, then runs its one CREATE statement only if the table is absent. It never uses `IF NOT EXISTS`, replaces an object, or reruns migrations 001–007.

   ```bash
   (
     set +x
     IFS= read -rsp 'Password for local matjari_dev_user: ' p52_password || exit 1
     printf '\n' >&2
     printf '%s' "$p52_password" | node database/experiments/review-inventory.mjs --apply-008
   )
   ```

   The same invocation verifies the resulting InnoDB table, exact column types/nullability/defaults, composite primary key, both visible full-column secondary indexes, scoped product and actor FKs, restrictive delete actions, and both enforced CHECKs with their expressions. It records the results in the evidence. The CREATE does not change existing rows. DDL may implicitly commit, so a client error or failed post-check does not imply rollback. Stop on error, inspect the actual definition using `--check-008`, and review recovery before continuing. Never drop an existing table with committed receipts as a retry strategy.

3. **Exercise the HTTP API after successful schema verification.** This mode requires an already compatible 008 table and performs no DDL. Run against the approved local target only.

   ```bash
   (
     set +x
     IFS= read -rsp 'Password for local matjari_dev_user: ' p52_password || exit 1
     printf '\n' >&2
     printf '%s' "$p52_password" | node database/experiments/review-inventory.mjs --exercise
   )
   ```

## Prepared scenario coverage

| Area | Independent assertions | DB102 |
|---|---|---|
| Reads and scope | Owner and seller access, all four available-stock bands, missing legacy inventory, cursor lookahead and exclusivity for listings and descending movement history, visible notes, numeric quantities, and exact ID strings | T03 |
| Adjustments and bounds | Restock and reduction classification, preserved reservations, rejection below the reserved floor, signed extreme deltas, unsigned balance ceiling, and persisted audit details | T03, T04 |
| Persisted idempotency | Same-key replay, normalized notes, changed delta and product conflicts, independent actor and store/tenant namespaces, original balance replay after a later write, revoked actor rejection, and suspended-store management | T03, T04 |
| Lost response | Destroy the request's HTTP response after a real commit using a test-only adapter hook. Verify no success could be read by the client, retry the same key, and compare the original receipt and committed state | T04 |
| Atomicity | Independently inject a failure at inventory update, movement insert, audit insert, and replay-record insert. Verify transaction rollback and unchanged balances, movements, audit, and receipts. Reuse the key after rollback | T04 |
| Concurrent operations | Two competing reductions, two restocks, matching duplicate submissions, and same-key conflicting submissions. Compare final persisted rows and returned outcomes | T04, T05 |

The HTTP runner imports `createApp` directly and injects a socket-only pool. It binds a temporary loopback server and uses a test-only JWT secret. The P4.3-style adapter stops the first transaction at a pre-commit gate and signals when an independent competing connection dispatches its first lock query. An independent read connection checks pre-commit visibility. All operations are released and settled before final assertions and cleanup. The raw Performance Schema wait lookup and subsequent lock lookup record waiter/blocker IDs, table, index, and modes when available. No diagnostic record is treated as an observed wait. Tenant or user row waits are identified as such, and business invariants are checked separately. An observed wait or a committed balance does not prove checkout overselling prevention.

## Evidence and cleanup

Each command creates a new owner-readable `docs/db102/evidence/p52-<run-id>.json` without overwriting prior runs. Preflight/apply evidence includes migration hash and table state. Exercise evidence adds scenario status counts, monotonic events, expected and actual HTTP responses, committed snapshots, transaction outcomes, lock telemetry, sanitized errors, and fixture cleanup. Explicit metadata aliases and numeric conversions for stock, movement delta, counters, and index metadata avoid prior casing and string-comparison failures. BIGINT identifiers stay exact strings.

Fixtures have UUID-derived names and SKUs. The runner only removes rows linked to those scoped fixture IDs and actors. It deletes replay records before referenced products and users, verifies all frozen keys after commit, and verifies the root markers. Independent scenarios continue after ordinary assertion failures once requests and leases settle. If safe settlement is unavailable, the runner stops and reports cleanup failure rather than deleting under active work. A forced shutdown can leave fixtures; use the run marker for a reviewed cleanup. No truncation, FK disabling, counter resets, or artificial large IDs are used.

P5.2 does not measure query performance or index cost. Keep T01/T02 experiments separate. Checkout reservation lifecycle, overselling tests, shared deployment, MySQL 8.4 verification, and earlier P3.5 deferrals remain outside this run.

## P5.2-C final evidence review

| Operator step | Recorded result |
|---|---|
| Read-only preflight | Connected to local `matjari_dev` on `DESKTOP-FEQILQQ` through the Unix socket reported as `/var/run/mysqld/mysqld.sock`. MySQL reported `8.0.46-0ubuntu0.24.04.6`, REPEATABLE READ, STRICT_TRANS_TABLES and FK checks enabled. Baseline InnoDB tables, signed BIGINT delta, and enforced 006 check were verified. 008 was absent and its reviewed hash matched. [Preflight JSON](evidence/p52-8b9e8d7f7e32406d9ea92db6264fad4b.json) |
| Migration 008 | The operator reported taking a backup before DDL. The migration JSON records 008 applied and post-verified on the same local target. The eight expected columns, three visible full-column BTREE indexes, scoped primary key, both restrictive FKs, and both enforced checks match the proposal. The runner enforces the local account during preflight and omits it from emitted environment metadata. The JSON does not contain a backup or restore-test record. [Deployment JSON](evidence/p52-161651822bfc4350bc64cda22cc2f588.json) |
| Real HTTP integration | **9 passed, 0 failed, 0 skipped, 0 unexecuted, 0 runner errors.** All 69 recorded HTTP responses matched their expected status and all 140 expected/actual assertions reconciled. The deliberate transport loss is a separate event rather than an HTTP response. [Integration JSON](evidence/p52-717040641cbf4cee973697cf841d588f.json) |
| Prior API verification | **53 focused inventory mocks and 231 full backend mocks passed.** The full suite includes the focused suite. Neither suite was rerun for this review. [P5.1 results](inventory-plan.md#p51-verification-and-p52-gate) |

| Scenario | Verified committed behavior |
|---|---|
| Scoped reads and history | All four stock bands, missing inventory, exclusive inventory/history cursors, visible notes, exact string IDs and numeric quantities matched. Invalid scope access was rejected. Missing inventory stayed uninitialized. |
| Adjustments and stock bounds | Restock and reduction wrote the intended classifications and audit details. Reserved stock was unchanged. The reserved floor, negative result, and overflow were rejected without mutating state. Full signed adjustments of ±4,294,967,295 round-tripped. |
| Durable replay | Normalized inputs replayed the stored body without additional changes. Different inputs or product IDs conflicted. Separate actor/store/tenant namespaces worked. A later stock change preserved the original response for replay. Revoked membership was denied. |
| Lost response | The adapter recorded a successful MySQL commit and then destroyed the HTTP response. Retrying the same key returned the original response with exactly one committed stock change, movement, audit, and receipt. The transport event used the generic `RUNNER_ERROR` label, but it was the expected injected disconnect and no top-level failure was recorded. |
| Atomic rollback | Four adapter injection points were reached at the inventory update, movement insert, audit insert, and receipt insert. Each returned the expected 500, recorded a real rollback, and left committed stock, movements, audit and receipts unchanged. The key could be used after rollback. These are injected application failures with real transaction rollback. |
| Four concurrent adjustment scenarios | Outcomes and observed waits are recorded below. |

### Actual concurrency and cleanup

An independent observer saw the prior committed state before gate release in all four races. The competing request was pending before release. Four raw waits and four matching lock-detail records were captured. Each waiter requested `X,REC_NOT_GAP` against a granted `X,REC_NOT_GAP`, on the `PRIMARY` index. These were authorization-row waits, rather than demonstrated waits on inventory or the receipt index.

| Race | Waiter → blocker connection | Table | Final result |
|---|---|---|---|
| Competing reductions | 42 → 40 | `tenants` | 201 / 409. On-hand 6, reserved 3, available 3, one new adjustment. |
| Concurrent restocks | 43 → 41 | `tenants` | 201 / 201. On-hand 12, reserved 2, available 10, both changes retained. |
| Concurrent matching key | 41 → 42 | `users` | 201 / 201 with the original body. On-hand 8, one adjustment and receipt. |
| Concurrent conflicting key | 42 → 43 | `users` | 201 / 409. On-hand 8, only the winner persisted. |

The cleanup transaction committed and verified **zero remaining fixture rows across all nine checked tables**, including 17 replay records removed before their dependencies. Movement, balance, audit, product, membership, store, tenant, and user checks were also zero. Tenant and user root-marker checks independently returned zero. The 008 table remains deployed locally. These results do not test a native receipt primary-key collision after bypassing the API's serialization. That recovery branch is mock verified. Normal rolled-back fixture inserts may consume auto-increment IDs.

- **T03:** Real scoped authorization, typed IDs and scoped foreign keys, numeric domain checks, and key namespaces.
- **T04:** Real atomic inventory/movement/audit/receipt writes, rollback through four injected points, durable replay, and observed independent-connection visibility.
- **T05:** Deterministic concurrent requests with four observed InnoDB waits and the expected committed invariants. User/tenant locking granularity remains a contention measurement opportunity. No throughput, checkout overselling, or reservation lifecycle claim follows from this run.

MySQL 8.4 and shared deployment remain separate. P9 explicit large BIGINT fixtures, P12 automated category deletion-first lock observation, and P13 real mid-request category revocation remain deferred. T01/T02 workload and index experiments are pending.
