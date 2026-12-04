# DB-102: multi-tenancy and administration

- [Requirement checklist and exclusions](checklist.md)
- [Measured queries, loading and cold reads](results.md) with [raw MySQL evidence](evidence/run.json)
- [Shared-schema ADR](ADR-shared-schema.md)
- [Index inventory, costs and redundancy](indexing.md)
- [Transaction matrix and durability](transactions.md)
- [Concurrency diagnosis runbook](concurrency-runbook.md)
- [Final authorization race review and real-API evidence](authorization-review.md)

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
