# T06 delivery audit and evidence matrix

**Review scope:** isolated tenant-parity read experiment based on
`38b1591c983112adf0dd81a9d496e6c75812bd47`. [Offline review](README.md#offline-review)
requires no MySQL instance. See the [PR draft](pr-draft.md). Historical live
results below refer to the saved runs. S6B reviewed files and tests offline.

## Current status

| Item | Result |
|---|---|
| Equivalence | [34/34 cases](evidence/s7a-equivalence.json) on a fresh baseline and on two shards |
| Outage and recovery | [Six real cycles](isolated-lab.md#s7c-outage-and-recovery), three graceful and three SIGKILL. Manual restart, no failover |
| Fair benchmark | [56,544 measured calls](fair-benchmark.md), all answers correct. Small data has 8,785 logical rows, scaled data 1,481,176 |
| Offline tests | 219 passing: 177 Python and 42 Node.js |

**Benchmark outcome: mixed.** With equal checks, cross-shard reads on small data were 1.6–1.8× slower.
On scaled data they were faster with 1 and 8 clients and about equal with 4. Local reads showed no
difference with 1 client, but scaled local throughput fell to 0.85× with 4 clients. The gain with
8 clients is partly unexplained. See the [limitations](fair-benchmark.md#limitations).

**Two ways to run live.** Starting MySQL directly on the host was blocked in S5B and remains so.
The [isolated container lab](isolated-lab.md) does not use that route, and its experiments completed.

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
| Direct-host completeness | [S5B.2 and S5B.4](benchmark.md#s5b4-read-only-reassessment) | Read-only host observations | BLOCKED | Operator findings only, incomplete namespace proof and two unresolved socket nodes |
| Shard1 loss and recovery | [S6A](../../../database/experiments/sharding/tests/failure.test.mjs) | Mock | PASS | Eight simulations using fixed projections and replacement handles |
| Inherited cgroup limits | [S7 tests](../../../database/experiments/sharding/tests/test_resources.py) | Mock and live host | PASS | Missing or hidden limits fail closed |
| Container equivalence | [S7A](evidence/s7a-equivalence.json) | MySQL in rootless containers | PASS | 34/34 baseline and 34/34 routed cases |
| Comparative performance retry | [S7B](evidence/s7b-summary.json) | MySQL in rootless containers | PASS | Valid run, shards slower in every cell, harness cost dominates |
| Equal-cost comparison | [S8](fair-benchmark.md) | MySQL in rootless containers | PASS | Small and scaled data, counterbalanced. Mixed outcome, one machine |
| Real shard outage and recovery | [S7C](evidence/s7c-outage.json) | MySQL in rootless containers | PASS | Three graceful and three SIGKILL cycles, manual restart, no failover |
| Direct-host shutdown and restart | [Historical plan](failure.md#historical-direct-host-plan) | Not performed | BLOCKED | Direct host only. The container outage above replaced it |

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

**Never execute original migration 001. It targets `matjari_shared`.** Use only the
standalone DDL through the lab. No application credentials, default socket, TCP
target, existing data directory or service change is needed.

**Container lab: completed and reproducible.** Follow the [S7](isolated-lab.md#reproduce) and
[S8](fair-benchmark.md#reproduce) commands and requirements. Each run creates its own servers, checks
that unrelated services did not change and removes everything it created.

**Direct host: blocked, historical.** The S3 to S5 runners start MySQL 8.0.46 from
`/usr/sbin/mysqld`. Do not run them on the assessed machine. Its installed server is a different
version and another user's `mysqld` cannot be fully inspected. Elsewhere they would first need a
passing [host assessment](benchmark.md#s5b3-offline-visibility-requirements) and separate approval.
Never change privileges, mounts, namespaces or services to pass that check.

## Safety findings and review limits

- Static review found no default-socket or TCP connection fallback. The client
  forces SOCKET, an explicit private endpoint and disabled reconnect. The
  launcher creates fresh owner-only directories and disables networking, X,
  binary logging and replication startup. The CLI uses passwordless database
  root in the private lab. Treat same-UID processes and the executable search
  path as trusted. Metadata inspection of a socket path never opens a client.
- The earlier S3/S4 launchers predate the benchmark's completeness gate.
  Their CLI flags select modes and cannot establish operator authorization.
  Do not execute those commands directly on the host. The container lab reuses
  their logic behind its own ownership and isolation checks.
- Direct-host lab shutdown uses the tracked foreground child, never a PID selected from a
  file or a process-name search. The stop path does not repeat every executable
  and listener assertion immediately before termination. The container
  lab adds this: it re-verifies ownership before every stop, and its
  [outage controller](isolated-lab.md#s7c-outage-and-recovery) allows only shard1 to be stopped.
- Smoke workloads are finite. Pipe readiness checks, per-operation timeouts
  and bounded descriptor retries do not provide a hard whole-run deadline.
  A stalled partial frame or repeated bridge verification messages could
  delay termination. Review transport bounds before unattended execution.
- S7B and S8 save each completed round. Only a final PASSED record is a valid result. The host checks are boundary observations. They cannot prove the
  absence of transient changes throughout a run.

## Candidate file inventory

Files up to S7 are already committed. The S8 files and the documentation updates
are new. Review them explicitly before staging.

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
| S8 additions under the experiment | fair.py, fair_stats.py, fair_oracle.py, overhead.py, contention.py, mysql-lite.mjs, attest.mjs, fair-reader.mjs, fair-worker.mjs, fair-load.mjs, tests/fair.test.mjs, tests/test_fair.py, tests/test_s8_evidence.py. One exported function in routed.mjs |
| S8 additions under the documentation | fair-benchmark.md, evidence/s8-*.json and the two evidence/s8-* raw folders |
| evidence under the documentation | s3a.json, s3a2.json, s3a3.json, s3b.json, s3c1.json, s3c2.json, s4b1.json, s4b2-aborted.json, s4b2.json, s5b-aborted.json |

Keep all evidence, including the failures and the 20 compressed S8 raw files. Exclude caches,
temporary journals, private paths, raw datasets, dumps, runtime files and
credentials. Evidence contains only synthetic data.
Fixture emails use a reserved invalid domain and login hashes are placeholders.

## Delivery checklist

- [x] Review placement, schema, query and isolation boundaries and link historical outcomes.
- [x] Run offline suites, static checks, link checks, evidence hashes and Git scope checks.
- [x] Prepare [PR text](pr-draft.md) and reviewer instructions.
- [x] Complete equivalence, outage and benchmark runs in the [container lab](isolated-lab.md).
- [x] Repeat the benchmark with [equal checks](fair-benchmark.md). Direct-host runs stay blocked and are not needed.
- [ ] Review branch divergence with the team before integration. No remote refresh in S6B.
- [ ] Obtain explicit commit approval, review the exact candidate paths and staged diff,
      then make a scoped local commit. Never stage generated journals or personal files.
- [ ] Obtain separate approval before pushing or opening a PR. Confirm the target branch
      and disclose the limitations to reviewers. Update the project README only if authorized.
