# T01 on the final dataset: the ten most expensive queries, before migrations 016 to 019

Measured on 28 December 2026 on `matjari_shared` (MySQL 8.0.46, 10 million orders, 40 million events), code at commit `3183f6f`. The workload is read only: nothing was written, reset or configured.

## Result

- **Four admin report queries take 93.9% of all statement time.** They come from one page, admin analytics, which is only 13 of 600 sessions.
- **Events by type alone takes 55%.** It reads all 40 million events on most calls.
- **The first five places are firm.** MySQL gives the same order with 1, 4 and 8 clients. Places 6 to 8 are one group (merchant sales) whose order changes. Places 9 and 10 are close to the product queries and could change.
- **Migrations:** the ranking confirms the [baseline](../before/README.md#which-migrations-are-justified). Apply 018 and the two report indexes on `orders`; nothing here supports 019.

## Ranking

600 sessions with eight clients, 1,607 statement calls, 681 s of statement time in 122 s. The ten queries below are 99.0% of it.

| # | Query | Total ms | Share | Calls | Average ms | Max ms | Rows read, slowest call | Rows returned per call | Index |
|--:|---|--:|--:|--:|--:|--:|--:|--:|---|
| 1 | Admin: events by type | 374,197 | 55% | 13 | 28,784 | 46,077 | 49,972,316 | 7.0 | none, full scan |
| 2 | Admin: sales by currency | 120,072 | 17.6% | 13 | 9,236 | 14,145 | 12,393,193 | 3.0 | none, full scan |
| 3 | Admin: orders by status | 110,188 | 16.2% | 13 | 8,476 | 12,112 | 12,493,087 | 6.0 | none, full scan |
| 4 | Admin: events by day | 34,900 | 5.1% | 13 | 2,685 | 7,126 | 19,944,783 | 35.7 | `ix_events_time` |
| 5 | Merchant sales: top products | 14,566 | 2.1% | 26 | 560 | 3,975 | 406,030 | 10.0 | `ix_orders_store_time` |
| 6 | Merchant sales: daily | 7,309 | 1.1% | 26 | 281 | 3,998 | 349,452 | 33.8 | `ix_orders_store_time` |
| 7 | Merchant sales: totals | 5,168 | 0.8% | 26 | 199 | 1,929 | 349,363 | 1.0 | `ix_orders_store_time` |
| 8 | Merchant sales: by status | 4,134 | 0.6% | 26 | 159 | 1,337 | 348,840 | 6.0 | `ix_orders_store_time` |
| 9 | Admin user search: count | 1,750 | 0.3% | 6 | 292 | 763 | 150,006 | 1.0 | none, full scan |
| 10 | Admin user search: page | 1,381 | 0.2% | 6 | 230 | 311 | 150,005 | 0.0 | `PRIMARY`, read to the end |

"Rows read" is the change in `Handler_read%` for one run with the parameters of the slowest call. `ROWS_EXAMINED` is saved too, but it misses rows inside derived tables: for events by day it reports 71 instead of 19.9 million.

## Root causes and recommendations

| # | What the plan shows | Root cause | Recommendation |
|--:|---|---|---|
| 1 | Full scan of `events` for the 30 and 90 day ranges | `ix_events_time` lacks `event_type`, so MySQL prefers the scan to millions of lookups | **018**, daily totals |
| 2, 3 | Two full scans of `orders`, to use 2.5 million of 10 million rows | No index starts with `placed_at` | **016**, `ix_orders_placed_report`. If the page still misses 2 s, daily order totals |
| 4 | Range scan of `ix_events_time`, which already covers the query | One entry read per event, 10 million for 90 days | **018**. No index can help |
| 5 | About 87,000 orders found by index, each looked up in the table, then joined to its items | `ix_orders_store_time` does not contain `status` | **016**, `ix_orders_store_report`. The lookups in `order_items` remain |
| 6, 7, 8 | The same index range and lookups, once per query | The index lacks status, payment status, currency and amount | **016**, `ix_orders_store_report` covers all three |
| 9, 10 | All 150,003 users read, `LIKE '%text%'` on name and email | A leading wildcard cannot use a B-tree index. The search text matches nobody here, which is the worst case for the page query | Nothing now: 0.5% of the time and 0.3 s per call. If it matters later, search by prefix |

Plans of the first twelve: [plans.txt](plans.txt).

## Migrations against the ranking

| Proposal | Share of statement time it addresses | Decision |
|---|--:|---|
| 018, daily event totals | 60.1% | **Apply** |
| 016, `ix_orders_placed_report` | 33.8% | **Apply** |
| 016, `ix_orders_store_report`, replacing `ix_orders_store_time` | 4.6% | **Apply**: small share, but the largest stores miss 2 s with eight clients |
| 016, `ix_events_time_type`, replacing `ix_events_time` | 60.1%, the same queries as 018 | Defer. It is the largest build, and with 018 only unfinished days are read from `events` |
| 016, `ix_orders_store_status` | 0.1% | Defer |
| 016, both `products` indexes | at most 0.6% | Defer. The home, search and price queries take at most 26 ms on average |
| 019, search words | part of the same 0.6% | **Do not apply** |
| 017, lock index on `users` | not measurable here | **Apply**, because of [T05](../../../T05.md). Its query locks rows, so a read-only workload cannot run it |

The share is the time spent in those queries now, **not** the time that would be saved. Storage, build cost, locks and rollback are in the [baseline](../before/README.md#build-cost-locks-and-rollback). 016 is one file, so applying two of its indexes needs the smaller migration proposed there.

**Does this depend on our assumed mix?** Partly. If admins opened the analytics page ten times less often, the calculated totals would be about 37 s for events by type, 15 s for merchant top products, 12 s and 11 s for the two order queries and 3 s for events by day. Events by type would still be first, and the same migrations would be needed. This assumes unchanged average times.

## Does it hold at other loads?

| Query | Rank, 1 / 4 / 8 clients | Same, by client time | Average ms, 1 / 4 / 8 clients | Client average ms, 1 / 4 / 8 |
|---|---|---|---|---|
| Admin: events by type | 1 / 1 / 1 | 1 / 1 / 1 | 16,517 / 23,619 / 28,784 | 15,664 / 24,100 / 28,838 |
| Admin: sales by currency | 2 / 2 / 2 | 2 / 2 / 2 | 4,518 / 7,182 / 9,236 | 4,768 / 7,221 / 9,502 |
| Admin: orders by status | 3 / 3 / 3 | 3 / 3 / 3 | 4,194 / 6,866 / 8,476 | 4,630 / 7,076 / 8,599 |
| Admin: events by day | 4 / 4 / 4 | 4 / 4 / 4 | 1,537 / 3,017 / 2,685 | 1,756 / 2,540 / 3,053 |
| Merchant sales: top products | 5 / 5 / 5 | 6 / 5 / 5 | 283 / 371 / 560 | 339 / 448 / 696 |
| Merchant sales: daily | 6 / 8 / 6 | 9 / 10 / 8 | 96.7 / 121 / 281 | 156 / 170 / 271 |
| Merchant sales: totals | 7 / 7 / 7 | 11 / 8 / 7 | 96.0 / 142 / 199 | 146 / 194 / 279 |
| Merchant sales: by status | 8 / 6 / 8 | 8 / 11 / 10 | 89.2 / 214 / 159 | 160 / 154 / 249 |
| Admin user search: count | 13 / 13 / 9 | 26 / 24 / 22 | 89.1 / 125 / 292 | 189 / 226 / 418 |
| Admin user search: page | 11 / 10 / 10 | 19 / 22 / 27 | 109 / 153 / 230 | 308 / 233 / 337 |
| Product search: page | 9 / 9 / 11 | 12 / 13 / 12 | 15.8 / 19.1 / 25.2 | 66.0 / 57.0 / 97.0 |
| Product search: count | 12 / 12 / 12 | 15 / 16 / 14 | 13.4 / 16.9 / 25.8 | 52.0 / 46.7 / 75.1 |
| Home: newest products | 10 / 11 / 13 | 10 / 7 / 9 | 11.8 / 13.0 / 15.9 | 62.4 / 89.3 / 102 |

- "Client time" is measured on the computer that sent the queries and includes the network (median round trip 14 to 20 ms). It favours short, frequent queries, so they rank higher there.
- The two totals differ by 10 to 15%. Besides the network, the server's clock is unreliable: it runs slow and sometimes jumps. **Trust the order and the size of the differences, not single milliseconds**, and least of all the maximum values.

## Method

1. [rank-readonly.mjs](rank-readonly.mjs) runs the real API code in its own process, with page-view logging off and without Redis. It sends the API's own SQL.
2. The mix, weights and seed are those of the local T01. Stores, words and dates come from the final dataset and are frozen in [workload-parameters.json](workload-parameters.json). Large stores are chosen more often. Date ranges were drawn by the seed: nine times 30 days, twice 90 and twice 7.
3. 90 warm-up sessions, without the analytics page, run on connections that are closed before the measurement.
4. The same 600 sessions ran with 1, 4 and then 8 clients, each only after the previous run had finished cleanly.

**Isolation.** Every connection reads only its own rows of `prepared_statements_instances`, with `WHERE OWNER_THREAD_ID = PS_CURRENT_THREAD_ID()`. A new connection starts at zero, so no counter had to be reset, and no SQL of another session was read. As a check, the script counts its own calls: **1,607 sent and 1,607 recorded in each run, with no statement that it had not sent.** Other sessions could still slow our queries down, but they cannot appear in the ranking.

**Safety.** The script refuses anything but `SELECT`, `SHOW` and `EXPLAIN` before sending it, and MySQL holds every session read only. Nothing was refused during the runs. The server counted no insert, update, delete, commit or `ALTER` by anyone. At most 10 threads ran. One status query took 3.8 s with eight clients (at most 1.2 s with fewer), so we did not go higher.

## Differences from the local T01

The [local experiment](../../../T01.md) and its files are unchanged and remain the reference for the mixed workload.

| | Local T01 | This run |
|---|---|---|
| Data | 5.55 million rows, 100,000 products | 10 million orders, 40 million events, 12,002 products |
| Server | Private MySQL 8.4.13 on the same laptop | Shared MySQL 8.0.46 over the network |
| Code | Before the T02 changes (`5e379d2`) | **Current code, with the T02 changes** |
| Actions | 23, with add to cart, checkout and page-view inserts | 21. No add to cart, no checkout, no logging |
| Weights | 105 parts | The same weights without the 12 parts for add to cart and checkout, so every other action is about 13% more frequent |
| Statistics | Counters reset before the run | Own connections only, no reset |
| First place | Product search, 28.6% | Admin events by type, 55% |
| Page-view insert | 10th place | Not measured |

The two rankings are **not** a before and after comparison. Product search dropped out mainly because this catalogue is eight times smaller, while there are 16 times as many events and 25 times as many orders.

## Limitations

- **No writes.** Cart, checkout and logging are missing, as is their effect on reads. Shares are shares of read time only.
- **The mix is our assumption**, not real traffic.
- The analytics page ran 13 times and the user search 6 times per run, so their averages rest on few calls.
- Warm cache for light pages; large scans read from disk, because the 1 GiB buffer pool cannot hold them.
- Each call of the event reports first looks for the table of 018, which does not exist yet. MySQL rejects these 26 calls when preparing them, so they have no counters. They took 0.7 to 1.5 s in total on the client and are listed under `rejectedAtPrepare`.
- Times are SQL times, not browser response times.

## Repeating it

After the approved migrations, use the same computer, network and server settings. **Not run yet.**

```sh
setting() { (cd apps/api && node -e 'process.stdout.write(require("dotenv").parse(require("fs").readFileSync(".env"))[process.argv[1]] ?? "")' "$1"); }
for v in HOST PORT USER PASSWORD NAME SERVER_PUBLIC_KEY_PATH; do export "FINAL_DB_$v=$(setting DB_$v)"; done
E=docs/db102/final/evidence/final-50m
node $E/t01-before/rank-readonly.mjs --approved --clients=1 --out=$E/t01-after
node $E/t01-before/rank-readonly.mjs --approved --clients=4 --out=$E/t01-after
node $E/t01-before/rank-readonly.mjs --approved --clients=8 --plans --out=$E/t01-after
```

Always give a new `--out` directory: the script replaces files of the same name. Start each run only if the previous one ended without `failed` or `stopReason`.

## Files

| File | Content |
|---|---|
| `ranking-1-client.json`, `ranking-4-clients.json`, `ranking-8-clients.json` | First 30 statements with full SQL, parameters and both timings; page times; server counters |
| `plans.txt` | `EXPLAIN` and `EXPLAIN ANALYZE` of the first twelve statements, eight-client run |
| `workload-parameters.json` | Frozen stores, words, dates and seed |
| `rank-readonly.mjs` | The workload and ranking script |
