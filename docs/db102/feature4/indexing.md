# Feature 4 DB102 T02 indexing pilot

This procedure measures index trade-offs on a disposable MySQL instance.
No T02 measurements are claimed here. The [T01 evidence](evidence/query-pilot-13cd4073-029d-45e7-827b-558bf84c926a.json)
defines the workload and correctness checks. Compare timings with the fresh B0
in the same report. The historical run provides context only.

| Run | Additional index in column order | Reason to test |
| --- | --- | --- |
| B0 | None | Original 50 declared indexes |
| B1 | events(event_time, event_type) | Q1 used non-covering short ranges and scanned 10,000 events for 90 days |
| B2 | orders(placed_at, status, currency, total_amount) | Q4 and Q5 each scanned 5,000 orders for June |
| B3 | customers(created_at) | Q3 scanned 1,000 customers and estimated 111 matches for 505 actual |
| B4 | events(event_type, event_time) | Test grouping order for Q1 full history against the time-first alternative |

## Offline checks

From the repository root, run the offline suites with existing dependencies.

```bash
node --test --test-isolation=none database/tests/feature4-{data,bulk,queries,indexes}.test.mjs
node database/experiments/feature4-environment.mjs --test-parser
node --check database/experiments/feature4-indexes.mjs
git diff --check
```

## Separately approved execution

Use an idle Linux or WSL machine as a non-root user with the [T01 prerequisites](query-processing.md).
Record host specifications and the Git revision alongside the report.

```bash
node database/experiments/feature4-environment.mjs --index-pilot
```

The command accepts no other arguments. Each run starts a new server with
a private data directory and Unix socket. Networking, MySQL X, LOCAL INFILE
and server file imports are disabled. The [environment](environment.md)
checks server paths, schema identity, empty tables, constraints and declared
indexes before the pilot runs. The only target is matjari_feature4_bench.
The runner checks the complete B0 inventory, including implicit foreign-key
indexes, against every fresh instance before applying one fixed candidate.
It verifies the exact index addition before loading. No index is dropped.
The next instance starts only after successful shutdown and workspace removal.

The [T03 limits](bulk-loading.md) apply across the sequence. Require at least
2 GiB free under /tmp before each load, at most 100 MiB input, 60 seconds for
generation, 120 seconds per load and 600 seconds overall. Cleanup can extend
past the deadline. On failure, inspect retained diagnostics using the
environment recovery guide. A partial run cannot establish a comparison.

## Measurements and interpretation

1. Generate the seed-42 dataset once. Verify the 19,060 records against
   T03 and T01 manifests. Check T01 settings including the server build.
   Record empty-table index creation time separately from loading.
2. Reuse the 500-row parameterized INSERT path. Record a single committed
   load per configuration, including input decoding, batches and commits.
   Compare both affected-table and overall elapsed time and throughput.
   Verify counts, relationships, aggregates and generated-column hashes.
   Refresh statistics and capture allocated DATA_LENGTH and INDEX_LENGTH
   for each loaded table. Differences are table-level allocation estimates.
   Page allocation and statistics noise can obscure small index costs.
3. Run all 12 [T01 variants](query-processing.md) in their original order
   with one warm-up and ten measured reads each. Check bindings, result
   counts and hashes against T01 and every result against generated expectations.
   Retain both EXPLAIN formats separately, access paths, raw latency samples,
   statistics and Performance Schema deltas. Missing counters remain unavailable.
4. After reads, update IDs 1–500 for event types and order statuses and
   1–100 for customer creation timestamps in **every** configuration.
   These synthetic key changes measure maintenance costs. Each statement
   gets one warm-up and ten samples in separate rolled-back transactions.
   Time only the prepared UPDATE call. Require actual changed counts and zero
   warnings. Recheck all table counts and generated-column hashes after rollback.
5. After cleanup, inspect the unique index-pilot-<uuid>.json in the evidence
   directory. Require five successful runs and four comparisons. Each
   comparison uses the candidate's affected table for write and storage deltas.
   Signed change is 100 × (candidate − B0) / B0. Read improvement reverses
   that sign. Speedup is B0 median divided by candidate median. Undefined
   ratios are null. Inspect the selected keys even when timings improve.

Repeat complete runs for small or inconsistent differences. Fixed ordering,
cache effects and single-load variance can influence results. Warm SQL client
latency excludes HTTP and authentication. This pilot cannot establish API
latency compliance or behavior at production scale.
