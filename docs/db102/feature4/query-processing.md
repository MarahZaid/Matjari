# Feature 4 DB102 T01 • Query processing pilot

## Scope and prerequisites

This is an execution plan for a baseline experiment. No T01 results are
claimed here. Use the [disposable environment](environment.md) on Linux or
WSL as a non-root user with MySQL 8.0.46, Node.js and the existing API
dependencies. Run on an idle machine. Record host specifications and the
Git revision alongside the evidence.

The [runner](../../../database/experiments/feature4-environment.mjs) creates
a fresh network-disabled instance with a private socket and the fixed
`matjari_feature4_bench` schema. It checks the migration fingerprint, empty
tables, InnoDB, foreign keys, checks, indexes and Performance Schema.
The original 17 tables and 50 declared indexes remain unchanged. Both
server-side and local file imports are disabled in query mode.

## Offline checks

From the repository root, these commands do not start MySQL.

```bash
node --test --test-isolation=none database/tests/feature4-data.test.mjs database/tests/feature4-bulk.test.mjs database/tests/feature4-queries.test.mjs
node database/experiments/feature4-environment.mjs --test-parser
node --check database/experiments/feature4-environment.mjs
node --check database/experiments/feature4-bulk.mjs
node --check database/experiments/feature4-queries.mjs
node --check database/tests/feature4-queries.test.mjs
git diff --check
```

The [query tests](../../../database/tests/feature4-queries.test.mjs) capture
the SQL and bound values emitted by the real GET handlers using a stub
adapter. They compare all 12 variants after whitespace normalization. Mock
session tests verify measurement sequencing and failure handling. These
tests provide no timing or execution plan evidence for MySQL.

## Separately approved run

```bash
node database/experiments/feature4-environment.mjs --query-pilot
```

No targets, paths, SQL or size overrides are accepted. The runner reuses the
[T03 preparation and INSERT path](bulk-loading.md) once. It generates one
canonical dataset with seed 42, 19,060 records and 500-row batches. Before
loading it compares the schema digest, configuration and all seven input
manifests with [the committed T03 evidence](evidence/bulk-pilot-fe358945-c8cc-42af-b137-3af4b2fd4f65.json).
The input directory is only used by Node in this mode. The loader verifies
counts, relationships, aggregates and read-back hashes, then refreshes table
statistics. Startup, committed loading and statistics refresh precede the
read-only measurement transaction.

The T03 limits apply including 2 GiB free under /tmp before loading,
100 MiB maximum TSV data, 60 seconds for generation, 120 seconds for loading
and 10 minutes overall. Cleanup can extend beyond the deadline. On failure,
follow the environment recovery guidance. No successful report should be
inferred from partial console output.

## Workload

[Analytics](../../../apps/api/src/analytics.js) supplies Q1–Q5 and
[Customers](../../../apps/api/src/customers.js) supplies Q6–Q7. The
[measurement module](../../../database/experiments/feature4-queries.mjs)
uses only fixed SELECT statements and bound string parameters.

| Shape | Variants | Predicates and ordering |
| --- | ---: | --- |
| Q1 events by type | 4 | 7, 30, 90 days on event_time and an unfiltered full history. Group and order by event_type |
| Q2 daily activity | 3 | Same three bounded windows. Group by formatted event date and order ascending |
| Q3 customer count | 1 | January 1–15, 2026 on created_at |
| Q4 order counts | 1 | June 2026 on placed_at. Group and order by status in MySQL ENUM order |
| Q5 sales | 1 | June 2026 on placed_at. Exclude cancelled orders. Sum exact amounts as decimal strings by currency, ordered by currency |
| Q6 profile | 1 | User ID 42 with the original LEFT JOIN to customers |
| Q7 addresses | 1 | User ID 42 with the ownership join, default first then descending address ID |

All event windows end on June 30, 2026. Their inclusive starts are June 24,
June 1 and April 2. Fixed dates target the generated population. Customers
register in January and orders and events occur later. The overview statements
are measured individually, so Q3 intentionally uses different parameters
from Q4 and Q5. A synthetic user ID replaces the authenticated request ID.
All date predicates retain the inclusive lower bound and exclusive next-day
upper bound. Stored calendar values are used without timezone conversion.

Expected results are accumulated during generation. Dates are compared as
calendar strings. Non-cancelled sales are recomputed from subtotal plus
shipping using integer cents. Customer lookups follow the user-to-customer
relationship. The oracle compares every selected field in result order,
including nullable fields. BIGINT counts are normalized to numbers at this
pilot scale. IDs retain the API driver's string representation. Q2 checks
only days actually returned by MySQL. JavaScript gap filling and overview
total calculation are outside the SQL workload.

## Timing and Performance Schema

For each variant the runner uses one warm-up and ten sequential measured
mysql2 prepared executions on the same connection. Every result must match
the independent expectation. A monotonic timer covers only the awaited SQL
call, including socket delivery and decoding. Assertions, Performance Schema
queries, plans, HTTP, authentication and frontend rendering are outside
those samples. These are warm SQL client latencies, not API response times.

Immediately around the ten reads, the runner snapshots the exact prepared
statement for the connection and SQL text, plus table/index read counters.
This separates variants that share a statement digest. It records consumer
and instrument settings without resetting counters or changing instrumentation.
Statement metrics include executions, timer, examined and sent rows, sorts,
temporary tables and scan indicators. Index read counters cover the isolated
server and are not session-local. A null index name indicates the table-level
bucket. Counter differences are decimal integer strings and timer units are
picoseconds. Inaccessible instruments, missing rows, changed identities,
reset counters and unexpected sample counts are reported as unavailable.
A missing metric is not evidence of zero cost.

After the snapshots, EXPLAIN ANALYZE executes a separate read and records
its full tree, including iterator estimates, actual times, rows and loops
where MySQL provides them. EXPLAIN FORMAT=JSON captures the optimizer plan
separately. For these two diagnostics mysql2 quotes the same fixed parameter
values using its text protocol. The ordinary calls use server-side prepared
statements. Parameter typing can affect plan choice. Treat iterator times
and optimizer costs separately from client timings. Inspect the raw plans
when an iterator lacks estimates or an access summary is incomplete.

## Evidence and reuse for T02

A successful run rolls back the read-only transaction, stops the owned
server, removes the private workspace and inputs, and writes a unique
`docs/db102/feature4/evidence/query-pilot-<uuid>.json`. The T03 report remains
unchanged. Check the process exit status and all 12 variants.

- The top-level report records the environment, seed, limits, input manifest,
  loader checks and cleanup. The INSERT setup metrics are separate from T01.
- `baseline` records the source reference, workload fingerprint, instrumentation
  settings and variants. Each variant includes SQL, parameters, result count
  and hash, ten raw samples, min, median, max and mean in milliseconds,
  Performance Schema availability and deltas, complete plans and an estimated
  access summary.
- For T02, repeat the unchanged baseline under matching conditions before
  comparing one candidate index at a time. Match the input and workload hashes,
  parameters, MySQL settings, sample order and result hashes. Compare measured
  latency, access methods and rows examined. Account for cache state, index
  storage and maintenance costs separately. Small pilot results cannot establish
  behavior at team-wide scale.
