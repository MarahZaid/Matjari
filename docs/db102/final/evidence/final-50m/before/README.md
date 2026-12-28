# Baseline on the final dataset, before migrations 016 to 019

Measured on 28 December 2026 on `matjari_shared` (MySQL 8.0.46, 10 million orders, 40 million events, 12,002 products), API code at commit `a141b22`. Read only: no schema, data or setting was changed.

## Result

- **Miss the 2 s target with one client:** admin events by type (17.2 s), admin overview (two statements of 3.7 s and 4.1 s) and admin events by day (3.2 s), all for 90 days.
- **Merchant sales of the largest store is borderline.** Its four statements add up to about 2.0 s with one client, and to about 5.8 s with eight.
- **Everything else is far below its target**, also with eight clients: home page, every kind of search, price filter, merchant orders by status and sales of the smallest store. The slowest p95 among them is 308 ms.
- **Recommendation:** apply 018, two of the three `orders` indexes of 016, and 017. Leave out 019 and, for now, the rest of 016.

**This is not an unoptimized baseline.** The current API already contains the T02 code changes. [Original and current SQL](#original-and-current-sql) shows what those changed on the same data.

## Measurements

| Statement (current SQL) | 1 client: median / p95 ms (n) | 8 clients: median / p95 ms (n) | Rows read | Returned | Index used on the largest table | Page target ms | Result |
|---|--:|--:|--:|--:|---|--:|---|
| Marketplace newest products: page | 20.4 / 31.3 (30) | 66.4 / 308 (479) | 12,074 | 21 | none, full scan of `products` | 1,000 | met |
| Marketplace newest products: total | 11.5 / 33.8 (30) | 21.8 / 206 (1212) | 2,030 | 1 | `ix_products_store_active` | 1,000 | met |
| Search, common word: page | 24.0 / 66.9 (30) | 51.7 / 120 (812) | 12,075 | 21 | none, full scan of `products` | 2,000 | met |
| Search, common word: total | 18.7 / 35.5 (30) | 36.6 / 82.5 (1134) | 12,770 | 1 | none, full scan of `products` | 2,000 | met |
| Search, two words: page | 22.9 / 32.6 (30) | 49.5 / 91.1 (883) | 12,075 | 21 | none, full scan of `products` | 2,000 | met |
| Search, two words: total | 21.9 / 35.8 (30) | 43.3 / 104 (947) | 12,397 | 1 | none, full scan of `products` | 2,000 | met |
| Search, few matches: page | 22.5 / 41.2 (30) | 48.8 / 103 (867) | 12,132 | 21 | none, full scan of `products` | 2,000 | met |
| Search, few matches: total | 30.4 / 272 (30) | 47.1 / 118 (854) | 12,075 | 1 | none, full scan of `products` | 2,000 | met |
| Search, no match: page | 21.8 / 74.7 (30) | 48.1 / 80.3 (932) | 12,006 | 0 | none, full scan of `products` | 2,000 | met |
| Price filter: page | 19.6 / 52.5 (30) | 34.8 / 122 (1067) | 12,131 | 21 | none, full scan of `products` | 2,000 | met |
| Price filter: total | 15.7 / 34.1 (30) | 21.0 / 52.9 (1888) | 12,711 | 1 | none, full scan of `products` | 2,000 | met |
| Merchant sales, largest store, 90 days: totals | 249 / 406 (30) | 720 / 1,742 (56) | 349,363 | 1 | `ix_orders_store_time` | 2,000 | met |
| Merchant sales, largest store, 90 days: by status | 249 / 342 (30) | 617 / 830 (80) | 174,688 | 6 | `ix_orders_store_time` | 2,000 | met |
| Merchant sales, largest store, 90 days: daily | 283 / 380 (28) | 834 / 908 (64) | 174,772 | 90 | `ix_orders_store_time` | 2,000 | met |
| Merchant sales, largest store, 90 days: top products | 1,267 / max 1,694 (8) | 3,585 / max 3,736 (16) | 406,030 | 10 | `ix_orders_store_time` | 2,000 | **miss** |
| Merchant sales, smallest store, 90 days: totals | 19.0 / 37.2 (30) | 26.2 / 61.5 (1473) | 3,455 | 1 | `ix_orders_store_time` | 2,000 | met |
| Merchant sales, smallest store, 90 days: by status | 17.4 / 36.3 (30) | 24.8 / 47.1 (1665) | 3,460 | 6 | `ix_orders_store_time` | 2,000 | met |
| Merchant sales, smallest store, 90 days: daily | 22.1 / 160 (30) | 35.5 / 94.9 (1135) | 3,544 | 90 | `ix_orders_store_time` | 2,000 | met |
| Merchant sales, smallest store, 90 days: top products | 29.6 / 125 (30) | 49.9 / 93.6 (869) | 8,016 | 10 | `ix_orders_store_time` | 2,000 | met |
| Merchant orders, confirmed, largest store: orders | 16.7 / 40.9 (30) | 33.3 / 62.0 (1352) | 388 | 21 | `uq_orders_scope_id` | 2,000 | met |
| Merchant orders, confirmed, smallest store: orders | 34.7 / 86.2 (30) | 74.4 / 189 (546) | 6,943 | 21 | `ix_orders_store_time` | 2,000 | met |
| Merchant orders, cancelled, largest store: orders | 17.3 / 44.5 (30) | 32.8 / 91.5 (1118) | 487 | 21 | `uq_orders_scope_id` | 2,000 | met |
| Merchant orders, cancelled, smallest store: orders | 35.0 / 64.2 (30) | 68.0 / 136 (624) | 6,943 | 21 | `ix_orders_store_time` | 2,000 | met |
| Admin overview, 90 days: customers | 29.4 / 138 (30) | 23.6 / 56.5 (1574) | 50,004 | 1 | none, full scan of `customers` | 2,000 | met |
| Admin overview, 90 days: orders by status | 3,656 / max 4,044 (5) | 7,799 / max 7,843 (8) | 12,493,087 | 6 | none, full scan of `orders` | 2,000 | **miss** |
| Admin overview, 90 days: sales by currency | 4,069 / max 4,435 (5) | 11,120 / max 11,144 (8) | 12,393,193 | 3 | none, full scan of `orders` | 2,000 | **miss** |
| Admin events by day, 90 days: events | 3,175 / max 3,282 (5) | 7,560 / max 7,624 (8) | 19,944,783 | 90 | `ix_events_time` | 2,000 | **miss** |
| Admin events by type, 90 days: events | 17,175 / max 18,895 (5) | not run | 49,972,316 | 7 | none, full scan of `events` | 2,000 | **miss** |
| Admin events by day, 30 days: events | 1,055 / max 1,237 (9) | 2,548 / 2,793 (24) | 6,648,263 | 30 | `ix_events_time` | 2,000 | **miss** |

- Times are SQL execution times seen by the measuring computer, including one network round trip (median 14 to 33 ms, depending on the run). **They are not browser response times.** Below about 50 ms the network dominates.
- p95 is given from 20 repetitions; otherwise the slowest run is shown. "Miss" means that this p95 or slowest run, with one or eight clients, is above the target. The target belongs to the whole page, so a page can miss it although each statement meets it.
- Eight clients ran the same statement at the same time. Events by type was left out there, because one client already needs more than 10 s.
- No statement timed out.
- "Rows read" is the change in the session's `Handler_read%` counters for one execution, including temporary tables. For merchant sales by status and daily it was about 175,000 in one run and 349,000 in another.

Whole reports, as the sum of the statement medians (calculated, not measured as one request):

| Report | 1 client | 8 clients |
|---|--:|--:|
| Admin overview, 90 days | 7.8 s | 18.9 s |
| Merchant sales, largest store, 90 days | 2.0 s | 5.8 s |

## Causes and recommendations

| Query | Root cause | Recommended |
|---|---|---|
| Admin events by type | Full scan of 40 million events (6.5 GiB read from disk) to count 10 million. `ix_events_time` lacks `event_type` | **018**: read stored daily totals |
| Admin events by day | Already uses a covering index, but reads and groups 10 million entries | **018**. An index cannot reduce the number of entries |
| Admin overview: orders by status, sales by currency | No index starts with `placed_at`: two full scans of 10 million orders to use 2.5 million | `ix_orders_placed_report` from **016**. If it still misses 2 s, daily order totals, which no migration contains yet |
| Merchant sales, largest store | `ix_orders_store_time` finds the 87,000 orders, but each one is then looked up in the table | `ix_orders_store_report` from **016**, a covering version of the same index |
| Merchant orders by status | Smallest store: all 6,941 orders are read to return 21 | Nothing now: p95 is at most 189 ms |
| Home page, searches, price filter | Full scan of `products`, but only 12,002 rows | Nothing now. Look again when the catalogue grows |

The buffer pool is 1 GiB for about 18 GiB of tables and indexes, so large scans always read from disk. A larger one may help every report. That is Alaa's decision, and it must not change between the before and after measurements.

## Original and current SQL

Statements that changed between commit `5e379d2` and the current code, one client. Both versions returned identical answers on every page.

| Statement | Original median ms | Current median ms | Original rows read | Current rows read |
|---|--:|--:|--:|--:|
| Marketplace newest products: page | 29.4 | 20.4 | 12,074 | 12,074 |
| Search, common word: page | 32.3 | 24.0 | 12,075 | 12,075 |
| Search, two words: page | 40.5 | 22.9 | 12,075 | 12,075 |
| Search, few matches: page | 27.9 | 22.5 | 12,132 | 12,132 |
| Search, no match: page | 21.6 | 21.8 | 12,006 | 12,006 |
| Price filter: page | 23.8 | 19.6 | 12,131 | 12,131 |
| Merchant sales, largest store, 90 days: top products | 7,016 | 1,267 | 1,100,087 | 406,030 |
| Merchant sales, smallest store, 90 days: top products | 34.8 | 29.6 | 10,251 | 8,016 |
| Admin events by day, 90 days: events | 4,767 | 3,175 | 19,944,692 | 19,944,783 |
| Admin events by day, 30 days: events | 1,719 | 1,055 | 6,648,232 | 6,648,263 |

Only two differences are clear: top products of the largest store (5.5 times faster) and events by day (1.5 to 1.6 times). The catalogue differences are within network noise. All other statements are the same in both versions.

## Which migrations are justified

| Migration | Verdict | Reason |
|---|---|---|
| 016, `ix_orders_placed_report` | **Apply** | The overview misses its target four times over |
| 016, `ix_orders_store_report`, replacing `ix_orders_store_time` | **Apply** | Merchant sales is borderline alone and misses with eight clients |
| 016, `ix_orders_store_status` | Defer | Already fast. It adds write cost: every status change updates it |
| 016, `ix_events_time_type`, replacing `ix_events_time` | Defer | Largest build. With 018 only unfinished days are read from `events`. Without 018, or while its totals are missing, events by type takes 17 s |
| 016, both `products` indexes | Defer | All pages meet their targets. Cheap, but no measured need |
| 017 | **Apply**, because of [T05](../../../T05.md) | It stops an admin action from locking every user row. That cannot be shown by a read-only measurement |
| 018 | **Apply** | The only proposal that removes the work of the event reports |
| 019 | **Do not apply** | Every search statement has a p95 of at most 272 ms |

016 is one file with three `ALTER` statements, so applying part of it needs a reviewed, smaller migration. This is a proposal, not run and not tested as a separate file:

```sql
ALTER TABLE orders
  ADD INDEX ix_orders_placed_report (placed_at, status, currency, total_amount),
  ADD INDEX ix_orders_store_report (tenant_id, store_id, placed_at, status, payment_status, currency, total_amount),
  DROP INDEX ix_orders_store_time,
  ALGORITHM=INPLACE, LOCK=NONE;
```

### Storage

Estimates, scaled from the index sizes of the [local run](../../t02-indexes.json). The shared indexes are packed more tightly than the local ones, which gives the lower figure.

| Change | New, GB | Removed, GB |
|---|--:|--:|
| `ix_orders_placed_report` | 0.34–0.38 | |
| `ix_orders_store_report` for `ix_orders_store_time` | 0.52–0.59 | 0.50–0.56 |
| `ix_orders_store_status` (deferred) | 0.31–0.36 | |
| `ix_events_time_type` for `ix_events_time` (deferred) | 1.0–1.5 | 0.9–1.3 |
| 017, 018, `products` indexes, 019 | a few MB each | |

The recommended part needs about 1 GB for new indexes, plus sort files of a similar size, and adds about 0.4 GB in the end.

### Build cost, locks and rollback

- **Build time is unknown** on this server and is not estimated here. The local build took 6 s on 400,000 orders and 2.5 million events, all in memory. `innodb_ddl_buffer_size` is only 1 MiB, so expect many merge passes.
- **Sort files go to `/tmp`** (`innodb_tmpdir` is empty). Alaa must check its free space; it cannot be seen from MySQL.
- **Locks:** reads and writes continue during the build. At the start and end it needs a short exclusive metadata lock, so one long open transaction would block it and then everyone behind it. Set `lock_wait_timeout = 10` first.
- **Writes during the build** are collected in a log of at most 128 MiB (`innodb_online_alter_log_max_size`). If it fills, the build fails and the old table stays. Keep the site stopped or in `read` mode.
- **018** creates two empty tables at once. Its first fill reads all 40 million events, one day at a time, without locking them.
- **Rollback:** 017 is a quick drop. The `orders` rollback must build `ix_orders_store_time` again, which costs a similar build. Dropping the tables of 018 needs Alaa, because `marah` has no `DROP`; `DELETE FROM event_rollup_state` switches the totals off without it.
- **The restore of the post-load backup is still untested** ([record](../../../../database-completion/evidence/shared-post-load-backup.txt)). Test it before any migration.

## T01 ranking: one right is missing

`marah` may not read `performance_schema`, so the ranking by calls × average time could not be made. The table above orders statements by cost per call only, which is **not** a workload ranking. The minimum right, to be granted by Alaa:

```sql
GRANT SELECT ON performance_schema.prepared_statements_instances TO 'marah'@'%';
```

If the ranking is to use the monitoring account described in [FINAL-DATASET.md](../../../FINAL-DATASET.md#6-final-measurement-and-ranking), grant it to `'matjari_monitor'@'localhost'` instead. A read-only workload ranks only reads. Cart, checkout and page view inserts need a workload that writes, so they stay with the local ranking in [T01](../../../T01.md).

## After: exact procedure

**Not run yet.** Use the same computer, network, commit, parameters and server settings. First apply the approved migrations, and fill and verify the totals of 018 as described in [FINAL-DATASET.md](../../../FINAL-DATASET.md#5-apply-018-and-decide-on-019). Then, from the repository root:

```sh
setting() { (cd apps/api && node -e 'process.stdout.write(require("dotenv").parse(require("fs").readFileSync(".env"))[process.argv[1]] ?? "")' "$1"); }
for v in HOST PORT USER PASSWORD NAME SERVER_PUBLIC_KEY_PATH; do export "FINAL_DB_$v=$(setting DB_$v)"; done
OLD=$(mktemp -d); git archive 5e379d2 apps/api/src apps/api/package.json | tar -x -C "$OLD"; ln -s "$PWD/apps/api/node_modules" "$OLD/apps/api/node_modules"
E=docs/db102/final/evidence/final-50m
M="node database/experiments/t01-t05/measure-readonly.mjs --approved --parameters=$E/before/parameters.json --out=$E/after"
for g in catalogue merchant orders events; do $M --group=$g --original="$OLD/apps/api/src"; done   # one client
for g in catalogue merchant orders events; do $M --group=$g --clients=8; done                       # eight, only if the server stayed healthy
```

1. Never run two groups at once, and keep the site and other heavy work stopped.
2. `present` in each file must list the new indexes and tables. In this baseline it lists only `ix_events_time` and `ix_orders_store_time`.
3. `answerSha256` of each page must equal the value in `before`, unless orders, events or products were added in between.
4. Compare rows read and plans first, then times.
5. To separate the effect of each migration, measure after each one and give each run its own `--out` directory.

## Limitations

- **Warm cache.** Each statement ran at least once before it was timed. The cache cannot be emptied read only. Large scans still read from disk, because they do not fit in memory.
- **Few repetitions of slow statements** (5 to 9), so they have no p95.
- **The server's clock is unreliable:** it ran about 9% slow and sometimes jumped by seconds. All times therefore come from the measuring computer. Times inside `EXPLAIN ANALYZE` are only good for comparing steps of one plan.
- **Other sessions are not visible** without the `PROCESS` right. The server counters for inserts, updates and deletes were the same at the first check and at the last, so nobody else wrote.
- Table statistics were not refreshed: `ANALYZE TABLE` was not allowed. Row estimates were close (9.59 of 10 million orders, 38.4 of 40 million events).
- The dataset is synthetic. All generated products have the same creation date, and only 200 of 1,000 stores have orders.
- Eight clients ran the current SQL only. The write cost of the new indexes was not measured here.
- `measure-final.mjs` was not used, because it tests each connection with a `DELETE`. [measure-readonly.mjs](../../../../../../database/experiments/t01-t05/measure-readonly.mjs) replaces it and never sends a write. After the runs its filter was tightened to refuse `WITH … UPDATE` too; no such statement was ever sent.

## Files

| File | Content |
|---|---|
| `parameters.json` | Dates, stores and search texts, for both measurements |
| `*-1-client.json`, `*-8-clients.json` | SQL, parameters, times, rows and server counters |
| `plans-*.txt` | `EXPLAIN` and `EXPLAIN ANALYZE` of every statement |
| `server-state.json` | Settings, table sizes and indexes, taken after the runs |
