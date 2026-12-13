# P4.3 — Products and product media integration runbook and results

**P4.3 operator verification passed on local MySQL 8.0.46.** The [combined runner](../../database/experiments/review-products-media.mjs) exercises the real seller HTTP API through an injected MySQL pool. It supplements the mocked P4.1/P4.2 tests and the P2.4 schema tests.

## Prerequisites and command

Run only on the approved local MySQL 8.0.46 instance on `DESKTOP-FEQILQQ`, with `matjari_dev` already migrated through 005–007. The runner uses `/run/mysqld/mysqld.sock`, expects `matjari_dev_user@localhost`, and accepts no target overrides. It checks the database, server identity, socket, strict SQL mode, and FK enforcement before fixture writes, and captures the isolation level, table definitions, and enforced checks. It imports `createApp` directly and uses an ephemeral loopback HTTP listener and a fresh, test-only JWT secret.

The local account needs `SELECT` and `SHOW CREATE TABLE` visibility on the relevant `matjari_dev` tables and fixture DML permissions. The runner inserts and deletes isolated tenants, users, memberships, stores, categories, products, inventory, movements, media, audit entries, customers, carts, orders, and their lines. It updates fixture stores, products, inventory, and media. Schema metadata must be visible in `information_schema`. Optional lock telemetry needs read visibility into `performance_schema.threads`, `data_lock_waits`, and `data_locks` for the runner sessions. No global administrative, schema-write, or shared database privileges are required. If required permissions are absent, report the failure rather than changing grants or credentials in the runner.

With the repository's existing API dependencies installed, run from the repository root in WSL after approval:

```bash
(
  set +x
  IFS= read -rsp 'Password for local matjari_dev_user: ' p43_password || exit 1
  printf '\n' >&2
  printf '%s' "$p43_password" |
    node database/experiments/review-products-media.mjs
)
```

The shell sends the password over stdin without placing it in command arguments, environment values, or evidence. No dotenv or application server bootstrap is used.

## Scenarios prepared

| Area | Assertions and evidence | DB102 |
|---|---|---|
| Opening stock and product rollback | Zero and positive inventory, an initial restock only when positive, exact decimal round-trip, normalized SKU, actual duplicate-key rejection, and committed audit. Inject inventory, movement, and audit write failures. Check absence of the rolled-back product and dependent rows. | T03, T04 |
| Scope, categories, activation, currency | Tenant and store isolation, category assignments including a direct native FK negative control, activation/deactivation, suspended-store management, currency assertion, and drift behavior without redenominating existing prices. | T03, T04 |
| Conditional product deletion | Successful empty deletion and retained audit. Reject on-hand stock, reserved stock, movement history, cart items, order items, and legacy missing inventory. Compare persisted rows before and after. | T03, T04 |
| Media storage and lifecycle | Generate JPEG, PNG, and WebP fixtures. Compare decoded HTTP WebP with the database MIME, size, and content hash. Verify ordered primary selection, sixth-image rejection, full-gallery reorder, invalid reorder, replacement, compaction, and product deletion cascade. Reorder compares persisted IDs, positions, hashes, sizes, and timestamps. | T03, T04 |
| Media isolation and rollback | Reject wrong tenant, store, and product routes. Inject each media mutation's audit failure and compare all committed media metadata, hashes, timestamps, and audit rows with the baseline. | T03, T04 |
| Overlapping HTTP writes | Race two final-slot uploads, upload versus product deletion in both orderings, and a full reorder versus deletion of one image. Assert API results, independent-connection visibility before commit, and final database state after both operations settle. | T03, T04, T05 |

An adapter gates the first real transaction immediately before commit and signals when the second API connection dispatches its first locking query. An independent observer compares the pre-commit state to the committed baseline. The gate is always released before waiting for results. The evidence records connection IDs, monotonic elapsed times, and transaction outcomes. A bounded raw Performance Schema lookup records observed waits separately from unavailable or empty diagnostics. A missing diagnostic row does not satisfy a lock claim or change the business assertions. Scenarios continue after settled failures and stop when safe settlement cannot be established.

## Evidence, cleanup, and limits

The runner writes a new owner-readable `docs/db102/evidence/p43-<run-id>.json` using an exclusive create. Evidence includes preflight schema and environment, T03–T05 case mappings, expected and actual HTTP results, SQL and transaction outcomes, persisted-state assertions, sanitized errors, lock telemetry, case totals, and cleanup counts. Media is represented by metadata and hashes. Injected application errors and native MySQL errors have separate source labels. The recorded elapsed time is for ordering and diagnostics, not a benchmark.

Unique run markers scope the fixtures. Cleanup discovers marker-owned rows, deletes in dependency order in a transaction, and verifies the frozen keys and root markers afterward. It runs after success or handled failure, after requests and leases settle. A forcibly interrupted process or unsafe cleanup can leave fixtures. Preserve the run marker and report the failure before any manual cleanup. The runner uses ordinary generated identifiers and performs no counter reset or explicit large-ID insert.

No P2.4 or P3.5 evidence changes. The deferred category lock observer, real category membership revocation, large BIGINT fixture, MySQL 8.4 matrix, and shared deployment retain their existing scope. This is not a dedicated deadlock, durability, or throughput experiment.

## Final operator results and P4 closure

P4 is **complete for local implementation and verification**. The final operator run used `matjari_dev` on `DESKTOP-FEQILQQ`, through the local Unix socket reported as `/var/run/mysqld/mysqld.sock`. MySQL reported `8.0.46-0ubuntu0.24.04.6`, REPEATABLE READ, STRICT_TRANS_TABLES, and session foreign-key checks enabled. The captured preflight includes 15 InnoDB table definitions, product/store/category and dependent product FKs, signed BIGINT movement deltas, the scoped media-position unique key and cascade, and eight enforced checks across products, inventory, movements, and media. [Final operator evidence](evidence/p43-a8e1e33272d14e5abe90aa0bb16623f2.json)

