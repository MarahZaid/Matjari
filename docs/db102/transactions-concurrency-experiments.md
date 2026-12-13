# Products and Inventory academic experiments

## Evidence map

| Course concept | Experiment | Evidence |
|---|---|---|
| T01 — Query processing | P9/P10 E1, E4, E5 | Measured load, query plans, pagination, and search timing. [Catalogue campaign](catalogue-benchmark.md) |
| T02 — Index design | P9/P10 E2, E3, E4, E6 | Leftmost-prefix controls, skew, filtered access, pagination, and index maintenance. [Catalogue campaign](catalogue-benchmark.md) |
| T03 — Scope and integrity | P9 gate, E3, PI-TX-04, PI-CC-04 | Exact identifiers and prices, scoped relationships, guarded mutations and reserved floor. [Catalogue gate](catalogue-benchmark.md#p9-dataset-and-correctness) |
| T04 — Atomicity and isolation | PI-TX-01–05, PI-CC-03 | Isolation schedules, stock invariants, crash recovery, and transaction-level retry. |
| T05 — Locking and contention | PI-TX-03/04, PI-CC-01–04 | Range and point locks, intentional deadlocks, timeout behavior, and eight-worker stock workloads. |

Existing application evidence covers [P3 category FK races and rollback](product-category-tests.md), [P4 product and media transactions](products-media-integration.md), [P5 inventory balance, movement, audit, and same-key replay](inventory-integration.md), and [P8 outbox transaction, reclaim, and replay](product-search.md). The Administration [transaction matrix](transactions.md) and [concurrency runbook](concurrency-runbook.md) document a separate workload and remain valid.

## Environment and reproduction

The run uses MySQL 8.4.13 with the P9/P10 pinned Docker image, a network-disabled container, private Unix socket, 1 GiB InnoDB buffer pool, 3 GiB container limit, and a dedicated volume per instance. D: backed the Docker VHDX and had about 798 GiB available at preflight. C: had 12 GiB available. WSL had 5.5 GiB available with unused swap. The benchmark did not require a service pause. The lab SQL identity confirmed MySQL 8.4.13, REPEATABLE READ default, foreign keys and deadlock detection enabled, rollback-on-timeout disabled, flush-at-commit set to 1, and binary logging disabled. The small seed uses one tenant, one store, and eight products with stock rows. Isolation probes use a separate two-row InnoDB table. The crash scenario uses a distinct labeled instance and volume.

From the repository root, Docker Desktop, the pinned image and API dependencies must be available. Choose a new run ID and use a Node binary runnable inside the MySQL image. For an interrupted lab, inspect the private instance and its evidence, then use `--resume` with the same directory. Successful lab scenario IDs are skipped and each invocation writes a separate evidence stream. Generate the chart from the stream that contains the complete measured worker rounds.

```sh
RUN=/mnt/d/MatjariDB102/pi-unique-run
python3 -B database/experiments/catalogue-benchmark/transactions.py "$RUN"
python3 -B database/experiments/catalogue-benchmark/transaction_charts.py "$RUN/lab-1.ndjson" "$RUN/measurements.svg"
```

[Orchestrator](../../database/experiments/catalogue-benchmark/transactions.py) · [Exact SQL, session schedules and assertions](../../database/experiments/catalogue-benchmark/transactions.mjs) · [Chart generator](../../database/experiments/catalogue-benchmark/transaction_charts.py)

The worker stream records SQL, bound parameters, connection IDs, monotonically ordered events, outcomes, and final reconciliation. Throughput rounds record every operation’s latency and outcome without per-statement logging on successful operations. All stock changes are confined to disposable lab fixtures. The benchmark path uses real SQL transactions and a movement ledger. P5 supplies the complementary application evidence for authorization, audit, receipts, and exact-once replay.

## Experiment records

Read the results through the four ACID properties. Atomicity is the shared commit or rollback of balance and movement, with P5 also covering audit and idempotency records. Consistency includes both the schema's reserved-stock floor and application invariants that reconcile accepted quantities to stock. Isolation is observable through MVCC snapshots, locking reads, and how transactions resolve conflicts. Durability is measured by re-opening the private volume after process termination and reading acknowledged versus uncommitted state.

| ID and objective | Initial state and controlled intervention | Reconciliation and interpretation |
|---|---|---|
| PI-TX-01 — Dirty read (T04) | B changes 100 to 70 and holds it while A reads. B rolls back, then A reads again. Compare RU and RC. | Compare the value seen before rollback, the second value, and an independent final read. |
| PI-TX-02 — Non-repeatable read (T04) | A reads 100, B commits 70, A rereads in the same transaction, then a fresh reader checks the committed value. Compare RC and RR. | RC ordinary reads use a fresh snapshot per statement. RR holds the existing consistent read view. |
| PI-TX-03 — Phantom and range locks (T04/T05) | Start with IDs 10 and 20. B inserts 15. Compare plain RC and RR reads, an RR locking read and an explicit SERIALIZABLE transaction. | Compare range membership within a transaction and after commit. An ordinary RR snapshot and insert-blocking range locks use different mechanisms. |
| PI-TX-04 — Lost update (T04/T05) | Start at 120 on hand and 20 reserved. A requests 60 and B requests 50. Unsafe absolute writes use reads taken before either write. Controls serialize before checking or atomically guard the decrement. | Reconcile observed balance against initial minus accepted movement quantities. The reserved floor alone can hold even when a stale overwrite loses an update. |
| PI-TX-05 — Process-crash durability (T04) | Commit one balance and matching movement. Hold a different pair uncommitted. Verify the exact disposable target before terminating MySQL. | Independently read both balances and movements after restart. Claim process recovery on the measured setup only. |
| PI-CC-01 — Row-level wait and timeout (T05) | A holds X. B waits on X while C updates Z. Release A in one arm. In the timeout arm, B first updates Y and then reaches its timeout on X. | Inspect B's Y write after 1205, roll back B explicitly and check committed state. |
| PI-CC-02 — Cycle and fixed order (T05) | A locks X, B locks Y. A blocks on Y before B requests X. Compare with both transactions taking X then Y as separate point locks. | Require 1213 and deadlock trace, then reconcile the victim and survivor. The ordered control requires both commits and a recorded wait. |
| PI-CC-03 — Whole-transaction retry (T04/T05) | Use the unchanged helper with a competing transaction holding more modified rows. Force one deadlock before success, then exhaust the attempt limit and separately force a 1205. | Record begin, rollback, release, retry and commit. Reconcile the movement ledger to exclude partial and duplicate effects. |
| PI-CC-04 — Eight workers (T05) | Last-stock starts at 120/20, eight requests of 20. Throughput starts at 5000/20, 20 operations per worker. Compare row locks and guarded updates on hot and disjoint rows, then reverse and fixed ordering across four pairs. | Reconcile each row with its ledger. One warm-up and five measured rounds per throughput arm alternate order. Compare like workloads within each layout. |

The benchmark workload includes transactional movement insertion and commits. It excludes HTTP, seller authorization, and API receipts. Cite P5 for those behaviors. Checkout reservation timing, ownership, expiry, cancellation and integration remain with Orders and Transactions. P8 worker-crash, Elasticsearch-outage and partial-bulk verification remain deferred.

## Evidence handling

The initial lab invocation stopped during diagnostic preflight with MySQL 1356 on the sys wait view. The private benchmark account had SELECT on the schema but lacked the routine access required by the view. The runner was adjusted to grant EXECUTE on the private sys schema, and the original failed preflight stream was retained. The error occurred before the runner seeded fixture rows. No privileges were changed on application database servers.

## Results

- **PI-TX-01 passed.** RU observed 70 while B was uncommitted, then 100 after rollback. RC saw 100 both times. An independent read confirmed 100 after both arms.
- **PI-TX-02 passed.** RC returned 100 then 70 within the same transaction. Ordinary RR returned 100 twice. In both arms an independent read after commit returned 70.
- **PI-TX-03 passed.** The RC range grew from IDs 10 and 20 to 10, 15, and 20. The ordinary RR range stayed at IDs 10 and 20 within A's snapshot. Both locking controls blocked the insert on the PRIMARY index. Connection 13's X,GAP,INSERT_INTENTION waited on connection 15's X lock under RR FOR UPDATE and S lock under SERIALIZABLE. The insert committed after A released the range in both arms.
- **PI-TX-04 passed.** Both unsafe reductions committed and their ledger showed 110 units accepted even though only 100 were initially available. The final balance was 70 on hand and 20 reserved. Both safe controls accepted 60 units, rejected the 50-unit request and ended at 60 on hand and 20 reserved. Connection 15 waited on connection 13 on inventory.PRIMARY in both controls, X,REC_NOT_GAP against X,REC_NOT_GAP.
- **PI-CC-01 passed.** Connection 15 waited on connection 14 on inventory.PRIMARY with X,REC_NOT_GAP on both edges. An independent update to a disjoint row finished while the lock was held. The release arm committed the waiting update. The timeout arm returned 1205 with B's earlier write still visible to B. B's explicit rollback restored the prior committed state.
- **PI-CC-02 passed.** The reverse schedule observed connection 14 waiting on 13 before closing the cycle. One connection received 1213 and rolled back, the survivor committed both rows, and the engine's latest-deadlock diagnostic was captured. The fixed order reversed the observed wait direction, avoided the planned cycle, and both transactions committed. The final balances were 119 each for reverse order and 118 each for fixed order.
- **PI-CC-03 passed.** Recovery used 2 begins, 1 rollback, 2 releases, 1 retry, and 1 commit. Exhaustion used 3 begins, 3 rollbacks, 3 releases, 2 retries, and zero commits. The 1205 arm used one begin and rollback with zero retries. The successful arm persisted one movement. Both failing arms persisted zero.
- **PI-CC-04 last-stock control passed.** Unsafe writes accepted all eight requests and recorded 160 units of movements, but left 100 on hand and 20 reserved. Each safe arm accepted five requests, rejected three, and left 20 on hand, all reserved. The guarded and locking arms both reconciled 100 committed units to the final balance.

The private lab sampled 550.9 MiB of its 3 GiB cgroup limit during the eight-worker phase, 21.72% CPU, and cumulative container block I/O of 39.6 MB read and 55.1 MB written. WSL showed 5.0 GiB available and 216 KiB of swap in use at that snapshot. These figures are samples rather than peak resource measurements.

The throughput arms count completed logical operations and do not retry; helper retry policy is measured by PI-CC-03. Percentiles are nearest-rank estimates pooled across the five measured rounds per arm. The p99 therefore describes the upper tail of this finite local sample. It should not be extrapolated to production. The production API's authorization locks, HTTP overhead, and checkout workflow are outside these SQL timing arms.

### Eight-worker measured rounds

The lab stream finished after 161.3 seconds of Node elapsed time, including fixture prep, single-session controls, lock observations, and warm-ups. Each row below represents 5 measured rounds × 8 workers × 20 operations, with a separate untimed warm-up. Rates are the median of per-round committed operation rates. Latencies are milliseconds per attempted logical operation. All six arms recorded zero lock timeouts, retries and business rejections during the timed workload.

| Layout and mechanism | Commits | Deadlocks and rollbacks | Median commits/s | p50 ms | p95 ms | p99 ms |
|---|---:|---:|---:|---:|---:|---:|
| Hot, row locking | 800 | 0 | 43.887 | 150.677 | 411.135 | 481.792 |
| Hot, guarded update | 800 | 0 | 48.229 | 151.371 | 375.194 | 488.387 |
| Disjoint, row locking | 800 | 0 | 45.625 | 148.122 | 382.867 | 549.081 |
| Disjoint, guarded update | 800 | 0 | 42.645 | 161.016 | 681.330 | 877.646 |
| Paired rows, reverse order | 710 | 90 | 31.441 | 149.660 | 654.116 | 744.537 |
| Paired rows, fixed order | 800 | 0 | 52.145 | 126.456 | 270.331 | 532.731 |

Fixed ordering eliminated the observed reverse-order cycles for this workload and preserved both rows' movement reconciliation. Hot versus disjoint differences depended on the SQL mechanism in this run. The results do not support a general disjoint-row throughput gain or a production scaling claim. Error records were collected inline on failures, which may affect the measured reverse-order cost.

The lab captured 12 verified wait edges through an independent observer. The NDJSON includes raw lock waits, scoped locks, transaction state, sys view results, deadlock engine diagnostics and all recorded worker latencies. [Lab evidence](evidence/pi-20261212-lab.ndjson) · [Throughput chart and observed wait timeline](evidence/pi-20261212-measurements.svg) · [Initial preflight failure](evidence/pi-20261212-preflight.ndjson)

### Forced-cycle transaction timeline

PI-CC-02 example from the lab's monotonic event stream. Times below are relative to the first observed wait, with actual completion markers.

| Event | Relative ms | Observed outcome |
|---|---:|---|
| 261 | 0.0 | Connection 14 waits on connection 13 at inventory.PRIMARY. |
| 265 | +26.8 | Connection 13 receives 1213 after requesting the other row. |
| 267 | +28.4 | Explicit rollback on 13 returns after InnoDB chose it as victim. |
| 270 | +155.7 | Connection 14 commits both changes. |
| 282 | +227.2 | In the fixed-order control, connection 13 waits on connection 14. |
| 290 | +302.6 | Connection 14 commits. |
| 294 | +377.0 | Connection 13 commits. |

For each of the 12 observed wait snapshots, the sys view returned one matching edge and innodb_trx returned two actor rows. The explicit deadlock and retry controls captured five engine status diagnostics after a cycle, in addition to the diagnostic preflight. The 90 timed reverse-order deadlocks are separate workload observations.

### PI-TX-05 recovery result

**Passed.** Connection 14 committed product 1's reduction from 120 to 110 and its −10 movement. Connection 15 held product 2 at 105 with a −15 movement uncommitted. Observer connection 16 saw the committed pair and still saw product 2 at 120 with no movement. The runner checked the exact crash container, label, image, private socket target, PID 1 process and mounted data volume before issuing SIGKILL. Docker independently recorded signal 9, exit 137 and restart of that container. The fresh SQL observer then saw balances 110 and 120, with reserved stock still at 20 on both. Only the acknowledged −10 movement survived. Flush-at-commit was 1 and binary logging was disabled. These observations cover a controlled MySQL process crash and restart. Power loss, replication recovery, and client commit ambiguity remain outside the experiment.

[Pre-crash SQL and verified target](evidence/pi-20261212-crash.ndjson) · [Docker signal and restart events](evidence/pi-20261212-crash-events.txt) · [MySQL server log](evidence/pi-20261212-mysql-restart.txt) · [Post-restart SQL](evidence/pi-20261212-recovery.ndjson)

## Closure and deferred work

All nine core experiments passed on the isolated MySQL 8.4.13 lab and crash instances. One earlier diagnostic preflight attempt failed and remains in the evidence package. Both campaign containers stopped after verification. Their private fixture volumes and raw files remain for audit and reproduction. No Matjari services required a pause. The existing development and shared systems, normal search indexes, and P9/P10 evidence were outside this campaign.

The earlier P3 automated deletion-first observation was not rerun. The production API authorization-lock workload, integrated checkout and reservations, supplementary P8 fault exercises, sustained-load capacity, and shared deployment remain open.
