# Second optimization round: admin overview and merchant sales

**Result.** In an isolated MySQL 8.0.46 test, daily order totals (proposal 020) reduced the 90-day admin overview from 7.8 s to 0.24 s and the sales report of the largest store from 1.5 s to 0.03 s, with 8 clients. The answers are identical. Each order write becomes slightly more expensive.
**Status.** 020 is a proposal. It is not applied to `matjari_shared`, and its effect there has not been measured.

## Three kinds of evidence

| Kind | Where in this report |
|---|---|
| 1. Measured earlier on the shared 50M database | Only the section "Starting point" |
| 2. Measured now on private servers | All other tables |
| 3. Expected on the shared database, **not verified** | Only the section "Recommendation" |

Numbers of kinds 1 and 2 must not be compared directly: the data, the hardware and the network differ.

## Starting point (shared 50M, 28 December 2026)

From [comparison.md](../final-50m/comparison.md), after 017, reduced 016 and 018. Each value is a sum of statement medians, not a response time.

| Report, 90 days | 1 client | 8 clients | Target |
|---|--:|--:|--:|
| Admin overview | 4.7 s | 13.5 s | 2 s |
| Merchant sales, largest store | 2.3 s | 5.0 s | 2 s |

## Root causes

**Admin overview.** Two statements each read every order of the 90 days: 4,986,160 and 4,886,266 rows read on the shared database. The reduced 016 already lets both read only a covering index. The remaining time is reading and grouping about 2.5 million index entries twice. No further index can lower that number, because the report needs every order.

**Largest store.** Most of the time is the top products statement: 3.5 s of 5.0 s with 8 clients. It looks up the items of every order of the store one order at a time (406,030 rows read). Three more statements read the same orders again.

Both reports repeat work whose result hardly changes. The cost follows the number of orders, not the size of the answer.

## Environment and data

| | |
|---|---|
| Server | MySQL 8.0.46 in rootless containers without network, one laptop (Intel i7-1165G7, 16 GB) |
| Settings | As recorded on the shared server (1 GiB buffer pool, `innodb_flush_log_at_trx_commit=2`, `sync_binlog=1`), except a redo log of 128 MiB instead of 512 MiB |
| Data | 3,324,100 orders and 4,655,306 items: all orders since 2026-08-30 of the unchanged final generator (seed 28102) at full density. **Not the 50M dataset**: no older orders and no events ([dataset.json](dataset.json)) |
| Why this part | The 90-day window (2026-09-29 to 2026-12-27) holds about as many orders as on the shared database, 2.49 million. A full copy did not fit on the disk |

| Arm | Schema | API |
|---|---|---|
| A | Before the optimizations: 001 to 011 | commit `b268c58` |
| B | Deployed: A with 017, reduced 016 and 018 | commit `b268c58` |
| C | B with proposal 020 | new code |

## Alternatives

Statement medians; all alternatives of a group returned the same answer. Exact SQL and `EXPLAIN ANALYZE`: [alternatives-plans.txt](alternatives-plans.txt). Data: [alternatives.json](alternatives.json).

| Admin overview: orders and sales | Rows read | 1 client | 8 clients | Decision |
|---|--:|--:|--:|---|
| Current: two statements | 9,872,423 | 2,843 ms | 7,952 ms | |
| Rewrite: one scan for both | 4,986,262 | 2,404 ms | 5,690 ms | Not enough alone. Kept as the fallback |
| Hybrid: totals, last 7 days from `orders` | 629,901 | 280 ms | 673 ms | Rejected: slower, and wrong when an order older than 7 days changes |
| **Totals per store and day** | 175,148 | 92 ms | 218 ms | **Selected**: also serves the merchant report |
| Separate totals for the platform | 3,352 | 2.4 ms | 5.1 ms | Rejected: one more table, for a report that already meets its target |

