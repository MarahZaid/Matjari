# Checklist and gap analysis: T01, T02, T04, T05

Updated on 31 December 2026. "Complete" means implemented, executed and recorded in the named environment. "Partial" means that something in the last column is still missing. All requirements of the project are in the [evidence matrix](EVIDENCE-MATRIX.md).

| Requirement | Before this work | Now | Status | Still missing |
|---|---|---|---|---|
| **T01** Ten most expensive queries, ranked from `performance_schema` | Plans of selected catalogue and tenant queries; no workload ranking | Local: read and write mix, run twice. Shared 50M: read-only mix with 1, 4 and 8 clients, before and after the release | Complete | Writes at 50M were not ranked |
| T01 Frequency, time, rows examined | Missing for the application as a whole | Recorded for all ranked statements, local and shared | Complete | |
| T01 `EXPLAIN ANALYZE` and root cause for each | Only for selected queries | Local: all nine SELECT statements; the tenth is an insert. Shared: the first twelve | Complete | |
| **T02** Before and after on identical data | Catalogue indexes only (P17, P18) | Local: 14 queries and 7 pages at 5.55 and 16 million rows. Shared 50M: 48 page answers compared, 1 and 8 clients | Complete | |
| T02 Storage and write cost | Partly, on small data | Private servers only, including the deployed release | Partial | Index sizes and write cost on the shared server |
| T02 Correctness and tenant isolation | Unit tests | Same results in every arm; 48 of 48 shared answers unchanged; 450 API tests pass | Complete | |
| T02 Event reports over 90 days under 2 s | Counted every event | Shared: under 20 ms median, p95 below 40 ms, with 1 and 8 clients | Complete | A schedule for the daily refresh |
| T02 Admin overview under 2 s | Not measured | Shared: 4.7 s with 1 client, 13.5 s with 8 (sum of SQL medians). [Full-scale copy](FULL-SCALE-PERFORMANCE.md), complete 90-day page: P95 2.2 s with 1 client, 14.8 s with 8 | **Missed** | [020](evidence/full-scale-migration-020/README.md) reduces the time but does not reach the target under concurrent load |
| T02 Sales of the largest store under 2 s | Not measured | Shared: 2.3 s with 1 client, 5.0 s with 8 (sum of SQL medians). Full-scale copy, 90 days: P95 0.55 s with 1 client, 3.3 s with 8 | **Missed** on the shared database, and on the copy with 8 clients | Met on the disposable copy with 020, which is not deployed |
| T02 All time targets at full scale | Not measured | [Disposable copy](FULL-SCALE-PERFORMANCE.md): 94 of 102 cases. Store 18 of 18, search 12 of 12, checkout 11 of 11, dashboards 38 of 45, browser 15 of 16 | Complete as a measurement; **eight targets missed** | Latency only; no request or visit failed |
| T02 Search under 2 s | Scanned every product | Shared, 12,002 products: met without 019. Local, 1 million products with 019: one kind of search slightly misses (2,086 ms p95, 8 clients) | Complete at the shared size | Look again if the catalogue grows |
| T02 Result equivalence of the new tables | – | 24 local tests; shared: 2,530 daily totals equal the events | Complete | |
| T02 Trade-offs and deployment order | – | Local, per index. Shared build times: 1 s, 78 s and 1 s | Complete | |
| Coordination of 012 to 020 | – | [Decisions and open questions](COORDINATION.md) | Partial | Refresh schedule for 018. 020 is evaluated and remains undeployed |
| Reproducibility | – | `run-all.sh` ran from an empty folder to the end | Complete | |
| **T04** Transactions, rules, isolation levels | Table for orders and catalogue | One table with isolation level and lock order | Complete | |
| T04 Commit, rollback, atomic checkout | A few chosen failure points | 126 failure points in 8 flows | Complete | |
| T04 Two anomalies | Transcripts from an earlier version | Reproduced by script, also in the real dashboard | Complete | |
| T04 Inventory consistency | Checked for checkout | Ten rules checked after every scenario | Complete | |
| T04 Durability and recovery | Crash tests on earlier versions | Three kills during live checkouts, 0 orders lost | Complete (local) | The shared server uses a weaker setting, see [T04](T04.md#limitations) |
| **T05** Last 100 units, 8 or more workers | Passed on an earlier version | Repeated on current code: 12 buyers, 5 rounds, none oversold, compared with an unsafe method | Complete | |
| T05 Deadlock reproduced and removed | Yes, on an earlier version | Repeated with InnoDB report, three runs of 320 sales | Complete | |
| T05 Lock timeout | Reply was a plain 500 | Rollback, 503 and retry tested | Complete | |
| T05 Tenant isolation and authorization races | Store creation and membership | 150 attacks under load; suspension, removal and last-owner races | Complete | |
| T05 Runbook and hot rows | Yes | Updated with the tenant and admin rows | Complete | |
| T05 Fix for admin locks | Defect not known | Migration 017 tested and applied to the shared database | Complete | Its effect was not measured there |

Reused earlier evidence: [orders and transactions](../orders-transactions.md), [catalogue transactions](../transactions-concurrency-experiments.md), [authorization review](../authorization-review.md), [deadlock runbook](../deadlock-runbook.md), [P17](../p17) and [P18](../p18).

T03, T06, T07 and T09: see [database completion](../database-completion/README.md).

T03, final ERD and DDL ([schema guide](../../../database/schema/README.md)). **Completed — live schema verified; triggers, routines and scheduled events not visible.**

| Requirement | Now | Status | Still missing |
|---|---|---|---|
| **T03** List of deployed migrations | [Manifest](../../../database/schema/deployed-manifest.json) of 14 steps with hashes and evidence; the result equals 6 of 6 recorded states | Complete | |
| T03 Final DDL | [One file](../../../database/schema/ddl/matjari-schema.sql): 26 tables, 197 columns, 29 foreign keys. Executed on MySQL 8.0.46 and 8.4.13 without differences | Complete | |
| T03 Final ERD | [Nine pages](../../../database/schema/erd/matjari-erd.pdf): conceptual, physical, tenant isolation, six domains. Equal to the executed DDL | Complete | |
| T03 Integrity and tenant rules in the database | 16 of 16 forbidden statements rejected | Complete | [Rules that only the API enforces](../../../database/schema/DESIGN-REVIEW.md#missing-rules) |
| T03 Direct comparison with the shared server | [Read-only comparison](../../../database/schema/live-verification.json) on 30 December, approved by the owner: 347 of 347 objects equal, 0 differences | Complete, as far as visible | Triggers, routines and scheduled events: not visible to the account, so [not confirmed](../../../database/schema/README.md#live-verification) |

T06 has two separate isolated experiments, neither used by the application:

| Requirement | Now | Status | Limits |
|---|---|---|---|
| **T06** Partitioning | [800,000 events](../database-completion/evidence/t06-partition.json) in monthly partitions: pruning shown, equal results | Complete (isolated) | No speedup for date ranges. Whether a lab copy is enough is a question for the instructor |
| **T06** Tenant-based sharding | [Two database servers](../sharding/README.md) on one machine: 34 of 34 query cases equal | Complete (isolated) | Generated data; not run on the shared database |
| T06 Real shard outage | [Six cycles](../sharding/isolated-lab.md#s7c-outage-and-recovery), all recovered and verified | Complete (isolated) | Manual restart. No failover or replica |
| T06 Sharding performance | [Fair benchmark](../sharding/fair-benchmark.md): 56,544 calls on 8,785 and 1,481,176 logical rows | Complete (isolated) | Mixed: slower for small queries across shards, faster for some large reports |
| T06 Offline tests | 219 of 219 pass: 177 Python, 42 Node.js | Complete | |

T08 is an optional topic, completed as an isolated experiment between two computers ([report](../t08/T08_FINAL_REPORT.md)). The shared application was not migrated to it.

| Requirement | Now | Status | Limits |
|---|---|---|---|
| **T08** Replica of the full dataset | [Physical restore](../t08/evidence/physical-restore.md): 74,308,796 rows in 24 tables, all counts equal | Complete (isolated) | Snapshot from before the release of 28 December |
| T08 Replication with GTIDs over TLS | [Channel](../t08/evidence/physical-channel.md) with automatic positioning and verified certificates; [61 live commits, 12,021 rows](../t08/evidence/batch-e-live.md) applied | Complete (isolated) | Asynchronous |
| T08 Replication lag | Status lag 0 s at the final check. Apply time of single transactions: median 228.78 ms with 1 row, 520.51 ms with 500 rows | Measured, incomplete samples | 20 of 60 transactions have a timing; none with 100 rows |
| T08 Failover, recovery, failback | [Drill](../t08/evidence/batch-f-live.md): writer recovery 161.774 s, 0 acknowledged transactions lost, failback 28.071 s | Complete (isolated) | Planned and manual. No automatic failover, no application traffic |
