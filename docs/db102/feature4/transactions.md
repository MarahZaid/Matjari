# Feature 4 DB102 T04 transaction pilot

This is an experiment procedure. The expected observations below require a
separately approved MySQL run. Offline simulations cannot confirm InnoDB behavior.

## Scope

The [customer handlers](../../../apps/api/src/customers.js) issue separate
pool calls. T04 combines their phone upsert and ownership-scoped label edit
on one dedicated connection to demonstrate a transaction boundary. It uses
the unmodified Q7 address-list SELECT for consistent reads. The observation
query joins customers and customer_addresses in one statement so both phone
and label are inspected in the same snapshot. This experiment does not
change API transactions or exercise HTTP authorization.

## Offline checks

From the repository root with the existing Node environment and dependencies,
run the following commands.

```bash
node --test --test-isolation=none database/tests/feature4-{data,bulk,queries,indexes,transactions}.test.mjs
node database/experiments/feature4-environment.mjs --test-parser
node --check database/experiments/feature4-transactions.mjs
git diff --check
```

## Separately approved runtime

Use the [environment prerequisites](environment.md) as a non-root user on
Linux or WSL with MySQL 8.0.46. Record the Git revision and machine details.

```bash
node database/experiments/feature4-environment.mjs --transaction-pilot
```

The mode accepts no other arguments. Use a fresh private instance with the
original indexes and only matjari_feature4_bench. Networking, MySQL X,
server file imports and LOCAL INFILE stay disabled. The [T03 loader](bulk-loading.md)
checks the seed-42 manifests and loads 19,060 rows with 500-row INSERT batches.
Its input, disk and runtime limits remain in effect, including the ten-minute
overall deadline. Both sessions must report the owned socket, data directory,
PID file, database, matching server UUID, distinct connection IDs, enabled
foreign keys, autocommit and initial REPEATABLE READ isolation.

Each scenario validates the original snapshot in both sessions. Users and
customers 42 and 43 have matching IDs, SQL NULL phones, default addresses
42 and 43, and additional addresses 1042 and 1043. Labels are Address followed
by a space and the numeric address ID. Every snapshot checks the control
customer and both control addresses against their original values.

## Deterministic schedules

Each step awaits the previous database reply. There are no coordination sleeps.
Statement deadlines are five seconds, bounded by the earliest active transaction
deadline of 15 seconds. The InnoDB lock wait timeout is three seconds.

| Scenario | Session order | Required observation |
| --- | --- | --- |
| Atomic rollback | A begins and upserts phone. B reads. A attempts to edit 1043 as user 42. Both read. A explicitly rolls back. B reads again. | The changed duplicate-key upsert affects two rows by MySQL reporting convention. The foreign address edit affects zero. Only A sees its pending phone. B always sees the original pair. |
| Atomic commit | Repeat with owned address 1042. A commits after both pending changes are checked. B reads again. | The edit affects one row. B sees neither change before commit and both together afterward. |
| READ COMMITTED | A sets and verifies isolation, begins and reads Q7. B begins, updates label 1042 and commits. A repeats Q7, commits, then reads in a fresh transaction. | A sees the original label, then the changed label twice. |
| REPEATABLE READ | Repeat the same sequence with a new reader transaction after restoring the fixtures. | A sees the original label twice, then the changed label in the fresh transaction. |

A zero-row ownership mismatch requires explicit rollback. Ordinary Q7 reads
establish the reader snapshot without acquiring explicit row locks. The
writer's commit is acknowledged before the second read in each schedule.

## Restoration and evidence

After each scenario the runner rolls back outstanding work and inspects
committed state, including after an ambiguous commit response. If needed,
a separate transaction restores the original phone using bound SQL NULL
and the original label. It checks the complete joined rows before commit
and rechecks them on both sessions afterward. This explicit phone check
covers a field absent from the generated TSV. The harness verifies all
table counts, data invariants and generated field hashes again at the end.
The upsert can advance an internal AUTO_INCREMENT counter even on rollback.
The restoration checks cover row contents and ownership, not sequence counters.

A timeout destroys the stalled connection. Surviving sessions attempt rollback
and restoration. Any scenario or cleanup failure aborts the run. If no usable
session remains, restoration cannot be confirmed. The environment closes both
connections, stops only its owned child and verifies workspace cleanup. Follow
the environment recovery instructions if diagnostics are retained.

After a successful exit, inspect the new `evidence/transaction-pilot-<uuid>.json`.
Check `runs[0].transactions` for both connection identities, four completed
scenarios, ordered steps, affected rows, observed values, isolation levels and
restoration checks. Compare `contentSHA256` with `restoredSHA256` and require
`serverCleanedUp` and `inputCleanedUp`. Timelines describe ordering only.
Blocking, deadlocks, retry behavior and performance under load are outside T04.
