# DB-102 course evidence

- **[Evidence matrix](final/EVIDENCE-MATRIX.md): start here.** Every requirement and bonus with its evidence, environment, result, limits and open work
- [Final evidence for T01, T02, T04 and T05](final/README.md), local and on the shared 50M database
- [Full-scale performance](final/FULL-SCALE-PERFORMANCE.md): the deployed configuration on a disposable 50M copy, 94 of 102 cases within their target. [How all performance results relate](final/PERFORMANCE.md)
- [What the 50M dataset contains](final/FINAL-DATASET.md#what-the-dataset-contains)
- [Final dataset, partitioning, recovery and monitoring](database-completion/README.md): T03, T06, T07 and T09
- [Bonus: Elasticsearch search and Kibana dashboards](bonus/README.md), verified on the [shared data](bonus/evidence/shared-verification.json)
- [Proposal 020: daily order totals](final/evidence/advanced-report-optimization/README.md), tested on private servers and [evaluated at full scale](final/evidence/full-scale-migration-020/README.md) on a disposable database, not deployed
- [T06, tenant-based sharding](sharding/README.md): completed isolated experiment on two database servers, not deployed. [Results and limits](sharding/delivery.md), [real outage](sharding/isolated-lab.md#s7c-outage-and-recovery), [fair benchmark](sharding/fair-benchmark.md)
- [T08, replication and high availability](t08/T08_FINAL_REPORT.md): completed isolated experiment between two computers with manual failover and failback, not deployed. [Local experiments](t08/README.md), [failover record](t08/evidence/batch-f-live.md)

**The documents below record earlier phases**, mainly multi-tenancy, administration, products and inventory. Where they differ from the ones above, the ones above are current.

- [Requirement checklist and exclusions](checklist.md)
- [Measured queries, loading and cold reads](results.md) with [raw MySQL evidence](evidence/run.json)
- [Shared-schema ADR](ADR-shared-schema.md)
- [Index inventory, costs and redundancy](indexing.md)
- [Transaction matrix and durability](transactions.md)
- [Concurrency diagnosis runbook](concurrency-runbook.md)
- [Final authorization race review and real-API evidence](authorization-review.md)
- [P2.4 local product schema results and reproduction](product-schema-tests.md)
- [Shared Products & Inventory manual deployment evidence and proposed API smoke](product-schema-deployment.md) with the [005–010 migration ledger](../../database/migration-ledger.md)
- [P3.6 product category testing and evidence](product-category-tests.md)
- [Products and inventory course checklist](products-inventory-checklist.md)
- [P4.1 products backend and mocked verification](product-backend.md)
- [P4.2 product media backend and verification](product-media-backend.md)
- [P4.3 final products and media integration evidence](products-media-integration.md)
- [P5 inventory adjustments, persisted replay, and real-MySQL verification plan](inventory-plan.md)
- [P5.2 local deployment, integration evidence, and closure](inventory-integration.md)
- [P6 public catalogue local closure, MySQL results, and runbook](public-catalogue.md) with [original P6.3 evidence](evidence/p63-c56937ca8f3f4e0fade0683519c3ccb2.json)
- [P7 products and inventory frontend integration and local walkthrough results](frontend-products-integration.md#p74-manual-results-and-local-closure)
- [P8 local search closure, browser and Kibana evidence, and operator runbook](product-search.md)
- [P9–P10 catalogue benchmark report, evidence and reproduction](catalogue-benchmark.md)
- [Products & Inventory academic experiment index and P11–P12 results](transactions-concurrency-experiments.md)
- [P13.2 shared-schema backup restore rehearsal and operator instructions](shared-products-rehearsal.md)
- [Shared laptop runtime preparation, grants and operator runbook](shared-runtime.md)
- [Final shared Products & Inventory acceptance and release checks](shared-products-acceptance.md)

## Reproduce safely

From the repository root, with local MySQL 8.4 server/client programs and API dependencies installed:

```sh
node database/experiments/run-db102.mjs
npm test --prefix apps/api
python3 -m unittest discover -s database/tests
```

The experiment creates a random temporary data directory, initializes its own MySQL server with networking disabled, uses its private Unix socket and fixed `db102_disposable` schema, and deletes the directory on normal completion or error. It does not read `.env`, accept a host/socket/database, or connect to an existing server. It strips the original migration's `CREATE DATABASE`/`USE matjari_shared` directives before applying the DDL to its own schema; migrations 002–003 are applied to that schema. It creates synthetic test data only, starts a loopback test API, restarts its own MySQL for cold-buffer-pool measurements and kills that child process once for crash recovery. Console stack traces for the deliberately injected audit failures are expected. It overwrites `docs/db102/evidence/run.json` by default; an optional first argument chooses a different evidence file path. A sandbox may require permission for local sockets. An interrupted process can leave a temporary directory or child process; inspect ownership and paths before cleanup. It never uses the older generator's `matjari_bench` SQL or the developer's `~/matjari_seed` files.

The query workload is a small deterministic synthetic demonstration, not a production capacity test. Rates are client wall-clock; plan times are server iterator timings; exact counts, cache state, MySQL statistics, host load and disk characteristics affect results. Details and caveats accompany the measurements.

For only the focused authorization review, run `node database/experiments/review-store-authorization.mjs`. It separately creates and cleans up a private socket-only server and `db102_review_disposable` schema; it does not run the benchmark, crash-recovery experiment or proposed index migration. It writes `evidence/review-concurrency.json`. A logged injected audit failure is expected.
## Orders, Transactions and Concurrency

- [Orders and Transactions — T04/T05](orders-transactions.md)
- [Deadlock Diagnostics Runbook](deadlock-runbook.md)

The feature includes atomic checkout, inventory consistency,
order lifecycle management, Redis integration, isolation
experiments, concurrency benchmarks and crash recovery.