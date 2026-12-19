# Feature 4 DB102 T03 • Bulk loading pilot

## Scope

Compare one parameterized multi-row INSERT run with one server-side LOAD DATA
INFILE run. This pilot measures a small fixed dataset. No performance results
are claimed until a disposable run completes successfully.

| Table | Rows |
| --- | ---: |
| tenants | 10 |
| stores | 50 |
| users | 1,000 |
| customers | 1,000 |
| customer_addresses | 2,000 |
| orders | 5,000 |
| events | 10,000 |
| **Total** | **19,060** |

## Offline checks

From the repository root, these checks require Node.js only.

```bash
node --test --test-isolation=none database/tests/feature4-data.test.mjs database/tests/feature4-bulk.test.mjs
node database/experiments/feature4-environment.mjs --test-parser
node --check database/experiments/feature4-environment.mjs
node --check database/experiments/feature4-bulk.mjs
node --check database/tests/feature4-bulk.test.mjs
git diff --check
```

The tests exercise the generator, serialization, fragmented stream reads,
digest validation, query templates, input restrictions and resource limits.
They do not measure MySQL or start the disposable runner's database modes.

## Separately approved execution

Use the [environment prerequisites](environment.md) on Linux or WSL as a
non-root user, with at least 2 GiB free in the temporary filesystem **after**
server initialization. Leave extra room for MySQL data, logs and temporary
files. Use an idle machine and record the host specifications and Git revision
with the report. The following is the only command for the real pilot.

```bash
node database/experiments/feature4-environment.mjs --bulk-pilot
```

This mode is the sole exception to the ordinary runner's server-side import
restriction. No host, socket, user, import directory, row count or output
override is accepted. The script uses the private socket and fixed schema
`matjari_feature4_bench` on each child. It never loads application credentials.
The system MySQL service is unnecessary.

## Reproduction method

1. Generate one set of seven UTF-8 TSV files using [the existing generator](data-generation.md),
   seed 42 and batches of 500. The runner supplies the same reviewed field
   lists used for the small correctness test. Files have no header, a tab
   delimiter, LF record endings and backslash escapes. SQL NULL uses `\N`;
   literal backslashes are escaped first by the single-pass encoder.
2. Verify byte lengths and SHA-256 digests before and after each method.
   The files remain read-only in the same private directory throughout.
   The runner checks ownership, paths, file types and link counts.
3. Start a fresh disposable instance for each method, sequentially. Verify
   the pinned migration, 17 empty InnoDB tables, indexes, foreign keys and
   enforced checks. Use the same 128 MiB buffer pool configuration and compare
   reported server settings, including SQL mode, isolation and durability.
   Both servers restrict secure_file_priv to the generated directory. TCP,
   X Protocol and LOCAL INFILE remain disabled. Do not enable imports globally
   if the server rejects this setup.
4. Insert first using a streaming TSV decoder and bound placeholders, up to
   500 rows per statement. Then use one server-side LOAD DATA INFILE statement
   per file on the second server. Both methods use the same table order and
   one committed transaction per populated table. Load warnings, unexpected
   affected row counts and SQL errors fail the run. No indexes or constraints
   are disabled. Neither method falls back to the other.
5. Check exact counts across all 17 tables. Verify ownership, tenant/store
   pairs, cross-tenant shopping, one default address per customer, currency,
   totals, timestamps, event groups, order statuses and non-cancelled sales.
   Canonically encode the generated columns read back in primary key order,
   500 rows at a time. Their SHA-256 digests must match the input files.
6. Refresh table statistics after loading. Collect allocated data and index
   bytes from information_schema with session statistics expiry set to zero.
   Stop and remove the first instance before starting the second. Confirm
   both cleanups and remove the seven temporary input files before publishing
   evidence.

## Measurements

A successful run writes a unique `docs/db102/feature4/evidence/bulk-pilot-<uuid>.json`.
Use the printed path. The runner refuses to overwrite an existing report.
The JSON contains the seed, limits, migration digest, runtime versions,
generation time, file manifest, expected aggregates, settings, free space,
per-table timings, statement and warning counts, throughput, exact counts,
read-back digests, integrity results, storage and cleanup confirmations.
Sales expectations are integer cents serialized as strings.

- Generation time includes row creation, encoding, checksum calculation,
  writing and closing files, and building expected aggregates.
- Loading time includes TSV consumption, parsing, statement preparation,
  transmission, execution and commits. It excludes server startup, schema
  setup, generation, checksum verification, read-back and statistics refresh.
- Rows per second equal verified rows divided by elapsed seconds. The speedup
  ratio is INSERT time divided by INFILE time. A value above one means the
  server-side import finished sooner.
- Bytes per row use allocated data plus secondary index bytes divided by the
  exact count. InnoDB allocation varies with page fill and statistics. These
  figures exclude logs, temporary storage, backups and replication.

## Limits and recovery

The fixed pilot allows 19,060 records and at most 100 MiB of TSV input in
total. Free space is checked before generation, before each server and before
each load. The time budgets are 60 seconds for generation, 120 seconds per
load and 10 minutes overall. Generation and startup check deadlines between
operations. Timers also guard live database work. Cleanup can extend beyond
the deadline. Free-space checks are snapshots and do not reserve storage.

A failed table is rolled back when the connection is usable. Earlier commits
exist only in the disposable instance, which is stopped on exit. An interrupted
or failed run is not a valid comparison. If the process is killed abruptly or
resource identity checks fail, follow the [recovery guidance](environment.md)
and inspect only the exact printed private workspaces. Never substitute a
system service command or remove an unverified directory.

Run order is fixed. Reading the checksums warms the OS file cache. This is a
single paired observation, not a cold-disk benchmark or evidence of capacity
at one million or fifty million rows.
