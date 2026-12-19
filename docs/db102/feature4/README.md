# Feature 4 · DB102 evidence guide

Feature 4 covers platform customer accounts, owned addresses, admin analytics and large-data experiments. The five committed experiments demonstrate SQL behavior on **19,060 synthetic records** in isolated MySQL 8.0.46. The team-scale target and end-to-end API latency remain unverified.

Start with the [measured results](results.md), then check [submission readiness](checklist.md) and the [large-data plan](large-data-plan.md). This guide uses repository revision `d9120bf` as the evidence snapshot. Earlier methodology pages describe the planned procedures. The JSON files below contain the actual measurements.

## Experiment map

| Task | Implementation | Offline tests | Method | Committed evidence |
| --- | --- | --- | --- | --- |
| T01 Query processing | [Queries](../../../database/experiments/feature4-queries.mjs) | [Query tests](../../../database/tests/feature4-queries.test.mjs) | [Workload](query-processing.md) | [Plans and samples](evidence/query-pilot-13cd4073-029d-45e7-827b-558bf84c926a.json) |
| T02 Indexing | [Candidates](../../../database/experiments/feature4-indexes.mjs) | [Index tests](../../../database/tests/feature4-indexes.test.mjs) | [Comparison](indexing.md) | [B0–B4](evidence/index-pilot-11acdc46-9780-4c73-b2d7-54cd02d85ae2.json) |
| T03 Bulk loading | [Loader](../../../database/experiments/feature4-bulk.mjs) | [Bulk tests](../../../database/tests/feature4-bulk.test.mjs) | [Loading methods](bulk-loading.md) | [Loads and hashes](evidence/bulk-pilot-fe358945-c8cc-42af-b137-3af4b2fd4f65.json) |
| T04 Transactions | [Schedules](../../../database/experiments/feature4-transactions.mjs) | [Transaction tests](../../../database/tests/feature4-transactions.test.mjs) | [Atomicity and isolation](transactions.md) | [Session timeline](evidence/transaction-pilot-65912045-d969-4d27-bbbf-6166ef40109a.json) |
| T05 Concurrency | [Workers](../../../database/experiments/feature4-concurrency.mjs) | [Concurrency tests](../../../database/tests/feature4-concurrency.test.mjs) | [Lock schedules](concurrency.md) | [Waits and outcomes](evidence/concurrency-pilot-0f90708d-6e32-4806-ac2f-95ebbb235651.json) |

The [environment runner](../../../database/experiments/feature4-environment.mjs) owns each server. The [generator](../../../database/generators/feature4-data.mjs), [generator tests](../../../database/tests/feature4-data.test.mjs) and [generation notes](data-generation.md) explain the shared fixtures. The 449-row correctness fixture is separate from the measured pilot.

## Reproduction

Run from the repository root. Offline checks use the installed Node environment and API dependencies. These commands do not start MySQL.

```bash
node --test --test-isolation=none database/tests/feature4-*.test.mjs
node database/experiments/feature4-environment.mjs --test-parser
git diff --check
```

### Disposable runtime only

Use a non-root Linux or WSL account. The recorded versions were Node.js `v26.15.0` and MySQL `8.0.46-0ubuntu0.24.04.6`. Use a trusted `/usr/sbin/mysqld`, the existing API dependencies, writable `/tmp` with at least 2 GiB free, and memory for a 128 MiB InnoDB buffer pool plus server overhead. T02 checks the recorded server settings. T05 needs Performance Schema lock instrumentation and deadlock detection.

Run only with approval on an idle host. Record revision, CPU, RAM, disk, OS and tool versions alongside new results. Run one command at a time and stop on any failure. The commands create disposable servers and new uniquely named reports. Keep the existing evidence files in place for fingerprint checks.

```bash
node database/experiments/feature4-environment.mjs --bulk-pilot
node database/experiments/feature4-environment.mjs --query-pilot
node database/experiments/feature4-environment.mjs --index-pilot
node database/experiments/feature4-environment.mjs --transaction-pilot
node database/experiments/feature4-environment.mjs --concurrency-pilot
```

Use only the runner's private Unix socket and `matjari_feature4_bench`. Never supply shared or development credentials, point a command at an existing server, or execute migration 001 directly. The runner extracts verified table definitions, disables networking and LOCAL INFILE, and permits server-side import only from a private directory during T03.

Require an exit status of zero, the expected scenarios, matching manifests, `integrityVerified`, `serverCleanedUp` for every run and `inputCleanedUp` for the report. Compare results and plans before comparing timings. If cleanup fails, follow the [environment recovery guidance](environment.md) and retain diagnostics. Never stop an unrelated server or delete an unverified directory.
