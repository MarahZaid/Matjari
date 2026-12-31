# Release for the 50M dataset: reduced 016, 017 and 018

Two roles are used: the **operator** runs the commands with the account `marah`, and the **database administrator** manages the server.

**Status: carried out on `matjari_shared` on 28 December 2026. Do not run the deployment again.** The instructions below are the ones that were followed; they remain valid for a rollback, a rehearsal or a repeated measurement.

| Step | Recorded result |
|---|---|
| 017, reduced 016, 018 | 1 s, 78 s, 1 s, no error ([log](evidence/final-50m/release/apply.txt)) |
| Fill of the daily totals | 362 days, 40,000,000 events, 379 s ([log](evidence/final-50m/release/derived.txt)) |
| Verification | 2,530 totals, no difference, 255 s. The first attempt lost its connection and was repeated |
| Schema | Only the approved objects changed ([record](evidence/final-50m/release/schema-after.json)) |
| After measurement | Done with 1, 4 and 8 clients ([result](evidence/final-50m/release/README.md), [T02](T02.md#shared-database-50-million-orders-and-events)) |

**Not all [prerequisites](#prerequisites) were met before the release.** The restore of the backup was unverified, free disk space was not measured, open transactions of other accounts were not visible, and the administrator's approval was not obtained ([record](evidence/final-50m/release/prerequisites.md)). The release itself finished without an error.

**Verified after the release:** the backup was fully restored on an isolated server on 29 December, and all 24 table counts matched ([record](../database-completion/evidence/t07-full-restore.md)). On 30 December all five logical integrity checks of the restored data passed ([record](../database-completion/evidence/t07-restored-logical-verification.txt)), and an unattended scheduled backup succeeded ([record](../database-completion/evidence/t07-cron-execution.txt)). These results are merged with [PR #31](https://github.com/MarahZaid/Matjari/pull/31). They were not known at the time of the release.

**Still open:** a schedule for the daily `refresh`. The backup was recorded before this release, so after a restore 017, reduced 016 and 018 would have to be applied and filled again.

## What is applied

| Step | File | Change | Why |
|---|---|---|---|
| 017 | [017](../../../database/migrations/017_proposed_users_role_lock_index.sql), unchanged | Index on `users` | An admin action locks only administrators, not every user ([T05](T05.md)) |
| 016 | [reduced 016](../../../database/releases/final-50m/016_reduced_orders_report_indexes.sql) | `ix_orders_placed_report` and `ix_orders_store_report` on `orders`. **Drops `ix_orders_store_time`**, a left prefix of the second | 33.8% and 4.6% of [T01](evidence/final-50m/t01-before/README.md) statement time |
| 018 | [018](../../../database/migrations/018_proposed_event_daily_counts.sql), unchanged | Two small tables with daily event totals | 60.1% of T01 statement time |

**Deferred:** 019, and from 016 `ix_orders_store_status`, `ix_events_time_type` and both `products` indexes. The [baseline](evidence/final-50m/before/README.md#which-migrations-are-justified) gives the reasons.

**Never apply both versions of 016.** The original stays unchanged in `database/migrations`; the reduced one lies outside that folder, so no script picks up both. [release.sh](../../../database/releases/final-50m/release.sh) knows only the three selected files, checks their SHA-256 and refuses when an index of the original exists. It cannot stop someone who runs the original file by hand. That would add two `products` indexes and then fail with error 1091. To undo it:

```sql
ALTER TABLE products DROP INDEX ix_products_active_newest, DROP INDEX ix_products_active_price;
```

## Roles and rights

| Task | Role | Rights |
|---|---|---|
| Apply 016, 017 and 018; roll back 016 and 017; fill and verify the totals; switch them off | Operator | The recorded rights of `marah` are enough: SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX |
| Drop the two tables of 018 | Administrator | DROP |
| Repeat the T01 ranking | Operator | SELECT on `performance_schema.prepared_statements_instances`. `preflight` prints a NOTE if it is missing; then the administrator grants it |
| Backup, free disk space, open transactions of other accounts | Administrator | Not visible to `marah` |

No other grant is needed while the API uses the operator's account. If it gets its own, the administrator runs only the first two `GRANT` lines of [derived-data-grants.sql](../../../apps/api/docs/derived-data-grants.sql); the other three name tables of 019 and would fail.

### Prerequisites

To be confirmed by the administrator before a deployment:

1. **The restore of the post-load backup has been tested.** *(Not met at the release. The restore [succeeded one day later](../database-completion/evidence/t07-full-restore.md).)* No step changes orders or events, but this backup is the only protection if the disk fills up or the server fails.
2. **Free space**, on the server: `df -h /var/lib/mysql /tmp`. Needed: 5 GB for the data and 4 GB for `/tmp`, see [disk space](#disk-space). Also check the Windows drive.
3. **No long transaction**, just before step 016: `SELECT trx_mysql_thread_id, trx_started, trx_query FROM information_schema.innodb_trx ORDER BY trx_started;`
4. The site is stopped, and no bulk load, backup or experiment runs until the AFTER measurement is finished.
5. A time window, and approval of 016, 017 and 018.

## Deployment

Run everything in one `bash` terminal from the repository root, on the same computer and network as the baseline. Use `tmux`, so that a closed window does not end the client. **Run one line at a time**, and go on only after a line ended with `done`.

```sh
cd ~/Projects/Matjari
setting() { (cd apps/api && node -e 'process.stdout.write(require("dotenv").parse(require("fs").readFileSync(".env"))[process.argv[1]] ?? "")' "$1"); }
for v in HOST PORT USER PASSWORD NAME SERVER_PUBLIC_KEY_PATH; do n=FINAL_DB_$v; export "$n=$(setting DB_$v)"; export "DERIVED_DB_$v=${!n}"; done
R=database/releases/final-50m/release.sh
E=docs/db102/final/evidence/final-50m
git diff --stat a141b22 -- apps/api/src        # had to print nothing: same API code as the baseline. Today it prints later changes
mkdir -p $E/release

# 1. Read only. Go on only after "No blocking finding."
$R preflight 2>&1 | tee $E/release/preflight.txt

# 2. Small table first, then the long build, then two empty tables.
$R apply 017 --approved 2>&1 | tee    $E/release/apply.txt
$R apply 016 --approved 2>&1 | tee -a $E/release/apply.txt
$R apply 018 --approved 2>&1 | tee -a $E/release/apply.txt

# 3. Fill the totals, then compare them with all events.
node apps/api/scripts/derived-data.mjs refresh --approved events | tee    $E/release/derived.txt
node apps/api/scripts/derived-data.mjs verify  --approved events | tee -a $E/release/derived.txt
$R status
```

Continue only if:

- `status` shows `applied` three times, 019 `absent` and no index of the original 016;
- `verify` prints `"differences":[]`;
- `sealedThrough` is `2026-12-27` or later. An earlier day is not wrong, but part of the 90 days would still be counted from `events`.

Do not run `ANALYZE TABLE` before the AFTER measurement: the baseline had none, and in the rehearsal MySQL chose the new indexes and totals without it.

<details>
<summary>The SQL that release.sh sends</summary>

```sql
SET SESSION lock_wait_timeout = 10;
-- 017
ALTER TABLE users
  ADD INDEX ix_users_platform_role (platform_role, id),
  ALGORITHM=INPLACE, LOCK=NONE;
-- reduced 016
ALTER TABLE orders
  ADD INDEX ix_orders_placed_report (placed_at, status, currency, total_amount),
  ADD INDEX ix_orders_store_report (tenant_id, store_id, placed_at, status, payment_status, currency, total_amount),
  DROP INDEX ix_orders_store_time,
  ALGORITHM=INPLACE, LOCK=NONE;
-- 018
CREATE TABLE event_daily_counts (
  event_date DATE NOT NULL,
  event_type VARCHAR(70) NOT NULL,
  event_count BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (event_date, event_type)
) ENGINE=InnoDB;
CREATE TABLE event_rollup_state (
  id TINYINT UNSIGNED NOT NULL,
  sealed_through DATE NULL,
  checked_event_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  seen_event_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  refreshed_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT chk_event_rollup_state_one_row CHECK (id = 1)
) ENGINE=InnoDB;
```

</details>

## Disk space

Measured with 10 million synthetic orders on MySQL 8.0.46 with the server's default build settings ([scale.json](evidence/release-50m-rehearsal/scale.json)):

| | Reduced 016, GB | Its rollback, GB |
|---|--:|--:|
| Temporary sort files in `/tmp`, at the peak | 1.75 | 1.07 |
| Growth of the `orders` file | 0.96 | 0 |
| `ix_orders_placed_report`, new | 0.38 | |
| `ix_orders_store_report`, new | 0.57 | |
| `ix_orders_store_time`, removed | 0.42 | |

- The recommended free space, 5 GB for the data and 4 GB for `/tmp`, is this result with a margin. If both are on one drive, add them.
- The space of the dropped index stays inside the `orders` file and is reused; the file does not shrink. The rollback reused it here, but may need up to about 0.5 GB if it has been filled since.
- 017 and 018 need a few MB.

## Locks and risks

| Situation | What happens | What to do |
|---|---|---|
| Normal build of 016 or 017 | Reads and writes continue, but single writes can be held up: at most 2.0 s in the rehearsal, on a laptop. A short exclusive lock is needed at the start **and at the end** | Keep the site stopped anyway |
| Another transaction has read `orders` and is still open | The `ALTER` waits, and **every new query on `orders` waits behind it**. After 10 s it gives up with error 1205 and nothing is changed. At the end of the build this throws the whole build away | Find and end the transaction, then run the step again |
| The connection breaks during the build | In the rehearsal the server finished the build without the client | **Do not repeat the step.** Wait until `SHOW PROCESSLIST` lists no `ALTER`, then run `$R status` |
| More than about 128 MiB of changes to `orders` during the build | Error 1799, nothing changed | Keep the site stopped |
| Disk or `/tmp` full | The `ALTER` should fail and leave the old table. This was not rehearsed | Free space, `$R status`, run the step again |
| 018 | Creates two empty tables at once. The fill reads `events` one day at a time and `verify` reads all of it, both without locking rows | Both load the disk, so keep other work stopped |

**Measured on the shared server:** 78 s for the build of 016, 379 s for the fill and 255 s for the verification.

The totals need a daily `refresh`, after 01:00 server time. Without it, answers stay correct but become slower each day. After a bulk load or manual changes to `events`, use `rebuild`.

## Rollback

```sh
$R rollback 018 --approved    # switches the totals off; the API counts from events again
$R rollback 016 --approved    # builds ix_orders_store_time again: same time, space and quiet moment as the migration
$R rollback 017 --approved    # quick
```

Each works alone, with the operator's rights. To remove the two tables of 018 as well, the administrator runs this on the server, in the repository root:

```sh
sudo mysql matjari_shared < database/releases/final-50m/018_rollback_dba.sql
```

The current API works with and without each part.

## AFTER measurement

In the same terminal, with the site still stopped. Never run two lines at once.

Since 30 December 2026 the script never overwrites results. These commands were run on 28 December; to measure again, give another folder in `--out`. For the complete targets, use a disposable copy and the [final performance validation](../../../database/experiments/final-performance/README.md).

```sh
OLD=$(mktemp -d); git archive 5e379d2 apps/api/src apps/api/package.json | tar -x -C "$OLD"; ln -s "$PWD/apps/api/node_modules" "$OLD/apps/api/node_modules"
M="node database/experiments/t01-t05/measure-readonly.mjs --approved --parameters=$E/before/parameters.json --out=$E/after"
for g in catalogue merchant orders events; do $M --group=$g --original="$OLD/apps/api/src"; done    # one client
for g in catalogue merchant orders events; do $M --group=$g --clients=8; done                        # only if the server stayed healthy
```

Then the T01 ranking. Start each line only if the previous one ended without `failed` or `stop`:

```sh
T="node database/experiments/t01-t05/rank-readonly.mjs --approved --parameters=$E/t01-before/workload-parameters.json --out=$E/t01-after"
$T --clients=1
$T --clients=4
$T --clients=8 --plans
```

**Use this ranking script, not the one in `t01-before`.** The workload, seed and ranking are the same, but the old one saves only the first 30 statements. With 018 the event reports became so cheap that they fell to places 37 and 39 in the rehearsal and would have been missing from the evidence. The new one saves every statement.

Check in the results:

- `present` lists `ix_orders_placed_report`, `ix_orders_store_report`, `ix_users_platform_role`, `event_daily_counts` and `event_rollup_state`, and no longer `ix_orders_store_time`.
- The SQL of the current event reports reads `event_daily_counts`. The original code still counts every event, so its full scans stay slow. That is expected.
- `answerSha256` of every page equals the baseline.
- Compare rows read and plans first, then times. 016 touches only order queries and 018 only event queries, so one measurement shows both effects.
- Events by type has no baseline with eight clients, because one client already took 17 s. Compare it with one client only.

**The admin overview still misses 2 s**, as was feared here: the new index avoids the full scan, but the report still reads every order of the 90 days, twice. [Proposal 020](evidence/advanced-report-optimization/README.md) with daily order totals was written for it and is not deployed. Its [full-scale evaluation](evidence/full-scale-migration-020/README.md) on a disposable copy reduced the time of this page but did not reach the target with several clients.

## Rehearsal

Private MySQL 8.0.46 containers without network, starting from the same 69 indexes as recorded on the shared server and an account with exactly the recorded rights of `marah`. Results: [evidence/release-50m-rehearsal](evidence/release-50m-rehearsal).

| Checked | Result |
|---|---|
| Answers | 32 page answers identical before and after, with the current and the original code; also with empty totals, outdated totals and after the rollback |
| Daily totals | 365 days filled, 2,555 totals compared with the events, no difference. A late event is recounted |
| Captured SQL | Both measurement scripts, run as they are, time the SQL on the daily totals; the plans use both new indexes |
| Foreign keys | `fk_orders_store` is still enforced, even without the new index, because `uq_orders_scope_id` also serves it |
| Redundant indexes | None added. One existed before and stays: `ix_products_store_active`, a prefix of `ix_products_store_active_newest` |
| Partition proposal, checkpoint table | The [proposal](../../../database/completion/events-partition-proposal.sql) applies beside the release and gives the same totals. `db102_shared_seed_runs` is unchanged |
| 017 | The administrators' lock covers 2 user rows instead of 50,203, and a customer is no longer blocked |
| Rollback | Restores the starting schema |
| Regression with exactly this schema | 418 API tests, 12 deployment checks, 7 backend check groups, 15 transaction, 10 race, 4 deadlock and 13 daily-total tests pass |

One race run failed while seven suites shared the laptop: a test waited too long, kept its lock, and the later ones timed out. Four further runs passed 10 of 10.

Repeat it, with `MYSQLD` naming a program that starts MySQL 8.0.46:

```sh
export MATJARI_DB102_LAB=/tmp/matjari-release MATJARI_DB102_EVIDENCE=/tmp/matjari-release-evidence MYSQLD=<path>
node database/experiments/t01-t05/load.mjs --products=12000
for part in schema reports states ranking locks scale; do node database/releases/final-50m/rehearse.mjs $part; done
```

**Limits.** The rehearsal had 400,000 orders and 2.5 million events, and 10 million orders for the size test. It proves behaviour and correctness, not speed. If a transaction with an old event date stays open during the very first fill, that event can be missed. With the site stopped this cannot happen, and `verify` would report it.
