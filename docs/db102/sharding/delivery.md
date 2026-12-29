# T06 delivery audit and evidence matrix

**Review scope:** isolated tenant-parity read experiment based on
`38b1591c983112adf0dd81a9d496e6c75812bd47`. [Offline review](README.md#offline-review)
requires no MySQL instance. See the [PR draft](pr-draft.md). Historical live
results below refer to the saved runs. S6B reviewed files and tests offline.

> **S7 update:** the [isolated container lab](isolated-lab.md) completed the
> equivalence check, the benchmark and a real outage. Statements below about
> blocked live runs apply to servers started directly on the host.

## Evidence matrix

| Requirement | Checkpoint and evidence | Mode | Status | Scope or limitation |
|---|---|---|---|---|
| Initial startup | [S3A](evidence/s3a.json) | MySQL | FAILED | Working directory assertion before client creation |
| Reviewed DDL | [S3A.2](evidence/s3a2.json), [S3A.3](evidence/s3a3.json), [schema tests](../../../database/experiments/sharding/tests/test_schema.py) | MySQL and offline | PASS | 25 empty InnoDB tables, 25 PKs, 29 FKs including 13 composite, 22 checks and selected indexes |
| Deterministic smoke placement | [S3B](evidence/s3b.json) | Offline | PASS | 1,000 orders, 4,000 events, 20 tenants and 21 stores |
| Baseline storage | [S3C.1](evidence/s3c1.json) | MySQL | PASS | 8,785 rows across 25 tables including 11 empty tables |
| Physical placement and reconstruction | [S3C.2](evidence/s3c2.json) | MySQL | PASS | 4,658 even and 4,901 odd rows, 774 extra reference copies, exact logical digest |
| Five local and eight global contracts | [S4A](../../../database/experiments/sharding/tests/queries.test.mjs) | Mock | PASS | Fixed read catalog, no application authentication |
| Independent reference | [S4B.1](evidence/s4b1.json) | MySQL | PASS | 34 inputs and ordered answers checked against independent fixture calculations |
| First comparison | [S4B.2 abort](evidence/s4b2-aborted.json) | MySQL | FAILED | Incomplete descriptor scan, zero comparisons |
| Descriptor retry bounds | [S4B.2a](../../../database/experiments/sharding/tests/test_lab.py) | Mock | PASS | Discard incomplete scans and reverify child and listener |
| Routed comparison | [S4B.2 retry](evidence/s4b2.json) | MySQL | PASS | 31 successful reads and three expected denials, no misroutes or partial results |
| Workload and report logic | [S5A](../../../database/experiments/sharding/tests/test_benchmark.py) | Mock | PASS | Synthetic timing samples only |
| Comparative performance | [S5B](evidence/s5b-aborted.json) | MySQL | FAILED | Both phases completed, host fingerprint changed, no retained timing or EXPLAIN comparison |
| Inventory and invalid evidence handling | [S5B.1 and S5B.3](../../../database/experiments/sharding/tests/test_inventory.py) | Mock | PASS | Synthetic procfs, interruption and visibility cases |
| Host completeness | [S5B.2 and S5B.4](benchmark.md#s5b4-read-only-reassessment) | Read-only host observations | BLOCKED | Operator findings only, incomplete namespace proof and two unresolved socket nodes |
| Shard1 loss and recovery | [S6A](../../../database/experiments/sharding/tests/failure.test.mjs) | Mock | PASS | Eight simulations using fixed projections and replacement handles |
| Inherited cgroup limits | [S7 tests](../../../database/experiments/sharding/tests/test_resources.py) | Mock and live host | PASS | Missing or hidden limits fail closed |
| Container equivalence | [S7A](evidence/s7a-equivalence.json) | MySQL in rootless containers | PASS | 34/34 baseline and 34/34 routed cases |
| Comparative performance retry | [S7B](evidence/s7b-summary.json) | MySQL in rootless containers | PASS | Valid run, shards slower in every cell, harness cost dominates |
| Real shard outage and recovery | [S7C](evidence/s7c-outage.json) | MySQL in rootless containers | PASS | Three graceful and three SIGKILL cycles, manual restart, no failover |
| Direct-host shutdown and restart | [Future plan](failure.md#future-live-plan--blocked) | Live, not performed | BLOCKED | Needs verified environment, dedicated controller, degraded adapter and approval |

## Architecture review

The [schema](../../../database/experiments/sharding/schema.sql) keeps local FK
checks enabled. [Placement](../../../database/experiments/sharding/placement.mjs)
uses the tenant's own ID for tenants, tenant_id for scoped records and the
parent order for payments. Ten global events live only on shard0. Frozen
users, customers, customer addresses and store categories appear on both
servers. Thus 8,011 singly owned rows plus two sets of 774 yield 9,559
physical rows. Reconciliation checks both copies before counting each once.
Shared snapshots require no update propagation in this experiment. They do
not solve global uniqueness, session replication or concurrent mutations.

The router accepts canonical positive unsigned decimal strings and computes
parity with BigInt. Local reads enforce membership and scoped predicates.
The [reader](../../../database/experiments/sharding/routed.mjs) checks both
envelopes before global merging. [Analytics](../../../database/experiments/sharding/analytics.mjs)
uses integer cents, per-currency totals, combined sums and counts for averages,
set union for buyers and deterministic ID order for pages and ties. The
[bridge](../../../database/experiments/sharding/equivalence.py) independently
checks dispatches and compares full answers and hashes. Two read-only snapshots
are comparable here because loading has ended. Independent commits can
partially succeed. No cross-shard transaction, mutable checkout, failover,
rebalancing, production integration or team-scale data validation is claimed.

## Live prerequisites

**All live exercises are blocked in the assessed environment. Never execute
original migration 001. It targets `matjari_shared`.** Use only the reviewed
standalone DDL through the restricted lab. No application credentials, pool,
default socket, TCP target, existing datadir or service changes are needed.

For a future separately authorized reproduction use a trusted Linux checkout,
Python 3.12, Node.js 22 or later and the root-owned MySQL **8.0.46** server and CLI at
`/usr/sbin/mysqld` and `/usr/bin/mysql`. The version gate is narrower than
general MySQL 8 compatibility. Run as a non-root user with private storage,
readable procfs and adequate CPU, RAM and disk. First require a separately
approved [complete host assessment](benchmark.md#s5b3-offline-visibility-requirements)
in that same execution context. Stop on doubt. Never bypass a visibility
failure by changing privileges, mounts, namespaces or service settings.

After separate live approval, follow [baseline reproduction](reference.md#reproduction),
verify shutdown and unchanged protected identities, then follow
[shard replay](equivalence.md#historical-replay-procedure). The runners load
their own deterministic smoke records. No separate migration, generator or
prior live database is needed. Retain the pinned reference unchanged. Compare
ordered results, routes and hashes. Verify removal of all owned children,
sockets, PID files and temporary roots after each run. Stop on any failure.
Optional [benchmarking](benchmark.md) and [failure exercises](failure.md)
require independent approvals. Neither is part of offline review.

## Safety findings and review limits

- Static review found no default-socket or TCP connection fallback. The client
  forces SOCKET, an explicit private endpoint and disabled reconnect. The
  launcher creates fresh owner-only directories and disables networking, X,
  binary logging and replication startup. The CLI uses passwordless database
  root in the private lab. Treat same-UID processes and the executable search
  path as trusted. Metadata inspection of a socket path never opens a client.
- The earlier S3/S4 launchers predate the benchmark's completeness gate.
  Their CLI flags select modes and cannot establish operator authorization.
  Do not execute those commands in the blocked context. Review uniform gate
  enforcement before any live reuse.
- Lab shutdown uses the tracked foreground child, never a PID selected from a
  file or a process-name search. The stop path does not repeat every executable
  and listener assertion immediately before termination. The outage controller
  would need its own positive checks and restart handling. The live shard guard
  currently requires both children.
- Smoke workloads are finite. Pipe readiness checks, per-operation timeouts
  and bounded descriptor retries do not provide a hard whole-run deadline.
  A stalled partial frame or repeated bridge verification messages could
  delay termination. Review transport bounds before unattended execution.
- The benchmark alone journals completed rounds. Provisional records are
  invalid. The host checks are boundary observations. They cannot prove the
  absence of transient changes throughout a run.

## Candidate file inventory

All candidate paths are relative to the two approved roots. The Git index
does not yet contain them. Review untracked files explicitly before staging.

| Root or subdirectory | Files |
|---|---|
| database/experiments/sharding | README.md, schema.sql, lab.py, smoke.py, fixtures.mjs, placement.mjs, router.mjs, baseline.py, shards.py |
| Same directory, reads | queries.mjs, routed.mjs, analytics.mjs, reference.py, reference_cases.py, equivalence.py, live-reader.mjs |
| Same directory, benchmark | benchmark.py, bench_smoke.py, host_inventory.py, bench_journal.py |
| tests under the experiment | failure.test.mjs, fixtures.test.mjs, queries.test.mjs, router.test.mjs |
| Same tests directory | test_baseline.py, test_benchmark.py, test_equivalence.py, test_inventory.py, test_lab.py, test_reference.py, test_schema.py, test_shards.py, test_smoke.py |
| docs/db102/sharding | README.md, baseline.md, benchmark.md, delivery.md, equivalence.md, failure.md, fixtures.md, pr-draft.md, queries.md, reference.md, shards.md |
| S7 additions under the experiment | resources.py, podlab.py, outage.py, podrun.py, tests/test_resources.py, tests/test_podlab.py, tests/test_outage.py, tests/test_s7_evidence.py |
| S7 additions under the documentation | isolated-lab.md, evidence/s7a-equivalence.json, evidence/s7b-summary.json, evidence/s7c-outage.json, evidence/s7b-aa48dafc676fc069ea9bce64/ |
| evidence under the documentation | s3a.json, s3a2.json, s3a3.json, s3b.json, s3c1.json, s3c2.json, s4b1.json, s4b2-aborted.json, s4b2.json, s5b-aborted.json |

Keep the ten pinned artifacts, including the failures. Exclude caches,
temporary journals, private paths, raw datasets, dumps, runtime files and
credentials. The largest file is the 130,843-byte synthetic answer reference.
Fixture emails use a reserved invalid domain and login hashes are placeholders.

## Delivery checklist

- [x] Review placement, schema, query and isolation boundaries and link historical outcomes.
- [x] Run offline suites, static checks, link checks, evidence hashes and Git scope checks.
- [x] Prepare [PR text](pr-draft.md) and reviewer instructions.
- [ ] Resolve host visibility before considering any approved live activity.
- [x] Complete benchmarking and a live restart in the [container lab](isolated-lab.md).
- [ ] Review branch divergence with the team before integration. No remote refresh in S6B.
- [ ] Obtain explicit commit approval, review the exact candidate paths and staged diff,
      then make a scoped local commit. Never stage generated journals or personal files.
- [ ] Obtain separate approval before pushing or opening a PR. Confirm the target branch
      and disclose missing evidence to reviewers. Update the project README only if authorized.
