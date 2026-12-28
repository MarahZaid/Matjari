# Checklist and gap analysis: T01, T02, T04, T05

Checked on 28 December 2026. "Complete" means implemented, executed and recorded on the local lab. "Partial" means that something in the last column is still missing.

| Requirement | Before this work | Now | Status | Still missing |
|---|---|---|---|---|
| **T01** Ten most expensive queries, ranked from `performance_schema` | Plans of selected catalogue and tenant queries; no workload ranking | Ranking by total time under a mixed workload, run twice | Partial | Repeat on the final dataset |
| T01 Frequency, time, rows examined | Missing for the application as a whole | Recorded for 30 statements | Partial | Same |
| T01 `EXPLAIN ANALYZE` and root cause for each | Only for selected queries | All nine SELECT statements; the tenth is an insert | Partial | Same |
| **T02** Before and after on identical data | Catalogue indexes only (P17, P18) | 14 queries, four combinations of code and indexes; 7 pages with 1 and 8 clients on 5.55 and 16 million rows | Partial | Final dataset; owner's decision on 016 |
| T02 Storage and write cost | Partly, on small data | Size, build time, four write tests, checkout | Partial | Build time and size at full scale |
| T02 Correctness and tenant isolation | Unit tests | Same results in every arm; 411 API tests pass | Complete | |
| T02 Event reports over 90 days under 2 s | Counted every event | Daily totals (018): 41 ms p95 with 8 clients at 10 million events | Partial | Final dataset; owner's decision on 018; daily refresh |
| T02 Search under 2 s | Scanned every product | Word index (019): met at 100,000 products. At 1 million, one kind of search slightly misses (2,086 ms p95, 8 clients) | Partial | Final dataset; owner's decision on 019 |
| T02 Result equivalence of the new tables | – | 24 tests, on MySQL 8.4.13 and 8.0.46 | Complete | |
| T02 Trade-offs and deployment order of 016 to 019 | – | Per index: size, reads, writes; writes during the build; old and new code | Complete | Repeat build times at full scale |
| Coordination of 012 to 019 | – | [Note written](COORDINATION.md) | Partial | Answers from Shorouq and Alaa |
| Reproducibility | – | `run-all.sh` ran from an empty folder to the end | Complete | |
| **T04** Transactions, rules, isolation levels | Table for orders and catalogue | One table with isolation level and lock order | Complete | |
| T04 Commit, rollback, atomic checkout | A few chosen failure points | 126 failure points in 8 flows | Complete | |
| T04 Two anomalies | Transcripts from an earlier version | Reproduced by script, also in the real dashboard | Complete | |
| T04 Inventory consistency | Checked for checkout | Ten rules checked after every scenario | Complete | |
| T04 Durability and recovery | Crash tests on earlier versions | Three kills during live checkouts, 0 orders lost | Complete | The shared server uses a weaker setting, see [T04](T04.md#limitations) |
| **T05** Last 100 units, 8 or more workers | Passed on an earlier version | Repeated on current code: 12 buyers, 5 rounds, none oversold, compared with an unsafe method | Complete | |
| T05 Deadlock reproduced and removed | Yes, on an earlier version | Repeated with InnoDB report, three runs of 320 sales | Complete | |
| T05 Lock timeout | Reply was a plain 500 | Rollback, 503 and retry tested | Complete | |
| T05 Tenant isolation and authorization races | Store creation and membership | 150 attacks under load; suspension, removal and last-owner races | Complete | |
| T05 Runbook and hot rows | Yes | Updated with the tenant and admin rows | Complete | |
| T05 Fix for admin locks | Defect not known | Migration 017 written and tested | Partial | Owner's decision on 017 |

Reused earlier evidence: [orders and transactions](../orders-transactions.md), [catalogue transactions](../transactions-concurrency-experiments.md), [authorization review](../authorization-review.md), [deadlock runbook](../deadlock-runbook.md), [P17](../p17) and [P18](../p18).

T03, T06, T07 and T09 belong to Shorouq; see [database completion](../database-completion/README.md).
