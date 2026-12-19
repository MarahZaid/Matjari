# Feature 4 DB102 T05 concurrency pilot

This is an experimental workload on customer addresses. The application
updates individual addresses. The harness deliberately coordinates multi-row
locks to study InnoDB and does not change the API or establish that production
requests encounter these deadlocks. The schedules below describe expected
outcomes pending real execution.

## Offline checks

Use the repository root and the existing Node environment.

```bash
node --test --test-isolation=none database/tests/feature4-{data,bulk,queries,indexes,transactions,concurrency}.test.mjs
node database/experiments/feature4-environment.mjs --test-parser
node --check database/experiments/feature4-concurrency.mjs
git diff --check
```

## Separately approved runtime

Use the [disposable environment](environment.md) as a non-root Linux or WSL
user with MySQL 8.0.46. Record host details and the revision with the results.

```bash
node database/experiments/feature4-environment.mjs --concurrency-pilot
```

No extra arguments are accepted. The runner verifies the original 50 declared
indexes, loads the [T03 dataset](bulk-loading.md) once using parameterized
INSERT batches of 500 and checks the seven manifests. Seed 42 gives 19,060
rows. The loader becomes the observer. Eight separate workers use the same
private Unix socket. Each session verifies the schema matjari_feature4_bench,
socket, data directory, PID file, server UUID, distinct connection ID,
foreign keys, autocommit, REPEATABLE READ, deadlock detection, Performance
Schema, disabled networking and disabled imports.

The pilot retains the 2 GiB free-space floor, 100 MiB input cap, 60-second
generation and 120-second loading budgets and 600-second overall deadline.
Each session uses a three-second InnoDB lock wait timeout. Statements have
a five-second deadline and transactions a 15-second budget. Each wait barrier
requires all expected edges within two seconds. Polling never authorizes
a phase transition without observing the actual waits.

## Workloads

The generator assigns users 42 through 46 matching customer IDs and two
addresses each. The default address ID equals the customer ID and the other
ID is 1000 higher. Verify the original rows including NULL phones and labels
before each scenario. User 43 is an untouched control. Workers lock one row
at a time using a primary-key SELECT FOR UPDATE scoped by customer ID.
Each write repeats both predicates. Ownership is established in the original
customer join. The single-table writes keep unrelated parent locks out of the
deliberate cycle.

| Scenario | Schedule and acceptance criteria |
| --- | --- |
| A | W1 locks and edits 1042. W2 requests 1042. After the observer confirms W2 waits for W1 on that key, W1 edits 42 and commits. W2 must read the committed label and roll back. |
| B | W1 edits 42 and W2 edits 1042 inside separate transactions. Confirm W1 waits for 1042, then let W2 request 42. Require exactly one 1213, either victim, one survivor commit and no victim token. No replay in B. |
| C | Both request 42 first. Confirm W2 waits. W1 acquires 1042 and commits. W2 then edits both rows in ascending order and commits. Require two commits and no deadlock. |
| D1 | Four pairs repeat B concurrently, then retry confirmed victims after checking survivor tokens. |
| D2 | Four pairs repeat C concurrently. Require successful completion without the deliberately constructed cycle. |

D1 and D2 each use three rounds of eight logical transactions. Pair W1/W2
uses customer 42, W3/W4 uses 44, W5/W6 uses 45 and W7/W8 uses 46.
The observer must see all four expected primary-key waits together before
allowing the opposing requests or releasing the holders. No worker holds a
lock across rounds. Each workload must finish with 24 logical commits.

Labels receive a pipe followed by the worker digit and round digit. The
maximum addition is six three-character tokens per address, checked against
VARCHAR(60) before execution. After each round compare the exact token
multiset on each row with the committed logical transactions. Check both
addresses, original non-label fields and the control. Commit order can vary.

## Failure handling and interpretation

Only a pre-commit deadlock with errno 1213, ER_LOCK_DEADLOCK and SQLSTATE
40001 qualifies for replay in D1. Roll back residual work and restart the
entire transaction with the original token, both locks and both writes.
Allow three total attempts. Backoff is 25 then 50 ms plus deterministic
worker/round jitter of 0–10 ms. A lock timeout (1205), unexpected error,
exhausted budget or uncertain commit aborts the workload. There is no
separate forced timeout scenario.

On failure cancel coordination, disconnect blocked workers and roll back
reachable transactions. A separate cleanup transaction locks the fixtures,
restores only eligible labels and checks all original values before and after
commit. A surviving verified worker can replace a timed-out observer for
cleanup. No success report is issued if verification fails. The environment
closes all owned connections and stops only its private server. Inspect
retained logs following the environment guide after any failure.

After a successful run inspect `evidence/concurrency-pilot-<uuid>.json`.
Require five entries under `runs[0].concurrency.scenarios`, restored content
hashes matching the input, integrity checks and both cleanup flags.

- Connections map worker names to verified server and connection identities.
- Observations join Performance Schema data_lock_waits, data_locks and threads.
  Record requester, blocker, engine transaction and lock IDs, modes and key.
  Missing required instrumentation or unavailable primary-key lock data
  prevents confirming the schedule. B also captures a bounded latest
  deadlock excerpt when permitted. A single latest report cannot count
  concurrent victims.
- Transactions record worker, round, token, attempts, lock requests and
  grants, victim errors, backoff, outcome and logical latency. Request and
  grant offsets are relative to the round start. Wait times include client
  and socket overhead. Round labels and invariant flags support verification.
- Summaries report logical transactions, attempts, commits, retries,
  deadlocks, median and nearest-rank p95 latency, elapsed time and commits
  per second. Elapsed time includes coordination and verification. D1
  deliberately creates cycles and includes retry delays. These small
  samples cannot predict API throughput or production deadlock frequency.