| Largest store | Rows read | 1 client | 8 clients | Decision |
|---|--:|--:|--:|---|
| Totals, status, daily: current | 525,979 | 244 ms | 638 ms | |
| **Totals, status, daily: totals per store and day** | 9,838 | 7.4 ms | 17 ms | **Selected** |
| Top products: current | 407,588 | 367 ms | 1,030 ms | |
| Covering index on `order_items` | 407,588 | 354 ms | 967 ms | Rejected: 312 MB for 4 to 6% |
| Covering index, hash join over all items of the store | 407,588 | 321 ms | 749 ms | Rejected: 312 MB, and reads the whole history of the store |
| Covering index, hash join over an ID range | 582,882 | 383 ms | 905 ms | Rejected: not faster with 1 client, little faster with 8 |
| **Daily product sales** | 11,067 | 4.3 ms | 12 ms | **Selected** |

How to keep the totals current, 8 clients writing orders of one store and day ([strategies.json](strategies.json)):

| Strategy | Orders per second, 3 runs | Lock waits | Decision |
|---|---|--:|---|
| No totals | 2,184 / 1,892 / 2,189 | 0 | |
| **Triggers append changes** | 1,553 / 1,984 / 1,529 | 0 | **Selected**: exact at every commit |
| Triggers mark the day as dirty | 2,025 / 1,869 / 2,134 | 0 | Rejected: a report must recount dirty days, and today is always dirty |
| Triggers update the total itself | 503 / 528 / 452 | 4,447 | Rejected: orders of a store wait for each other. With a pause of 10 ms inside the transaction, 48 instead of about 349 orders per second |

Redis caching was not considered a solution: it hides the cost and returns old numbers.

## The solution

- `order_daily_totals` and `product_daily_sales` hold one row per store, day and group.
- Three triggers on `orders` append each change to `order_total_changes`, in the transaction that makes the change.
- A report reads the daily rows **plus** the pending changes in one statement. The answer is therefore exact at every commit, also for today and for old orders that change.
- `derived-data.mjs refresh` moves pending changes into the daily rows. It affects speed, never correctness.
- Without the tables, the rights or the first fill, the API reads `orders` as before. The API contract is unchanged.

Code: [order-totals.js](../../../../../apps/api/src/order-totals.js). Schema: [020](../../../../../database/releases/advanced-report-optimization/020_order_report_totals.sql).

## Before and after

HTTP response times in the order A B C C B A, medians (p95) in ms. In every arm the answer has the same SHA-256. Data: [endpoints.json](endpoints.json). Plans: [endpoints-plans.txt](endpoints-plans.txt).

| Report, 90 days | Clients | A | B, deployed | C, proposal | B / C |
|---|--:|--:|--:|--:|--:|
| Admin overview | 1 | 3,221 (3,383) | 2,833 (3,051) | **100** (102) | 28× |
| | 8 | 8,588 (9,110) | 7,833 (7,942) | **238** (252) | 33× |
| Largest store | 1 | 2,028 (2,167) | 598 (1,048) | **12.4** (13.0) | 48× |
| | 8 | 4,093 (4,264) | 1,540 (1,763) | **31.7** (38.8) | 49× |
| Smallest store | 1 | 23.5 (32.7) | 14.7 (16.9) | **7.6** (8.1) | 1.9× |
| | 8 | 58.7 (66.6) | 35.8 (43.9) | **21.2** (26.5) | 1.7× |

| Rows read | A | B | C |
|---|--:|--:|--:|
| Admin overview | 11,584,481 | 9,922,427 | 225,153 |
| Largest store | 1,051,320 | 933,572 | 20,911 |
| Smallest store | 18,035 | 18,035 | 10,961 |

A and B with 1 or 8 clients have only 10 to 34 samples for the two large reports, so their p95 is close to the maximum.

## Cost of writing

Six counted rounds with changing order. Rounds in which the processor was throttled were discarded for all arms and repeated: 2 in the first run, 6 in the second.

**Single statements, 1 client, median ms** ([writes-statements.json](writes-statements.json)):

