# Evidence matrix

**State: 29 December 2026, `main` at `935582a` (after PR #27).** The requirements follow the topics T01 to T09 and the objectives in the [project README](../../../README.md#objectives); the instructor's brief itself is not in this repository.

Every result belongs to one environment. **Never compare times across environments.**

| Label | Environment |
|---|---|
| **Shared** | `matjari_shared`: 10 million orders, 40 million events, reached over the network. Measurements only read. Schema: 001–003, 005–011, 017, reduced 016, 018 ([ledger](../../../database/migration-ledger.md)) |
| **Local** | Private servers with invented data, up to 16 million rows. Historical experiments, partly with migrations that were never deployed |
| **Isolated** | Private servers. Not deployed: 020, event partitioning, and sharding in [PR #26](https://github.com/MarahZaid/Matjari/pull/26) |

## Summary

| Category | Meaning | Items |
|---|---|---|
| **Completed requirement** | Implemented, executed and recorded. The environment is named in each row | T01, T02 (with two missed targets), T04, T05, T09; workflows, tenant isolation, no overselling, dataset size; Elasticsearch and Kibana |
| **Partly completed requirement** | A required part is missing | T03 (final ERD and DDL), T07 (first unattended backup execution verification), response-time targets |
| **Isolated experiment** | Shown on private servers, not used by the application | T06 event partitioning; T06 tenant-based sharding, in review and not merged |
| **Optional proposal** | Tested on private servers, not deployed, not required | 020; the original 016 and 019 |
| **Not evidenced** | Nothing recorded in this repository | T08, optional |

## Course topics: results

| Topic | Status | Implementation | Environment and measured result | Evidence |
|---|---|---|---|---|
| **T01** Query processing | Completed | Ranking of the ten most expensive queries, plans, root causes | **Local:** ten queries are 94.6% of statement time. **Shared:** four admin queries are 93.9%; statement time fell by 89 to 91% after the release | [T01](T01.md), [before](evidence/final-50m/t01-before/README.md), [after](evidence/final-50m/t01-after) |
| **T02** Optimization | Completed, **two targets missed** | 017, reduced 016, 018, query changes | **Shared, SQL medians:** event reports from 3.2 and 17.2 s to under 20 ms; admin overview still 4.7 s and largest store 2.3 s (1 client), 13.5 and 5.0 s (8 clients). 48 of 48 answers unchanged | [T02](T02.md), [comparison](evidence/final-50m/comparison.md), [release](evidence/final-50m/release/README.md) |
| **T03** Schema and data | Partial | Shared schema with composite tenant keys; skewed, resumable loader | **Shared:** 50,000,000 generated orders and events, 0 violations in the loader's checks, 16,320 s of database time. **Local:** 14 of 14 forbidden statements rejected | [Dataset](FINAL-DATASET.md#what-the-dataset-contains), [check](../database-completion/evidence/shared-full-verification.json), [schema](../../../database/schema/README.md), [ADR](../ADR-shared-schema.md) |
| **T04** Transactions | Completed (local) | One transaction per action, fixed lock order, idempotency keys | **Local:** 126 injected failures left no trace; 0 confirmed orders lost in 3 server kills; 2 anomalies reproduced | [T04](T04.md), [ACID](evidence/t04-acid.json), [crash](evidence/t04-crash.json) |
| **T05** Concurrency | Completed (local) | Row locks, guarded updates, deadlock retry, 017 | **Local:** last 100 units never oversold in 5 rounds; deadlocks from 160 to 0 with a fixed order; 150 cross-tenant attempts refused | [T05](T05.md), [races](evidence/t05-races.json), [deadlocks](evidence/t05-deadlocks.json) |
| **T06** Partitioning | Isolated experiment | Monthly partitioned copy of events | **Isolated,** 800,000 events: only the needed partitions are read, equal results, no speedup for date ranges | [Result](../database-completion/evidence/t06-partition.json), [recommendation](../database-completion/README.md#recommendation-keep-the-projection-experimental) |
| **T06** Tenant-based horizontal sharding | Isolated experiment, **in review** | [PR #26](https://github.com/MarahZaid/Matjari/pull/26): tenants with even and odd IDs on two separate database servers | **Isolated, author-reported:** 34 of 34 queries equal to one database; 149 of 149 tests; simulated shard failure and recovery passed. **Independent offline review:** 147 of 149 passed, two environment-dependent errors ([details](#offline-review-of-pr-26)). Two private server processes on one computer, 8,785 logical rows, reads only | Only in the pull request, `docs/db102/sharding` |
| **T07** Backup and recovery | Partial | Timed dumps, point-in-time recovery | **Local,** 5,000 orders and events: both good commits recovered, 0 lost, 36.0 s. **Shared:** backup of about 1.7 GiB, gzip check passed, **restore completed; all 24 table counts matched** | [Drill](../database-completion/evidence/t07-recovery.json), [backup record](../database-completion/evidence/shared-post-load-backup.txt), [runbook](../database-completion/recovery-runbook.md) |
| **T08** Replication *(optional)* | Not evidenced | – | – | None. The replication test of 020 checks that proposal only |
| **T09** Monitoring | Completed | Live metrics, six alert rules, admin page | **Local:** lock-wait, deadlock and Redis alerts fired and cleared. **Shared:** live samples of connections, lock waits and deadlocks | [Drill](../database-completion/evidence/t09-monitor.json), [shared dashboard](../bonus/screenshots/matjari-system.png) |

## Course topics: limits, open work, reproduction

Commands run from the repository root and start their own private servers, unless marked **shared**. Set `MATJARI_DB102_EVIDENCE` to a temporary folder first, so that saved evidence is not overwritten.

| Topic | Limitations | Remaining work | Reproduce |
|---|---|---|---|
| T01 | Assumed workload. No writes ranked on the shared data. API code has changed since | – | `database/experiments/t01-t05/run-all.sh`<br>**Shared**, with approval: [commands](RELEASE-50M.md#after-measurement) |
| T02 | The shared server was slower in the second run, so rows read and plans are firmer than times. Index sizes and write cost not measured there | Decide on [020](evidence/advanced-report-optimization/README.md#recommendation); schedule the daily refresh | The same |
| T03 | ERD and DDL show 001–011 only | Generate both again for the [deployed schema](../../../database/schema/README.md#differences-from-the-deployed-schema) | `python3 database/completion/lab.py rehearse --lab "$HOME/db102-one-million"` |
| T04 | Power loss not tested. The shared server flushes its log once per second | Owner's decision on that setting | `node database/experiments/t01-t05/t04.mjs acid`<br>`node database/experiments/t01-t05/t04.mjs crash` |
| T05 | At most 16 clients. 5 deadlocks remained in the mixed load, all retried. 017 not measured on the shared server | – | `node database/experiments/t01-t05/t05.mjs races`<br>`node database/experiments/t01-t05/t05.mjs deadlocks` |
| T06 partitioning | Not used by the application | Ask the instructor whether a lab copy is enough | `python3 database/completion/lab.py partition --lab "$HOME/db102-one-million"` |
| T06 sharding | Shard failure only simulated. Two offline tests need files that not every computer has. The benchmark was tried and has no valid result. No checkout across shards. Shared 50M data untouched; not deployed | Portable rerun of the offline tests; independent review and merge; real shard outage; final benchmark | In a checkout of the pull request: "Offline review" in `docs/db102/sharding/README.md` |
| T07 | **Full restore completed and all 24 table counts matched.** [Restore evidence](../database-completion/evidence/t07-full-restore.md). The backup was recorded before 017, reduced 016 and 018 | Logical checks passed; daily cron deployed and manually tested. First unattended execution and off-site storage remain unverified. | `python3 database/completion/lab.py rehearse --records 5000 --lab "$HOME/db102-recovery"`<br>`python3 database/completion/lab.py recovery --lab "$HOME/db102-recovery"` |
| T08 | – | Provide evidence, or leave this optional topic out | – |
| T09 | No alert was provoked on the shared server. History is lost when the API restarts | – | `python3 database/completion/lab.py monitor --lab "$HOME/db102-one-million"` |

## Marketplace requirements

| Requirement | Status | Implementation and evidence | Environment and measured result | Limitations and remaining work | Reproduce |
|---|---|---|---|---|---|
| Shopper, merchant and administrator workflows | Completed | [React site](../../../apps/web/README.md), [API](../../../apps/api/docs/final-backend-completion.md), [test record](../../frontend/TESTING.md#latest-results) | **Local:** 46 browser checks of the connected site, 115 frontend and 450 API tests passed | No payment gateway or shipping provider | `npm test --prefix apps/api`<br>`npm test --prefix apps/web`<br>`npm run test:stack --prefix apps/web` (needs Playwright) |
| Tenant isolation | Completed | API checks and composite foreign keys; [T05](T05.md#races), [DDL checks](../../../database/schema/validation.json) | **Local:** 150 of 150 cross-tenant attempts refused under load | Not repeated on the shared server | `node database/experiments/t01-t05/t05.mjs races` |
| No overselling, repeatable checkout | Completed | [T04](T04.md), [T05](T05.md) | **Local:** 100 of 100 units sold, none twice; one key sent 8 times gave 1 order | Checkout across shards is not supported in PR #26 | The same |
| About 200 stores of uneven size, 50 million records | Completed | [Dataset](FINAL-DATASET.md#what-the-dataset-contains) | **Shared:** 200 of 1,000 stores have generated orders, from 6,941 to 350,706 each; 12,000 of 12,002 products are publicly visible | Synthetic data | **Shared**, read only: `node apps/api/scripts/shared-seed.mjs verify final2026` |
| Store pages and checkout under 1 s | Partial | [T02](T02.md#endpoint-times), [checkout cost](evidence/t02-checkout-cost.json) | **Shared, HTTP p95, 8 clients:** home 214 ms, store page 142 ms. **Local:** checkout p95 24.6 ms | Checkout and browser times were not measured on the shared data | `node database/experiments/t01-t05/checkout-cost.mjs`, after `load.mjs` |
| Search and dashboards under 2 s | **Partial** | [T02](T02.md#shared-database-50-million-orders-and-events) | **Shared:** search p95 207 ms (HTTP, 8 clients) and event reports meet it. Admin overview and largest store miss it | [020](evidence/advanced-report-optimization/README.md) solved both on a private server; not deployed | [Commands](RELEASE-50M.md#after-measurement); 020: `database/experiments/advanced-report-optimization/run-all.sh` |

## Bonuses

| Bonus | Status | Implementation and evidence | Environment and measured result | Limitations and remaining work | Reproduce |
|---|---|---|---|---|---|
| Elasticsearch search | Completed | [Design](../bonus/README.md), [shared check](../bonus/evidence/shared-verification.json), [private check](../bonus/evidence/verification.json) | **Shared:** 30 of 30 checks (search and Kibana); all 12,002 products equal; MySQL took over after 1.2 s. **Local:** 43 of 43 checks; faster across the marketplace, slower inside one store | One node. Live product changes tested on the private copy only. No reproducible speed comparison on the shared server | **Shared**, read only: `MATJARI_SEARCH=1 bash apps/api/scripts/run-shared.sh read`, then `node database/experiments/search-bonus/verify-shared.mjs` |
| Kibana dashboards | Completed | [Three dashboards](../bonus/README.md#dashboards), [screenshots](../bonus/screenshots) | **Shared:** 13, 13 and 16 panels without an error; 40,000,000 events and all 2,530 daily counts equal MySQL | Search and system data start when the API starts. Local viewer login only | The same |
| Daily order totals (020) | Optional proposal, not deployed | [Report](evidence/advanced-report-optimization/README.md), [procedure](../../../database/releases/advanced-report-optimization/DEPLOYMENT.md) | **Isolated,** 3.3 million orders, 8 clients, HTTP median: overview 7.8 s to 0.24 s, largest store 1.5 s to 0.03 s | Effect on the shared data unknown. Needs a rehearsal on a restored backup and an approved trigger account | `database/experiments/advanced-report-optimization/run-all.sh` |

## Missing or weak evidence

| Gap | Consequence |
|---|---|
| `after-run.log`, called the complete log in the [release record](evidence/final-50m/release/README.md), is not archived in the repository | It is **not** cited as evidence here. The archived files beside it are: `apply.txt`, `derived.txt`, `status-after.txt`, `schema-after.json` and the measurement files |
| The `orders` size recorded [after the release](evidence/final-50m/release/schema-after.json) is identical to the one [before](evidence/final-50m/before/server-state.json) | Probably a cached value. It says nothing about the size of the new indexes |
| The search times observed on the shared server ([bonus](../bonus/README.md#speed)) have no archived raw data | Informal observation, not reproducible evidence. The archived benchmark ran on a private copy |
| The results of PR #26 are author-reported. The [offline review](#offline-review-of-pr-26) has no archived log | Review observation only, not reproducible evidence. A portable rerun is pending |
| Backup schedule deployed and manually tested; unattended execution, refresh schedule and T08 reconciliation remain open in this record | These remain open |
| Final report, video and contribution table | Not in the repository |

## Offline review of PR #26

An independent review observation **without an archived log**, pending a portable rerun. The author reported 149 of 149 tests passed in the author's environment.

| Tests | Passed | Not passed |
|---|---|---|
| JavaScript | 34 of 34 | – |
| Python | 113 of 115 | `test_budget`: `FileNotFoundError`, `/sys/fs/cgroup/memory.max` was unavailable<br>`test_identity_mismatch`: `FileNotFoundError`, `/usr/sbin/mysqld` was unavailable |

Both are environment-dependent test errors: a required file was missing on the review computer. The checks in these two tests are therefore neither confirmed nor refuted by this review.