| Suite | Passed | Failed | Skipped | Unexecuted |
|---|---:|---:|---:|---:|
| P4.1 focused product mocks | 54 | 0 | 0 | — |
| P4.2 focused media mocks with real Sharp fixtures | 53 | 0 | 0 | — |
| Full backend regression suite, including both focused suites | 178 | 0 | 0 | — |
| Final P4.3 HTTP API against local MySQL | 11 | 0 | 0 | 0 |

The final run recorded zero runner errors. Review reconciled all 97 HTTP outcomes with expected statuses and all 76 recorded expected/actual assertions. Assertions below refer to the specific fixtures and paths exercised.

| Scenario | Verified result |
|---|---|
| Opening stock, exact decimal, normalization, native SKU conflict | Zero and positive opening stock persisted as expected, with a restock only for positive stock. Exact prices, normalized SKU, audit details, and HTTP readback matched. Native 1062 duplicate rejection preserved committed rows and audit. |
| Rollback of required product writes | Injected inventory, movement, and audit insert failures rolled back on the real transaction connection. The rolled-back IDs had no product, inventory, movement, media, or audit row. |
| Category integrity, activation and seller scope | Scoped foreign category and product access was rejected. The direct cross-store assignment got native 1452 on the category FK. Activation, deactivation, and suspended-store seller operations passed. |
| Currency consistency and drift | Mismatched creation created neither product nor audit. Repricing after a store currency change was rejected. Deactivation preserved the original denomination and amount. |
| Eligible deletion and protected references | Eligible product and inventory were removed with a retained deletion audit. Nonempty or reserved inventory, movement history, cart items, order items, and missing inventory blocked deletion. Committed state and protected business references survived. |
| WebP lifecycle | Five genuine stored WebPs round-tripped with matching hashes, byte counts, MIME headers, and decoded dimensions. The sixth upload was rejected. Full reorder preserved IDs, bytes, lengths, and timestamps. Invalid permutations left state unchanged. Replacement preserved ID, position, and creation time. Delete compacted positions and changed the primary image. Product deletion cascaded remaining media. |
| Media isolation and audit rollback | Wrong tenant, store, and product access was rejected. Adapter-injected audit failure during upload, replacement, reorder, and deletion rolled back the real writes and left committed gallery and audit state unchanged. |
| Fifth-slot contention | Uploads returned 201 and 409. Existing slots survived, exactly five positions remained, and one upload audit was added. |
| Upload before product deletion | Upload returned 201, deletion returned 204, and product, inventory, and media were absent afterward. Audits reflected the commit order. |
| Product deletion before upload | Deletion returned 204 and upload returned 404. No orphan media or successful upload audit remained. |
| Full reorder before media delete | Reorder returned 200 and image delete returned 204. The later deletion compacted the committed order while preserving surviving image content and creation timestamps. |

The independent observer saw the previously committed state while the first API mutation was gated before commit in **all four races**. Each competing request was pending before gate release. The observed InnoDB waits were on `matjari_dev.tenants`, index `PRIMARY`. Each waiter requested `X,REC_NOT_GAP` blocked by a granted `X,REC_NOT_GAP`.

| Race | Waiter → blocker connection |
|---|---|
| Fifth-slot uploads | 35 → 33 |
| Upload before product deletion | 33 → 34 |
| Product deletion before upload | 34 → 35 |
| Reorder before media deletion | 35 → 33 |

These waits are on the tenant row acquired during authorization revalidation. The successful outcomes establish the business invariants under that ordering. The evidence does not show waits on the product or media index. Tenant-row serialization across products and stores within one tenant is a future performance investigation, with no correctness defect observed here. No throughput claim follows from this run.

Cleanup committed and verified **zero remaining fixture rows across all 15 checked tables**: cart items, order items, inventory movements, media, inventory, audit logs, products, categories, orders, carts, customers, memberships, stores, tenants, and users. Tenant and user marker counts were also zero.

### Earlier execution history

- [First operator evidence](evidence/p43-89cca86df9e5421799e9fc38302ccbca.json) stopped before writes. The runner read the wrong key casing for `ENFORCED`; an explicit SQL alias fixed the preflight assertion without weakening it.
- [Second operator evidence](evidence/p43-44a4ccc8d1444443893a6b9e6421dbc7.json) recorded 10 passes and one runner assertion failure within a case. The failed assertion compared the SQL length string `"86"` with the binary response length number `86`; the bytes and hash matched. The runner now compares lengths numerically. Media metadata mapping consistently returns numeric `byteLength` and preserves string IDs. The runner asserts the updated API contract.

### DB102 evidence boundaries

- **T01** — Bounded product paging and gallery metadata queries exercised real endpoints. No product workload timing, plan comparison, or throughput improvement was measured.
- **T02** — Preflight verified existing composite keys and the scoped media-position unique key. Native SKU conflicts and bounded media operations exercised existing constraints. No new index or index-performance claim.
- **T03** — Real tenant/store/product and category scope, native FK enforcement, scoped SKU uniqueness, and cascade behavior.
- **T04** — Real transaction boundaries, committed audit outcomes, rollback after injected write failures, and independent-connection visibility under the tested isolation level.
- **T05** — Four observed tenant-row waits and successful serialized business outcomes. Dedicated contention, deadlock, durability, and isolation-anomaly experiments remain separate.

Prior category work remains partial: P12 automated deletion-first lock observation, P13 real mid-request category membership revocation, and P9 explicit BIGINT fixtures stay deferred. MySQL 8.4 verification and [shared deployment](product-schema-deployment.md) remain pending. All original JSON evidence is preserved.
