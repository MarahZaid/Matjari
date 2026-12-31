# The final 50-million-row dataset

**Status, 31 December 2026: loaded, released and measured.** The results are in [T01](T01.md#shared-50m-ranking), [T02](T02.md#shared-database-50-million-orders-and-events) and the [full-scale performance report](FULL-SCALE-PERFORMANCE.md).

- [What the dataset contains](#what-the-dataset-contains) describes the present data.
- Everything after it is the **earlier measurement plan, kept as history. Do not follow it**: it applies the original 016. The release that was carried out is in [RELEASE-50M.md](RELEASE-50M.md), and the evidence is in [evidence/final-50m](evidence/final-50m). The folder `evidence/50m` that the plan names was never created.

## What the dataset contains

"50 million" means **orders plus events that the loader generated**. All other rows are additional. Exact counts after the load on 28 December 2026 ([counts](../database-completion/evidence/shared-final-counts.txt), [check of the generated part](../database-completion/evidence/shared-full-verification.json)):

| Table | Generated | In the table | Difference |
|---|--:|--:|--:|
| `orders` | 10,000,000 | 10,000,001 | 1 |
| `events` | 40,000,000 | 40,000,005 | 5 |
| `order_items` | 14,001,325 | 14,001,326 | 1 |
| `payments` | 10,000,000 | 10,000,001 | 1 |
| `products` | 12,000 | 12,002 | 2 |
| `customers` | 50,000 | 50,001 | 1 |

The other rows existed before the load or come from use of the site. `users` has 150,003 rows: 50,000 generated shoppers, the rest from earlier test data.

**Physical size.** All 24 tables together held **74,308,796 rows** at that time ([complete inventory](../t08/evidence/physical-restore.md#data-checks)). This total includes order items, payments, users and other supporting rows, and must not be confused with the 50 million generated orders and events.

**Stores and products: four different numbers.**

| Term | Number | Meaning |
|---|--:|---|
| Stores in total | 1,000 | All rows of `stores`, in 200 tenants, active or not. Active before the load: 846 in 181 tenants ([record](../database-completion/shared-load.md)) |
| **Stores with generated orders** | **200** | The loader chose 200 active stores of active tenants. All generated orders and products belong to them |
| Products in total | 12,002 | All rows of `products`, active or not. Also the size of the search index |
| **Publicly visible products** | **12,000** | The product, its store and its tenant are active. Counted by the same rule in [MySQL and Kibana](../bonus/evidence/shared-verification.json) on 29 December, in 200 stores with 60 products each |

A visitor can therefore open stores that have no products, and a search never shows more than 12,000 products. The course asks for about 200 stores with uneven sizes; the 200 stores with orders meet that, not the 1,000.

**Uneven sizes.** The largest store has 350,706 orders and the smallest of the 200 has 6,941 ([parameters](evidence/final-50m/before/parameters.json)). Orders are placed from 1 January to 27 December 2026.

**Copies of this dataset.** Several experiments used copies, never the shared database itself:

| Copy | Used for | Changed by experiments |
|---|---|---|
| Restored reference | [Backup verification](../database-completion/evidence/t07-full-restore.md) (T07) | No |
| Disposable copy of the reference | [Full-scale performance](FULL-SCALE-PERFORMANCE.md) and the [evaluation of Migration 020](evidence/full-scale-migration-020/README.md) | Yes: migrations and test orders |
| Dedicated source and replica | [Replication and failover](../t08/T08_FINAL_REPORT.md) (T08) | Temporary test rows, removed afterwards |

**Not part of this dataset.** The [partitioning](../database-completion/evidence/t06-partition.json) and [sharding](../sharding/README.md) experiments (T06) used their own generated data on private servers: 800,000 events, and up to 1,481,176 logical rows. Their results do not describe the shared database.

---

# Earlier measurement plan (historical)

Written before the release. Statements such as "pending" describe that time.

| # | Step | Who | Go on only if |
|--:|---|---|---|
| 1 | [Prepare](#1-prepare): backup, disk space, statistics | Administrator, operator | The backup is verified |
| 2 | [Baseline](#2-baseline) with the old schema | Operator | The result file shows no new index |
| 3 | [Release the current API code](#3-release-the-current-api-code) | Operator | The site works |
| 4 | [Apply 016 and 017](#4-apply-016-and-017), measure again | Operator, with approval | All indexes exist |
| 5 | [Apply 018](#5-apply-018-and-decide-on-019), fill, verify, decide on 019 | Operator, with approval | `verify` reports no differences |
| 6 | [Final measurement and ranking](#6-final-measurement-and-ranking) | Operator | |
| 7 | [Save the evidence](#7-evidence-to-keep) and schedule the refresh | Operator, administrator | |

Keep the site stopped or in `read` mode from step 2 to step 6, and do not run the bulk loader. If a copy of the database is available, rehearse steps 4 and 5 there first.

## 1. Prepare

**Backup (administrator).** *(Later taken, but its restore is unverified: [record](../database-completion/evidence/shared-post-load-backup.txt).)* The backup after the load was still pending when the [storage record](../database-completion/evidence/shared-storage.txt) was written. Take it now, copy it to another computer, and record its size, duration and SHA-256. Every rollback below assumes that it exists.

**Disk space (administrator).** 121.7 GiB were free on the Windows drive after the load. Check it again, and check the drive that holds MySQL's `tmpdir`. In proportion to the local runs, 016 needs about 3 GiB for new indexes, plus temporary sort files, and frees about 1.5 GiB. These are estimates.

**Account.** The operator's existing account is enough; no new one is needed. `measure-final.mjs` makes every session read only, and before it measures anything it checks on each connection that MySQL refuses a `DELETE`. The [table below](#who-can-do-what) lists what the account can and cannot do.

**Connection (operator).** Use the same computer, network and power supply for every measurement. The values come from `apps/api/.env`; nothing is printed.

```sh
cd ~/Projects/Matjari
git rev-parse HEAD        # write it down; every measurement must use this commit
setting() { (cd apps/api && node -e 'process.stdout.write(require("dotenv").parse(require("fs").readFileSync(".env"))[process.argv[1]] ?? "")' "$1"); }
for v in HOST PORT USER PASSWORD NAME SERVER_PUBLIC_KEY_PATH; do export "FINAL_DB_$v=$(setting DB_$v)"; done
db() { MYSQL_PWD="$FINAL_DB_PASSWORD" mysql --server-public-key-path="$FINAL_DB_SERVER_PUBLIC_KEY_PATH" -h "$FINAL_DB_HOST" -P "$FINAL_DB_PORT" -u "$FINAL_DB_USER" "$FINAL_DB_NAME" "$@"; }
db -e 'SELECT CURRENT_USER(), @@hostname, VERSION()'  # expect marah@%, alaadere and 8.0.46
```

The scripts send the password only to a server that holds the private key belonging to this public key file. They never ask the server for a key. Without the file they stop with `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`.

**Statistics (operator, with approval).** This writes table statistics, so run it once, before the baseline:

```sh
db -e 'ANALYZE TABLE products, orders, order_items, payments, events, users'
```

## 2. Baseline

Record the state of the server first:

```sh
mkdir -p docs/db102/final/evidence/50m
state() { db --table -e "
  SELECT VERSION(), @@innodb_buffer_pool_size, @@innodb_flush_log_at_trx_commit, @@sync_binlog, @@tmpdir, NOW();
  SELECT table_name, table_rows, data_length, index_length FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY data_length + index_length DESC;
  SELECT table_name, index_name, GROUP_CONCAT(column_name ORDER BY seq_in_index) AS columns_in_order FROM information_schema.statistics WHERE table_schema = DATABASE() GROUP BY table_name, index_name;
  SELECT run_id, next_order, items_loaded, verified_through, load_seconds FROM db102_shared_seed_runs;" > "docs/db102/final/evidence/50m/state-$1.txt"; }
state before
```

`next_order` must be 10000001 and `verified_through` 10000000. Then measure with one client, and only afterwards with eight:

```sh
export MATJARI_DB102_EVIDENCE="$PWD/docs/db102/final/evidence/50m"
M=database/experiments/t01-t05/measure-final.mjs
node $M --approved --label=before-single --runs=5
node $M --approved --label=before --clients=8        # needs approval
```

- The script refuses to start without `--approved`, never reads `apps/api/.env`, and makes every session read only, so MySQL itself rejects writes.
- It measures 23 pages against their limits and saves times, rows read and plans, but no connection details.
- **Expect slow event reports.** 90 days are about 10 million events, and with eight clients eight such scans run at once. If one client already needs more than about 10 s, ask the administrator before starting eight, or record only the single run. A `MISS` here is a valid baseline.
- Over Tailscale the network time is included.
- A line marked `CPU THROTTLED` means that the measuring laptop was overheated. Repeat that run on mains power.

**This baseline is the current code on the old schema.** It shows the effect of the migrations, not of the code changes; those were compared in [T02](T02.md). Do not repeat the baseline after step 4: it cannot be taken again without dropping the indexes.

## 3. Release the current API code

**Before 016, never after it.** With the code from before T02, 016 made the home page seven times slower. Restart the site from this commit and check it once:

```sh
bash apps/api/scripts/run-shared.sh read      # stop it again with Ctrl+C before measuring
```

## 4. Apply 016 and 017

> **Do not run this step.** It applies the original 016. Use [RELEASE-50M.md](RELEASE-50M.md#deployment).

Run this from the repository root with approval, with no other long query running. If the connection could break during a long build, the administrator runs the same files on the server instead. The timeout stops the build from queueing behind an open transaction and blocking everyone else.

```sh
apply() { ( echo 'SET SESSION lock_wait_timeout = 10;'; cat "database/migrations/$1" ) | db; }
time apply 016_proposed_t02_workload_indexes.sql
time apply 017_proposed_users_role_lock_index.sql
```

016 consists of three `ALTER TABLE` statements. If it stops halfway, the finished ones stay. **Do not run the file again**: compare the indexes, then run only the missing statements.

```sh
db -e 'ANALYZE TABLE products, orders, events, users'
state indexes
node $M --approved --label=indexes --clients=8
```

The printed list must contain the seven new indexes of 016 and 017: `ix_products_active_newest`, `ix_products_active_price`, `ix_orders_store_status`, `ix_orders_placed_report`, `ix_orders_store_report`, `ix_events_time_type` and `ix_users_platform_role`.

## 5. Apply 018, and decide on 019

> **Replaced** by [RELEASE-50M.md](RELEASE-50M.md#deployment). 019 is deferred.

```sh
time apply 018_proposed_event_daily_counts.sql
```

The API must be allowed to read the new tables. With the operator's account it is. If the API has its own account, the administrator runs the first two `GRANT` lines of [derived-data-grants.sql](../../../apps/api/docs/derived-data-grants.sql) with its name.

```sh
for v in HOST PORT USER PASSWORD NAME SERVER_PUBLIC_KEY_PATH; do n=FINAL_DB_$v; export "DERIVED_DB_$v=${!n}"; done
node apps/api/scripts/derived-data.mjs refresh --approved events | tee    "$MATJARI_DB102_EVIDENCE/derived.txt"
node apps/api/scripts/derived-data.mjs verify  --approved events | tee -a "$MATJARI_DB102_EVIDENCE/derived.txt"
```

- `verify` must print `"differences":[]`. It reads all events once.
- `sealedThrough` should be yesterday, or the day before if it is earlier than about 01:00.
- The first stored day can be 2025-12-31: the generator places the first order's events a few milliseconds before midnight.
- Then run `ANALYZE TABLE event_daily_counts`.

**019 only if it is needed.** The word index is meant for large catalogues. The final one has 12,002 products, and in the local tests all searches stayed below 2 s with 100,000. Look at the four search pages in `final-indexes.json`: if all are within their limit, leave 019 out and record that decision. If not, apply 019, run the other three `GRANT` lines, and run the two commands above with `search` instead of `events`. The loaded products carry the date 2025-12-01, so the first refresh indexes all of them.

**Later.** Run `refresh` once a day, after 01:00 server time. After another bulk load, or after changing or deleting rows by hand, use `rebuild`. Never rebuild the event totals after old events were deleted: their history would be lost.

## 6. Final measurement and ranking

```sh
state after
node $M --approved --label=after --clients=8
```

**The T01 ranking needs one right from the administrator**, because `marah` may not read statement statistics:

```sql
GRANT SELECT ON performance_schema.prepared_statements_instances TO 'matjari_monitor'@'localhost';
```

Open the site in `read` mode, walk through the pages of the demonstration, and leave the API running: `prepared_statements_instances` only lists statements of open connections. Then:

```sh
node -p "require('./docs/db102/final/evidence/t01-ranking-before.json').rankingSql" > /tmp/ranking.sql
read -rsp 'Monitoring password: ' MYSQL_PWD; echo; export MYSQL_PWD
mysql --server-public-key-path="$FINAL_DB_SERVER_PUBLIC_KEY_PATH" -h "$FINAL_DB_HOST" -P "$FINAL_DB_PORT" -u matjari_monitor --table < /tmp/ranking.sql > "$MATJARI_DB102_EVIDENCE/ranking.txt"
unset MYSQL_PWD
```

## 7. Evidence to keep

All files go to `docs/db102/final/evidence/50m`. The script replaces files with the same label, so never reuse one.

| File | Shows |
|---|---|
| `state-before.txt`, `state-indexes.txt`, `state-after.txt` | Settings, table and index sizes, indexes, state of the load |
| `final-before-single.json`, `final-before.json` | Baseline |
| `final-indexes.json`, `final-after.json` | After 016 and 017; after 018, and 019 if used |
| `final-plans-….txt` | `EXPLAIN ANALYZE` of the ten slowest statements of each run |
| `derived.txt` | Fill times and the comparison with the original events |
| `ranking.txt` | Ten most expensive statements |
| `build.txt`, written by hand | Commit, build time of each migration, free disk space before and after, backup size, duration and SHA-256, who approved what and when |

Check the files for addresses and names before committing. Compare only runs from the same commit, computer and number of clients.

## If something goes wrong

| Problem | What to do |
|---|---|
| `Lock wait timeout` while applying | Nothing was changed by that statement. Find the long transaction, then run that statement again |
| Disk full during a build | The `ALTER` fails and the old table stays. Free space, check the indexes, then run that statement again |
| 016 must go | Run the rollback lines at the end of the file. They build two old indexes again, so they need time and space too. **Drop 016 before returning to older code** |
| 017 must go | `ALTER TABLE users DROP INDEX ix_users_platform_role` |
| `verify` reports differences | `rebuild --approved events`, then `verify` again. If they remain, drop the two tables of 018: the API then counts from `events` |
| 018 or 019 must go | Rollback lines at the end of the files. The API works without these tables, only slower |

No step changes orders, products or events, so none of these cases needs the backup. The rollbacks of 016 and 017 work with the operator's account. Dropping the tables of 018 or 019 needs the administrator. Until then, `DELETE FROM event_rollup_state` switches the daily totals off, and the API counts from `events` again.

## Who can do what

Tested on a private MySQL 8.0.46 server, with an account that had exactly the rights recorded for `marah` in the [deployment runbook](../../SHARED_DEPLOYMENT_RUNBOOK.md#state-of-the-shared-server). The shared server was not contacted. Technical rights are not permission: every change still needs approval.

| Operation | `marah` | Administrator needed |
|---|---|---|
| Baseline and later measurements, sizes, index lists | Yes | |
| `ANALYZE TABLE` | Yes | |
| Apply 016, 017, 018; roll back 016 and 017 | Yes | |
| Fill, refresh and verify the daily totals | Yes | |
| Plain logical backup, `mysqldump --single-transaction --no-tablespaces --set-gtid-purged=OFF` | Yes | |
| Backup with its binary log position, needed for point-in-time recovery | No | RELOAD or FLUSH_TABLES, and REPLICATION CLIENT |
| Copying binary logs, restoring, server settings | No | Yes |
| Statement ranking for T01 | No | One `GRANT`, step 6 |
| Dropping the tables of 018 or 019 | No | DROP |
| Creating accounts, granting rights | No | Yes |
| Free disk space, backup schedule | Not visible from MySQL | Access to the server computer |

## What to expect

| Page | Expectation at 50 million rows |
|---|---|
| Admin events and trends | Miss 2 s before 018; well below it afterwards, if the refresh has run |
| Home, store page, price filter, searches | Below their limits. The catalogue is smaller than in the local tests |
| **Admin overview, 90 days** | **At risk, also after 016.** Locally it needed 386 ms p95 with 400,000 orders in total. The final dataset has 25 times as many, and no proposed migration stores daily order totals |
| Merchant sales of the largest stores | Grow with the store's orders. Watch them |

These are expectations from the local runs, not results. The rehearsal of these scripts by `rehearse-final.mjs` ran on 5.55 million rows, where 23 of 23 pages were within their limits with eight clients.