| | A | B | C |
|---|--:|--:|--:|
| Insert an order | 1.12 | 1.15 | 1.26 |
| Insert an order item | 1.08 | 1.12 | 1.10 |
| Insert a payment | 1.05 | 1.06 | 1.09 |
| Confirm an order | 1.07 | 1.15 | 1.38 |
| Cancel an order | 1.07 | 1.13 | 1.38 |
| Update a payment | 1.05 | 1.06 | 1.10 |

**Rows per second, 2,000 rows in one transaction:**

| | A | B | C |
|---|--:|--:|--:|
| Insert orders | 12,439 | 9,839 | 8,920 |
| Insert order items | 13,266 | 13,515 | 14,664 |
| **Change the status of older orders** | **13,593** | **3,027** | **2,376** |

The last row is the clearest regression. Most of it comes from the reduced 016 that is **already deployed**: both of its indexes contain the status, so each change rewrites entries all over them. 020 lowers the rate by another 19 to 22%.

**Each part alone** ([data](writes-statements-B-noplaced-nostore-triggers.json)):

| | B | without `ix_orders_placed_report` | old store index instead of `ix_orders_store_report` | B with only the tables and triggers of 020 |
|---|--:|--:|--:|--:|
| Insert orders, rows/s | 10,195 | 10,353 | 11,106 | 8,652 |
| Status of older orders, rows/s | 2,679 | 3,098 | 3,949 | 2,174 |
| Redo log per status change, bytes | 9,517 | 4,355 | 5,504 | 9,993 |
| Binary log per status change, bytes | 474 | 474 | 474 | 713 |

**Through the API, 8 clients, median ms** ([writes-api.json](writes-api.json)):

| | A | B | C |
|---|--:|--:|--:|
| Checkout | 21.6 | 22.7 | 21.4 |
| Confirm an order | 9.5 | 10.4 | 9.7 |
| Cancel an order | 12.1 | 13.0 | 12.3 |

These differences are within the noise: the cost of 020 is not visible in a complete request.

**Mixed load:** 6 writers, 2 report readers, and in C a refresh about every second ([writes-mixed.json](writes-mixed.json)):

| | A | B | C |
|---|--:|--:|--:|
| Checkout, median / p95 ms | 19.0 / 35.5 | 18.3 / 31.6 | 19.2 / 27.1 |
| Checkouts per second | 148 | 140 | 171 |
| Admin overview, median ms | 6,511 | 3,718 | 135 |
| Sales of the largest store, median ms | 5,342 | 928 | 22 |

No deadlock occurred in any write experiment. Afterwards, all totals in C equalled the orders.

## Storage and maintenance

| | Size |
|---|--:|
| `order_daily_totals`, with its index | 21 MB |
| `product_daily_sales` | 101 MB |
| For comparison: the two indexes of the reduced 016 | 303 MB |
| For comparison: the rejected covering index on `order_items` | 312 MB |

| Pending changes | Overview | Largest store | Time to refresh |
|--:|--:|--:|--:|
| 0 | 126 ms | 18 ms | 0.01 s |
| 1,000 | 126 ms | 18 ms | 0.4 s |
| 10,000 | 143 ms | 38 ms | 3.0 s |
| 100,000 | 189 ms | 42 ms | 41 s |

First fill: 65 s. Complete verification: 28 s, 895,911 rows, no difference ([refresh.json](refresh.json)). The changes were spread over all days, the worst case: a refresh then waits mainly for order items that are not in memory. An earlier version of the refresh needed 71 s for 100,000 changes, because the driver sent IDs as text; this was found here and corrected.

## Correctness

Every answer is compared as complete JSON with the API of commit `b268c58`.

| Part | Passed | Covers |
|---|--:|---|
| [Reports](correctness-reports.json) | 10 / 10 | Empty data, 3 currencies, all statuses, 600 random changes, rollbacks, tenant isolation, access rights |
| [Maintenance](correctness-maintenance.json) | 9 / 9 | Missing rights, interrupted refresh, `SIGKILL` of the server, manipulated totals, missing trigger, rollback |
| [Concurrency](correctness-concurrency.json) | 4 / 4 | Late commits, no waiting between orders and refresh, 12 clients with refreshes and rebuilds |
| [Release script](correctness-release.json) | 4 / 4 | Preflight, apply, documented rights, rollback, half-finished apply |

