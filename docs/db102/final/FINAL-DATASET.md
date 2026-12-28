# Measuring the final 50-million-row dataset

Start after Shorouq confirms that the load is finished. T04 and T05 test correctness on small data and do not need repeating. The order matters, and [COORDINATION.md](COORDINATION.md) explains why.

| # | Step | Where | Who |
|--:|---|---|---|
| 1 | Check that the load is finished, and run `ANALYZE TABLE products, orders, events, users` | Final database | Database owner |
| 2 | Measure "before": `--label=final-before` | Final database, read only | Marah |
| 3 | Rehearse 016 to 019 and the first fill on a copy. Record build times, sizes and free disk space | Disposable copy | Database owner |
| 4 | Release the new API code | Website | Marah |
| 5 | Apply 016 and 017, then 018 and 019, then the grants | Final database, quiet moment | Database owner |
| 6 | Fill and check the new tables (below) | Final database | Database owner |
| 7 | Measure "after": `--label=final-after` | Final database, read only | Marah |
| 8 | Rank the ten most expensive queries during the demo workload | Final database | Marah |
| 9 | Schedule the daily refresh | Any computer with access | To be agreed |

If there is no copy for step 3, estimate from the local runs: 10 million events and 1 million products took 22 s for 016, 9 s for the event totals and 85 s for the word index. These may not grow evenly once data no longer fits in memory.

## Fill and check the new tables

The account needs `SELECT` on `events` and `products`, and `SELECT, INSERT, UPDATE, DELETE` on the five new tables.

```sh
export DERIVED_DB_HOST=… DERIVED_DB_PORT=… DERIVED_DB_USER=… DERIVED_DB_PASSWORD=… DERIVED_DB_NAME=…
node apps/api/scripts/derived-data.mjs refresh --approved   # first fill; later once a day
node apps/api/scripts/derived-data.mjs verify --approved    # must report no differences
```

- Then run `ANALYZE TABLE event_daily_counts, search_words, search_word_products`.
- If the load wrote the current time into `products.updated_at`, wait two hours and run `refresh` again before step 7. Until then searches scan all products.
- After another bulk load, or after changing or deleting rows by hand, use `rebuild` instead of `refresh`. **Do not rebuild the event totals after old events were deleted**: their history would be lost.

## Read-only measurement

Use an account that can only `SELECT`. Agree on a quiet moment: `EXPLAIN ANALYZE` really runs each query, and eight clients put real load on the server.

```sh
export FINAL_DB_HOST=… FINAL_DB_PORT=… FINAL_DB_USER=… FINAL_DB_PASSWORD=… FINAL_DB_NAME=…
node database/experiments/t01-t05/measure-final.mjs --approved --label=final-before --clients=8
```

- It refuses to start without `--approved` and never reads `apps/api/.env`.
- Every session is read only, so MySQL itself rejects writes.
- It measures 23 pages against their limits, with one client and with eight, and saves times, rows read and plans, but no connection details.
- It records which of the new indexes exist and how fresh the new tables are, so "before" and "after" cannot be mixed up.
- Run it close to the database. Over Tailscale the network time is included.
- A line marked `CPU THROTTLED` means that the measuring laptop was overheated. Repeat that run on mains power.

**Rehearsed** by `rehearse-final.mjs`, with accounts that have only the rights above: on 5.55 million rows, 23 of 23 pages were within their limits with eight clients. A checksum confirmed that the measurement changed nothing.

For step 8, `prepared_statements_instances` only lists statements of open connections. Read it while the API is still connected, with an account that can read `performance_schema`. The SQL is `rankingSql` in [t01-ranking-before.json](evidence/t01-ranking-before.json).

## What to expect

| Page | Expectation at 50 million rows |
|---|---|
| Admin events and trends | Well below 2 s, if the refresh has run |
| Home, store page, price filter, common searches | Below their limits; they read a few hundred rows |
| Admin overview, merchant sales | Grow with the number of orders in the range. **Watch these** |
| Searches with few matches | Grow with the number of products. **At risk above one million products** |
| Every page before 016 to 019 | Event reports and searches will probably miss 2 s |

These are expectations from the local runs, not results.
