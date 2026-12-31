# Final performance work

This page describes the application changes of 30 December 2026 and explains how the project's performance results relate to each other. Four kinds of results exist, and times must not be compared across them:

| Kind | Where | What it shows |
|---|---|---|
| **Historical** | [T01](T01.md), [T02](T02.md), [release of 28 December](evidence/final-50m/release/README.md) | The shared database with 50 million rows, with the API of commit `a141b22`. Unchanged by this work |
| **Reduced scale, isolated** | This page ([files](evidence/final-performance-local/README.md)), the local part of [T02](T02.md) and the [design tests of Migration 020](evidence/advanced-report-optimization/README.md) | Old and new versions on the same smaller datasets on private servers. Shows the effect of a change, **not** the times at full size |
| **Full-scale baseline** | [Full-scale performance](FULL-SCALE-PERFORMANCE.md) | The deployed configuration on a disposable copy with 50 million orders and events, 30 December. Tests the four time targets |
| **Full-scale comparison of Migration 020** | [Evaluation](evidence/full-scale-migration-020/README.md) | Dashboards without and with 020 on the disposable database, 31 December |

## Full-scale results

**Most time targets are met at full scale, but not all.** In the baseline, 94 of 102 cases passed: store and catalogue 18 of 18, search 12 of 12, checkout 11 of 11, dashboards 38 of 45 and browser 15 of 16. The eight missed cases concern latency only; no request or visit failed.

| Missed target in the baseline | Cases |
|---|---|
| Administrator analytics, 2 s | 7 days with 8 clients; 30 days with 4 and 8 clients; 90 days with 1, 4 and 8 clients |
| Sales of the largest store, 2 s | 90 days with 8 clients |
| Home page on emulated mobile, 1 s | First visit: P95 1,023.70 ms |

In the separate comparison, Migration 020 raised the dashboard result from 37 to 39 of 45 cases. The 90-day sales report of the largest store at eight clients fell from 3,025.67 to 49.27 ms (P95). The 90-day administrator analytics page at eight clients fell from 17,941.35 to 11,052.21 ms and still misses the target, as do five other administrator cases. Migration 020 is not deployed to the shared database.

## A defect in the measurement

`measure-readonly.mjs` recognized statements by fixed patterns and skipped all others without a word. After the admin overview had got a new query, the script would have measured only its customer count, a fraction of a millisecond, and ended successfully. This was reproduced on a private server.

**The historical results are not affected:** they were taken with commit `a141b22`, whose statements the script knew, and they contain all of them.

Now every page has a list of the statements that belong to it, for the old and the current API, with and without 018 and 020. A missing or unknown statement, a failed request or an answer that contradicts itself ends the run with an error. Existing results are never overwritten. 14 tests guard this, and a run of the unchanged script on a private server, with old and new code, without and with 020.

## What changed in the application

Designs, answers and rules are the same, except for the additions named here.

| Change | Effect | Shown by |
|---|---|---|
| Merchant sales: totals, statuses and days come from one statement instead of three | The orders of the period are read once. With the top products two reads instead of four | Measured below |
| The confirmation appears as soon as the order is saved; the cart is read again meanwhile | One request less to wait for | Measured below |
| Browsers keep files whose name contains a hash, and photos for an hour. The page itself is always asked for | No repeated checks of unchanged files | Measured below |
| The merchant overview asks for the number of pending orders, not for 100 orders | [New route](../../../apps/api/docs/final-backend-completion.md), exact up to 100 | Tests |
| The home page does not count all products | One query less (`total=0`) | Tests, round trips 3 → 2 |
| Similar products: the server sends the 24 most alike instead of 100 | Same four products on the page, less than 30% of the data | Test over the generated catalogue |
| The store page asks for store, products and categories together | No waiting in line. Counts only over a network; on one computer there was no difference | Tests |
| Without 020, the API asks for its tables once a minute instead of failing one statement per report | No false errors in the monitoring. After a deployment of 020, reports may read `orders` for up to one more minute | Tests, 020 correctness and safety suites |

Left alone on purpose, because the risk was greater than the benefit: the statements and lock order of the checkout, the number of database connections, and compression, which needs a new dependency.

## Local measurements

100,000 orders, 1,000 stores, 254 MB, MySQL 8.4 with 512 MB buffer pool, no 020, everything on one laptop. Old code is commit `6b2c844`. Old and new ran alternately on the same data.

**Merchant sales, complete API answer, largest store (17,730 orders).** Median in ms of run 1 / run 2:

| Period | Clients | Old | New | Change |
|---|--:|--:|--:|--:|
| 30 days | 1 | 25.8 / 25.2 | 18.8 / 18.6 | −27% |
| 30 days | 8 | 67.4 / 70.5 | 46.7 / 46.9 | −32% |
| 90 days | 1 | 65.7 / 65.4 | 47.1 / 47.0 | −28% |
| 90 days | 8 | 185.8 / 176.0 | 124.1 / 126.4 | −31% |

For stores with a few dozen orders the difference is 2 to 4 ms with eight clients. The administrator analytics page did not become faster.

**In Chrome, production build, desktop.** Median in ms of two runs with 10 visits each:

| Page | Old | New |
|---|--:|--:|
| From "Place order" to the confirmation | 105 / 112 | 86 / 88 |
| Merchant overview, second visit | 536 / 542 | 178 / 187 |
| Merchant sales, second visit | 507 / 505 | 160 / 163 |
| Home, store, product: first and second visit | 422 to 535 | 402 to 530 (1 to 5% less) |

**No difference** was found in the API answers of the store pages, product page, home page and store directory (six alternating runs). The layout shift of the store page is 0.4 in the old and in the new version.

**Checkout, new code only:** with eight clients a median of 25 ms for one product, 39 ms for three products from three stores and 91 ms for ten products; the slowest group had a 95th percentile of 263 ms. All 3,025 orders agreed with their carts in stock, movements, lines, amounts and payments. The purchase events of the last 2,000 were checked too.

## Correctness

| Check, on private servers | Result |
|---|---|
| Sales and overview equal the API of commit `b268c58`, which reads only `orders`: without 020, with 020, during refreshes, rebuilds, checkouts and failures | 27 of 27 |
| Deployment safety of 020 | 33 of 33. One test used an option of `build.mjs` that was removed in commit `25bd736`. It now runs the current tool on a private copy of the schema folder and still requires that 020 is refused among the migrations. It also checks that the tool works without 020 |
| T04, atomicity, consistency, isolation / durability | 15 of 15 / 1 of 1 |
| T05, races and tenant isolation / deadlocks | 10 of 10 / 4 of 4 |

One T04 test was adapted: it showed that the old sales report could contradict itself under READ COMMITTED. Totals, statuses and days are now one statement and always agree; the test now shows the same effect between these figures and the top products. All test suites: [testing record](../../frontend/TESTING.md#latest-results).

## Remaining limitations

- Administrator analytics misses 2 seconds under concurrent load, with and without Migration 020.
- Checkout was not measured without and with Migration 020 on identical data, so its write overhead at full scale is not quantified.
- The full-scale runs used one host for database, API and clients. Host contention and caching affect the times. A physical phone and an external network were not measured.
- Checkout and browser times were not measured on the shared database itself.

Measurement method and commands: [final performance validation](../../../database/experiments/final-performance/README.md).