| Regression suite | Result |
|---|---|
| API unit tests / web unit tests, lint, build | 443 / 443; 115 / 115; no error |
| Database tests: feature 4, Python, migration selection | 89 / 89; all passed; 6 / 6 |
| Final backend and shared entry point (sessions, Redis, monitoring), each with and without 020 | All passed |
| T04 ACID and crash, T05 races and deadlocks, T02 event totals, with the triggers of 020 active | All passed; the crash test on the local MySQL 8.4, because its `SIGKILL` does not reach a server in a container |
| Browser test of the analytics dashboard | Passed |
| Browser test of the complete site | See below |

Two feature 4 tests first failed, because they contain the exact text of the two old overview statements. They now contain the text of the new statement, and the old statements are compared with the recorded experiment, as was done before for T02.

**Browser test of the complete site.** With 020 the first run had one failure (a guest page did not open within 12 s) and the second passed all 46 checks. One run of the new code without 020 failed in the group `faults`. Repeated three times for each version, `faults` failed 1 of 3 times with the new code and 2 of 3 times with the unchanged commit, so it is unstable independently of this work. The guest failure did not occur again in 5 further runs. It concerns product pages, which this work does not change, but its cause is not known.

**Not run:** `feature4-environment.mjs --dashboard-check`, which needs the Chromium of Playwright, and `test-analytics-mysql.mjs`, which has a fixed database target. The list of permitted statements in both was updated.

## Limitations

- **Not measured at 50M.** Reports read only their 90 days, but the daily tables, the first fill and the verification cover the complete history, which is longer on the shared database.
- Response times here are over loopback. On the shared server each statement adds a network round trip, and the new code sends a few more statements.
- One laptop with changing processor speed. Rows read, plans and equal answers are stronger evidence than times.
- During the write experiments several servers shared the machine, with a 640 MB buffer pool each.
- In the first write run, the p95 of C was 16 to 27 ms, also for payments, which 020 does not touch. In the second run the triggers alone had a p95 of about 2 ms. The cause is probably that server instance and not 020, but this was not proven.
- The generated orders are more regular than real ones.

## Risks

- If the account that created the triggers is deleted, **no order can be written**.
- If a trigger is dropped by hand, totals are wrong until the next maintenance command, which detects it and switches them off.
- After editing `order_items` by hand, `rebuild` is necessary. The application never edits them.
- Without a regular refresh, reports stay exact but become slower.

## Recommendation

**020 is justified, but not yet ready for the shared database.** Both reports miss their target there, no index or rewrite was sufficient, and the cost for a customer's request was not measurable. The expected improvement on the shared database is **not verified**.

Before deployment:

1. Rehearse on a restored copy of the complete backup: duration of the first fill, storage, and both reports. This also proves that the backup can be restored, which is still open.
2. Alaa approves the triggers and the account that owns them.
3. A watched schedule for `refresh` exists.

The new code can be deployed without 020. Only the overview then changes: one scan instead of two.
After a deployment, measure whether `ix_orders_placed_report` is still needed. Removing it would make status changes cheaper, but the fallback would be slower. This combination was not tested.

Procedure, locks and rollback: [DEPLOYMENT.md](../../../../../database/releases/advanced-report-optimization/DEPLOYMENT.md). The rollback removes only the new triggers and tables and changes no order.

## Repeat

Needs podman, Node.js, Python 3, about 8 GB of disk and 4 GB of memory. Nothing connects to a shared server.

```sh
export MATJARI_DB102_LAB=/path/to/a/new/directory   # must not exist yet
database/experiments/advanced-report-optimization/run-all.sh                # everything
database/experiments/advanced-report-optimization/run-all.sh endpoints api  # single parts, after "load"
```
