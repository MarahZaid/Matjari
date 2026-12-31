# Evidence matrix

**State: 31 December 2026, `main` at `5d4975e`.** The requirements follow the topics T01 to T09 and the objectives in the [project README](../../../README.md#objectives); the instructor's brief itself is not in this repository.

Every result belongs to one environment. **Never compare times across environments.**

| Label | Environment |
|---|---|
| **Shared** | `matjari_shared`: 10 million orders, 40 million events, reached over the network. Measurements only read. Schema: 001–003, 005–011, 017, reduced 016, 018 ([ledger](../../../database/migration-ledger.md)) |
| **Local** | Private servers with invented data, up to 16 million rows. Historical experiments, partly with migrations that were never deployed |
| **Full-scale copy** | A [disposable copy](FULL-SCALE-PERFORMANCE.md) of the restored 50M dataset with the deployed schema, on one computer. Used for the performance baseline and, separately, for the evaluation of 020 |
| **Isolated** | Private servers. Not used by the application: 020, event partitioning, tenant-based [sharding](../sharding/README.md), and the [replication pair](../t08/T08_FINAL_REPORT.md) |

## Summary

| Category | Meaning | Items |
|---|---|---|
| **Completed requirement** | Implemented, executed and recorded. The environment is named in each row | T01, T02 (with two missed targets), T03 (live schema verified, with a visibility limit), T04, T05, T07 (with operational limitations), T09; workflows, tenant isolation, no overselling, dataset size, store pages and checkout under 1 s; Elasticsearch and Kibana |
| **Partly completed requirement** | A required part is missing | Dashboards under 2 s: administrator analytics misses the target under load |
| **Isolated experiment** | Shown on private servers, not used by the application | T06 event partitioning; T06 tenant-based sharding; T08 replication and failover (optional). All are completed as experiments |
| **Optional proposal** | Tested on private servers, not deployed, not required | 020, also evaluated on the full-scale copy; the original 016 and 019 |

## Course topics: results

| Topic | Status | Implementation | Environment and measured result | Evidence |
|---|---|---|---|---|
| **T01** Query processing | Completed | Ranking of the ten most expensive queries, plans, root causes | **Local:** ten queries are 94.6% of statement time. **Shared:** four admin queries are 93.9%; statement time fell by 89 to 91% after the release | [T01](T01.md), [before](evidence/final-50m/t01-before/README.md), [after](evidence/final-50m/t01-after) |
| **T02** Optimization | Completed, **two targets missed** | 017, reduced 016, 018, query changes | **Shared, SQL medians:** event reports from 3.2 and 17.2 s to under 20 ms; admin overview still 4.7 s and largest store 2.3 s (1 client), 13.5 and 5.0 s (8 clients). 48 of 48 answers unchanged. **Full-scale copy, response times:** 94 of 102 cases met their target | [T02](T02.md), [comparison](evidence/final-50m/comparison.md), [release](evidence/final-50m/release/README.md), [full-scale report](FULL-SCALE-PERFORMANCE.md) |
| **T03** Schema and data | Completed — live schema verified; triggers, routines and scheduled events not visible | Shared schema with composite tenant keys; [ERD](../../../database/schema/erd/matjari-erd.pdf) and [DDL](../../../database/schema/ddl/matjari-schema.sql) of the deployed schema; skewed, resumable loader | **Shared:** 50,000,000 generated orders and events, 0 violations in the loader's checks, 16,320 s of database time; [live schema comparison](../../../database/schema/live-verification.json), read only: 347 of 347 objects equal, 0 differences. **Local:** the schema rebuilt from the deployed migrations equals 6 of 6 recorded states; DDL and ERD equal it (26 tables, 197 columns, 29 foreign keys); 16 of 16 forbidden statements rejected | [Dataset](FINAL-DATASET.md#what-the-dataset-contains), [check](../database-completion/evidence/shared-full-verification.json), [schema](../../../database/schema/README.md), [schema validation](../../../database/schema/validation.json), [ADR](../ADR-shared-schema.md) |
| **T04** Transactions | Completed (local) | One transaction per action, fixed lock order, idempotency keys | **Local:** 126 injected failures left no trace; 0 confirmed orders lost in 3 server kills; 2 anomalies reproduced | [T04](T04.md), [ACID](evidence/t04-acid.json), [crash](evidence/t04-crash.json) |
| **T05** Concurrency | Completed (local) | Row locks, guarded updates, deadlock retry, 017 | **Local:** last 100 units never oversold in 5 rounds; deadlocks from 160 to 0 with a fixed order; 150 cross-tenant attempts refused | [T05](T05.md), [races](evidence/t05-races.json), [deadlocks](evidence/t05-deadlocks.json) |
| **T06** Partitioning | Isolated experiment | Monthly partitioned copy of events | **Isolated,** 800,000 events: only the needed partitions are read, equal results, no speedup for date ranges | [Result](../database-completion/evidence/t06-partition.json), [recommendation](../database-completion/README.md#recommendation-keep-the-projection-experimental) |
| **T06** Tenant-based horizontal sharding | Isolated experiment, completed | Tenants with even and odd IDs on two isolated database servers, on one physical machine | **Isolated:** 34 of 34 query cases equal to one server; 6 of 6 real outages recovered; 56,544 benchmark calls, all correct, on up to 1,481,176 logical rows. Speed [depends on the workload](#sharding-experiment-t06) | [Audit](../sharding/delivery.md), [equivalence](../sharding/evidence/s7a-equivalence.json), [outage](../sharding/evidence/s7c-outage.json), [benchmark](../sharding/fair-benchmark.md) |
| **T07** Backup and recovery | Completed, with [operational limitations](#course-topics-limits-open-work-reproduction) | Daily scheduled backup, full restore, point-in-time recovery | **Local,** 5,000 orders and events: both good commits recovered, 0 lost, 36.0 s. **Shared:** backup of about 1.7 GiB, gzip check passed. Full isolated restore completed in 2,863.683 s, including a suspension; all 24 table counts matched and all five logical integrity checks passed. Daily backup scheduled; an unattended run succeeded in 229 s | [Drill](../database-completion/evidence/t07-recovery.json), [backup record](../database-completion/evidence/shared-post-load-backup.txt), [restore](../database-completion/evidence/t07-full-restore.md), [integrity checks](../database-completion/evidence/t07-restored-logical-verification.txt), [scheduled run](../database-completion/evidence/t07-cron-execution.txt), [runbook](../database-completion/recovery-runbook.md) |
| **T08** Replication and high availability *(optional)* | Completed (isolated) | Dedicated source and physical replica on two computers; replication with GTIDs over mutually authenticated TLS; manual failover and failback | **Isolated:** 74,308,796 rows in 24 tables restored; 61 live commits with 12,021 rows applied; planned failover with a writer recovery time of 161.774 s and 0 acknowledged transactions lost; the promoted commit replicated back; failback in 28.071 s; final lag 0 s | [Report](../t08/T08_FINAL_REPORT.md), [restore](../t08/evidence/physical-restore.md), [workload](../t08/evidence/batch-e-live.md), [failover](../t08/evidence/batch-f-live.md) |
| **T09** Monitoring | Completed | Live metrics, six alert rules, admin page | **Local:** lock-wait, deadlock and Redis alerts fired and cleared. **Shared:** live samples of connections, lock waits and deadlocks | [Drill](../database-completion/evidence/t09-monitor.json), [shared dashboard](../bonus/screenshots/matjari-system.png) |

## Course topics: limits, open work, reproduction

Commands run from the repository root and start their own private servers, unless marked **shared**. Set `MATJARI_DB102_EVIDENCE` to a temporary folder first, so that saved evidence is not overwritten.

| Topic | Limitations | Remaining work | Reproduce |
|---|---|---|---|
| T01 | Assumed workload. No writes ranked on the shared data. API code has changed since | – | `database/experiments/t01-t05/run-all.sh`<br>**Shared**, with approval: [commands](RELEASE-50M.md#after-measurement) |
| T02 | The shared server was slower in the second run, so rows read and plans are firmer than times. Index sizes and write cost not measured there | Schedule the daily refresh. Administrator analytics needs further optimization: [020](evidence/full-scale-migration-020/README.md) alone does not reach the target | The same. Full scale: [measurement guide](../../../database/experiments/final-performance/README.md) |
| T03 | ERD and DDL are reconstructed from deployment records and [verified on the live server](../../../database/schema/README.md#live-verification), except triggers, routines and scheduled events, which the account cannot see | – | Schema: `node database/schema/tools/build.mjs --check`<br>Data: `python3 database/completion/lab.py rehearse --lab "$HOME/db102-one-million"` |
| T04 | Power loss not tested. The shared server flushes its log once per second | Owner's decision on that setting | `node database/experiments/t01-t05/t04.mjs acid`<br>`node database/experiments/t01-t05/t04.mjs crash` |
| T05 | At most 16 clients. 5 deadlocks remained in the mixed load, all retried. 017 not measured on the shared server | – | `node database/experiments/t01-t05/t05.mjs races`<br>`node database/experiments/t01-t05/t05.mjs deadlocks` |
| T06 partitioning | Not used by the application | Ask the instructor whether a lab copy is enough | `python3 database/completion/lab.py partition --lab "$HOME/db102-one-million"` |
| T06 sharding | One laptop, generated read-only data that fits in memory. Restart after an outage is manual; no replica or failover. No checkout across shards. Shared 50M data untouched; not deployed | – | [Offline tests](../sharding/README.md#offline-review); live, in private containers: [equivalence and outage](../sharding/isolated-lab.md#reproduce), [benchmark](../sharding/fair-benchmark.md#reproduce) |
| T07 | The restored backup was recorded before 017, reduced 016 and 018. The scheduled run at 02:00 was not observed separately. Point-in-time recovery was shown on the small private dataset only. Off-site storage is not set up and the removal of old backups is untested, so the proposed recovery targets are not proven for the shared server | Operational: set up off-site copies of backups and binary logs; test the removal of old backups | `python3 database/completion/lab.py rehearse --records 5000 --lab "$HOME/db102-recovery"`<br>`python3 database/completion/lab.py recovery --lab "$HOME/db102-recovery"` |
| T08 | Failover is planned and manual; there is no automatic failover. Replication is asynchronous, so zero loss holds for this drill only. Apply times exist for 20 of 60 transactions and for none with 100 rows. The snapshot predates 017, reduced 016 and 018. The shared application was not moved to the replicated pair | – | Offline check of the records: `python3 -B database/experiments/t08/verify.py`<br>`python3 -B database/experiments/t08/verify_submission.py`<br>`python3 -B infrastructure/replication/test_g2_offline.py -v` |
| T09 | No alert was provoked on the shared server. History is lost when the API restarts | – | `python3 database/completion/lab.py monitor --lab "$HOME/db102-one-million"` |

## Marketplace requirements

| Requirement | Status | Implementation and evidence | Environment and measured result | Limitations and remaining work | Reproduce |
|---|---|---|---|---|---|
| Shopper, merchant and administrator workflows | Completed | [React site](../../../apps/web/README.md), [API](../../../apps/api/docs/final-backend-completion.md), [test record](../../frontend/TESTING.md#latest-results) | **Local:** 46 browser checks of the connected site, 115 frontend and 450 API tests passed | No payment gateway or shipping provider | `npm test --prefix apps/api`<br>`npm test --prefix apps/web`<br>`npm run test:stack --prefix apps/web` (needs Playwright) |
| Tenant isolation | Completed | API checks and composite foreign keys; [T05](T05.md#races), [DDL checks](../../../database/schema/validation.json) | **Local:** 150 of 150 cross-tenant attempts refused under load; the keys alone reject every tested row that mixes tenants | Not repeated on the shared server | `node database/experiments/t01-t05/t05.mjs races` |
| No overselling, repeatable checkout | Completed | [T04](T04.md), [T05](T05.md) | **Local:** 100 of 100 units sold, none twice; one key sent 8 times gave 1 order | The [sharding experiment](#sharding-experiment-t06) does not support checkout across shards | The same |
| About 200 stores of uneven size, 50 million records | Completed | [Dataset](FINAL-DATASET.md#what-the-dataset-contains) | **Shared:** 200 of 1,000 stores have generated orders, from 6,941 to 350,706 each; 12,000 of 12,002 products are publicly visible | Synthetic data | **Shared**, read only: `node apps/api/scripts/shared-seed.mjs verify final2026` |
| Store pages and checkout under 1 s | Completed at the API; one browser case missed | [Full-scale report](FULL-SCALE-PERFORMANCE.md), [T02](T02.md#endpoint-times), [checkout cost](evidence/t02-checkout-cost.json) | **Full-scale copy:** store and catalogue 18 of 18, checkout 11 of 11 API cases. In the browser, only the first visit of the home page on emulated mobile missed (P95 1,023.70 ms). **Shared, HTTP p95, 8 clients:** home 214 ms, store page 142 ms | Checkout and browser times were not measured on the shared database. Mobile is emulated | [Measurement guide](../../../database/experiments/final-performance/README.md) |
| Search and dashboards under 2 s | **Partial** | [T02](T02.md#shared-database-50-million-orders-and-events) | **Shared:** search p95 207 ms (HTTP, 8 clients) and event reports meet it. Admin overview and largest store miss it. **Full-scale copy:** search 12 of 12, dashboards 38 of 45 | Six administrator analytics cases and the largest store's 90-day report with 8 clients miss it. [020](evidence/full-scale-migration-020/README.md) corrected the store report on the disposable copy, not the administrator page; not deployed | [Commands](RELEASE-50M.md#after-measurement); 020: `database/experiments/advanced-report-optimization/run-all.sh` |

## Bonuses

| Bonus | Status | Implementation and evidence | Environment and measured result | Limitations and remaining work | Reproduce |
|---|---|---|---|---|---|
| Elasticsearch search | Completed | [Design](../bonus/README.md), [shared check](../bonus/evidence/shared-verification.json), [private check](../bonus/evidence/verification.json) | **Shared:** 30 of 30 checks (search and Kibana); all 12,002 products equal; MySQL took over after 1.2 s. **Local:** 43 of 43 checks; faster across the marketplace, slower inside one store | One node. Live product changes tested on the private copy only. No reproducible speed comparison on the shared server | **Shared**, read only: `MATJARI_SEARCH=1 bash apps/api/scripts/run-shared.sh read`, then `node database/experiments/search-bonus/verify-shared.mjs` |
| Kibana dashboards | Completed | [Three dashboards](../bonus/README.md#dashboards), [screenshots](../bonus/screenshots) | **Shared:** 13, 13 and 16 panels without an error; 40,000,000 events and all 2,530 daily counts equal MySQL | Search and system data start when the API starts. Local viewer login only | The same |
| Daily order totals (020) | Optional proposal, not deployed | [Report](evidence/advanced-report-optimization/README.md), [procedure](../../../database/releases/advanced-report-optimization/DEPLOYMENT.md) | **Isolated,** 3.3 million orders, 8 clients, HTTP median: overview 7.8 s to 0.24 s, largest store 1.5 s to 0.03 s. **Full-scale copy,** separate [comparison](evidence/full-scale-migration-020/README.md): dashboards from 37 to 39 of 45 cases, checkout 11 of 11 with 020, 13,772 orders verified | Write overhead at full scale not quantified. Effect on the shared data unknown. A deployment needs an approved trigger account | `database/experiments/advanced-report-optimization/run-all.sh` |

## Missing or weak evidence

| Gap | Consequence |
|---|---|
| `after-run.log`, called the complete log in the [release record](evidence/final-50m/release/README.md), is not archived in the repository | It is **not** cited as evidence here. The archived files beside it are: `apply.txt`, `derived.txt`, `status-after.txt`, `schema-after.json` and the measurement files |
| The `orders` size recorded [after the release](evidence/final-50m/release/schema-after.json) is identical to the one [before](evidence/final-50m/before/server-state.json) | Probably a cached value. It says nothing about the size of the new indexes |
| The search times observed on the shared server ([bonus](../bonus/README.md#speed)) have no archived raw data | Informal observation, not reproducible evidence. The archived benchmark ran on a private copy |
| Part of the sharding gain with 8 clients [has no identified cause](../sharding/fair-benchmark.md#interpretation) | It may reflect avoidable contention in the single server. It is **not** cited as a general benefit of sharding |
| Triggers, routines and scheduled events of the shared server were [not visible](../../../database/schema/README.md#live-verification) to the account used for the schema comparison | Their absence is assumed, not verified. All other parts of the schema are verified on the server |
| Off-site backup storage, retention expiry and a schedule for the daily refresh have no recorded result | These remain operational limitations |
| The [evaluation of 020](evidence/full-scale-migration-020/README.md) has no checkout run without 020 on identical data | The write overhead at full scale is unknown |
| [T08](../t08/T08_FINAL_REPORT.md#batch-e) has apply times for 20 of 60 workload transactions | No relation between transaction size and lag can be derived |
| Final report and video | Not in the repository. The [contribution record](../../../CONTRIBUTIONS.md) is available |

## Sharding experiment (T06)

Sharding places whole tenants on different servers. [Partitioning](../database-completion/README.md#t06-design-choice-and-proof) splits one table inside one server. They are separate contributions, and neither is used by the application.

| Check | Result | Evidence |
|---|---|---|
| Query equivalence | 34 of 34 cases on a single server and on two shards; no wrong routes or partial results | [Record](../sharding/evidence/s7a-equivalence.json) |
| Real outage and recovery | 3 clean stops and 3 kills of one shard. In each, 6 even-tenant cases still matched, and 14 odd-tenant and 14 global cases failed explicitly. After the restart, every stored row and all 34 cases were verified | [Record](../sharding/evidence/s7c-outage.json) |
| Fair benchmark | 44,640 calls on 8,785 logical rows and 11,904 on 1,481,176: 56,544 in total, none wrong or dropped | [Small](../sharding/evidence/s8-smoke.json), [scaled](../sharding/evidence/s8-scaled.json) |
| Offline tests | 219 of 219: 177 Python, 42 Node.js. They also check the benchmark's raw files and recompute its ratios | [Commands](../sharding/README.md#offline-review) |

**Benchmark, shards compared with one server.** Both arms had the same total CPU and memory, the same driver and the same checks. Median of same-round ratios with 1 / 4 / 8 clients. Latency below 1 and throughput above 1 favor shards:

| Queries | Data | Median latency | Throughput |
|---|---|---|---|
| One tenant | Small | 1.02 / 1.01 / 1.00 | 0.99 / 0.99 / 0.99 |
| One tenant | Scaled | 1.01 / 1.02 / 0.81 | 1.00 / **0.85** / 1.41 |
| Across shards | Small | **1.62 / 1.75 / 1.69** | **0.69 / 0.68 / 0.67** |
| Across shards | Scaled | 0.60 / **1.09** / 0.76 | 2.00 / 1.05 / 1.36 |
| Mixed | Small | **1.04 / 1.07 / 1.12** | **0.86 / 0.87 / 0.82** |
| Mixed | Scaled | **1.04 / 2.05** / 0.93 | 1.65 / **0.89** / 1.75 |

Bold values are unfavorable to sharding. Small queries across shards mainly pay for verifying a second server. Large reports can gain because both servers scan at the same time, but with 4 clients the smaller servers reached their CPU limits. The number of rounds is small (6 and 4), so the ratios show consistency, not statistical significance. All [limitations](../sharding/fair-benchmark.md#limitations) apply; nothing here predicts the shared 50M database.

An [earlier benchmark](../sharding/isolated-lab.md#s7b-benchmark-results) found shards 5.7 to 9.7 times slower overall. It is valid as recorded, but its two arms did different amounts of checking.
