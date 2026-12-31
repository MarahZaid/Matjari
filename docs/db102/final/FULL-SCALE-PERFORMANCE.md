# Matjari deployed baseline at full scale

Group 04 · Advanced Database Systems (DB102) · 30 December 2026

This report covers one experiment: the deployed database configuration on a disposable full-scale copy, without Migration 020. The [later comparison with Migration 020](#separate-comparison-with-migration-020) is a different experiment.

## Findings

**94 of 102 cases passed.** All store, catalogue, search and checkout API cases met their targets. The main bottleneck was admin analytics. At eight clients, the 90-day report took 12.98 seconds at the median and 14.78 seconds at P95. SQL occupied 12.98 seconds at the median. The largest store also missed its 90-day sales target at eight clients. The large-store mobile page passed at 857 ms P95 but recorded a maximum layout shift of 0.723. Review visual stability independently of speed. The desktop browser passed all eight cases. Mobile emulation exposed additional first-visit cost.

| Group | Passed | Target, P95 |
|---|--:|---|
| Store and catalogue API | 18 of 18 | 1,000 ms |
| Search API | 12 of 12 | 2,000 ms |
| Checkout API | 11 of 11 | 1,000 ms |
| Administrator and merchant dashboards API | 38 of 45 | 2,000 ms |
| Browser, desktop and emulated mobile | 15 of 16 | 1,000 or 2,000 ms, by page |
| **Total** | **94 of 102** | |

All eight missed cases exceeded a latency threshold. No failed request or visit was recorded in any case.

The table below includes every case that did not pass. Each verdict applies to one workload and load level. The number of passing cases is not a request success rate.

| Case | Clients or device | n | Median ms | P95 ms | Target ms | Failed requests or visits | Verdict |
|---|---|---:|---:|---:|---:|---:|---|
| Admin analytics page, 7 days | 8 | 100 | 3,082.96 | 3,377.18 | 2000 | 0 | failed |
| Admin analytics page, 30 days | 4 | 100 | 2,556.87 | 2,895.39 | 2000 | 0 | failed |
| Admin analytics page, 30 days | 8 | 100 | 5,716.24 | 7,109.02 | 2000 | 0 | failed |
| Admin analytics page, 90 days | 1 | 49 | 2,033.22 | 2,157.81 | 2000 | 0 | failed |
| Admin analytics page, 90 days | 4 | 77 | 5,307.96 | 5,989.89 | 2000 | 0 | failed |
| Admin analytics page, 90 days | 8 | 65 | 12,984.43 | 14,781.87 | 2000 | 0 | failed |
| Merchant sales, large store, 90 days | 8 | 100 | 2,775.00 | 3,349.15 | 2000 | 0 | failed |
| Home page | mobile | 30 | 889.65 | 1,023.70 | 1000 | 0 | failed |

## Dataset and correctness

The generator contributed 10,000,000 orders and 40,000,000 events. The starting database contained 10,000,001 orders, 40,000,005 events, 14,001,326 lines, 10,000,001 payments, 1,000 stores and 12,002 products. The initial validation helper compared the full order count against the generated subset and stopped before measurement. All 24 original counts then matched the recorded restore. Filtering by the loader's run prefix reproduced the recorded EUR, ILS and USD order totals. Full-table checks found zero order arithmetic, line arithmetic, subtotal, payment, event scope or line scope discrepancies. [Exact counts and checks](evidence/final-performance/correctness-summary.json) cover the pre-measurement state and the checkout checks separately.

The checkout suite completed 9,555 timed requests. It checked 21,622 orders and 33,856 units sold against inventory, lines, movement quantities and payments. It checked purchase events for the last 2,000 orders. Eight simultaneous identical requests produced one sale. The other customer received HTTP 404 and the other tenant HTTP 403. These are the framework's specific checks, not a complete audit of all historical purchases.

## Preparation and isolation

One clean offline copy was made in 39 seconds. The protected reference was restarted and verified. The copy received a new UUID and a private schema. Tables were moved individually, then the copy was restarted. All 29 foreign keys pointed to the intended schema. The host process failed the hostname guard before measurement. It was shut down cleanly before rootless Podman opened the same copy. No second database process used that directory. The unmodified target guard accepted the container with the owner's copy authorization. All three protected identities were rejected in offline tests.

The production preflight requires the shared schema name. A separate lab preflight checked the approved name, socket, UUID and isolation and retained the other prerequisites. The laboratory releaseB sequence applied 017, reduced 016 and 018 in 0.358, 48.832 and 0.033 seconds. The two orders indexes support placed-date and store reports. [Schema verification](evidence/final-performance/schema-validation.json) matched 26 tables, 197 columns, 73 indexes, 29 foreign keys and 22 checks. Event totals took 192.847 seconds to rebuild over 364 days, 0.024 seconds to refresh with no new days and 123.894 seconds to verify. All 2,531 daily rows matched through 29 December. Event reports used 018. Overview and sales used original tables, including recorded fallback paths. Plan labels describe SQL observed by the framework, not physical optimizer traces.

## Method and limits

Commit `459847d592e4726a93b2a55ec0d264c2d3ecded6` ran on shared WSL hardware, with local Unix sockets, isolated network namespaces and a read-only container root. The database, application and driver shared a four-CPU quota, a 5 GiB memory soft threshold, a 6 GiB ceiling and no swap. The database used a 1 GiB buffer pool. Native asynchronous I/O was unavailable. Memory reclaim at the soft threshold, other host activity and shared disk caches may affect latency. The lowest sampled Windows free space was 46.65 GiB against a 20 GiB reserve. The run finished before the scheduled backup. [Environment](evidence/final-performance/environment.json) records sample coverage.

API times cover a complete answer. SQL times describe query activity within it and must not be added to response times. Search used MySQL. No external search or cache service was connected. Browser timings measure visible content or checkout press to confirmation, with mobile CPU throttled fourfold. Repeat visits are separate from the first-visit verdict. Browser dashboard dates follow the framework's dataset alignment. The full results include request counts and layout shifts. No remote network or physical phone was measured.

The driver targeted 100 API or 200 checkout samples and at least ten seconds per case. It stopped starting new iterations at 100 seconds. The 90-day admin cases yielded 49, 77 and 65 samples. P95 requires 20 observations and P99 requires 100. Each pass requires zero failures and a P95 strictly under the target. Reported percentiles come from the framework summaries. The driver does not retain individual timings for independent percentile recomputation. Case verdicts were recalculated from those summaries.

## Reproduction and decision

Follow the [evidence instructions](evidence/final-performance/README.md). Sequential browsing and checkout writes change the lab during the experiment. For any future comparison, restore the same approved initial dataset and preserve the group order, resource limits and cache treatment. Historical shared-server and smaller rehearsal measurements are excluded. The results support investigating long-range reporting and mobile first visits. Migration 020 was not part of this baseline.

## Separate comparison with Migration 020

On 31 December 2026 the dashboard cases were measured again on the disposable database, without and with Migration 020 ([report and data](evidence/full-scale-migration-020/README.md)). With 020, 39 of 45 dashboard cases passed, compared with 37 of 45 in the run immediately before it. The largest store's 90-day sales report met its target. Six administrator analytics cases still missed theirs.

The figures of that comparison must not be mixed with the tables on this page. It used about 30 samples per slow case instead of up to 100 and ran on another day. Its own run without 020 passed 37 cases, not 38, which shows how much results near the target vary between runs. Migration 020 has not been deployed to the shared database.

## All cases

### Store and catalogue API

| Case | Clients or device | n | Median ms | P95 ms | Target ms | Failed requests or visits | Verdict |
|---|---|---:|---:|---:|---:|---:|---|
| Store page, large store | 1 | 1,867 | 4.85 | 7.35 | 1000 | 0 | passed |
| Store page, large store | 4 | 3,678 | 10.33 | 14.44 | 1000 | 0 | passed |
| Store page, large store | 8 | 4,201 | 18.25 | 24.85 | 1000 | 0 | passed |
| Store page, medium store | 1 | 2,012 | 4.53 | 6.67 | 1000 | 0 | passed |
| Store page, medium store | 4 | 3,812 | 9.79 | 14.55 | 1000 | 0 | passed |
| Store page, medium store | 8 | 4,003 | 19.08 | 26.70 | 1000 | 0 | passed |
| Store page, small store | 1 | 2,008 | 4.58 | 6.58 | 1000 | 0 | passed |
| Store page, small store | 4 | 3,917 | 9.67 | 13.85 | 1000 | 0 | passed |
| Store page, small store | 8 | 4,317 | 17.91 | 23.82 | 1000 | 0 | passed |
| Product page | 1 | 3,918 | 2.34 | 3.72 | 1000 | 0 | passed |
| Product page | 4 | 8,215 | 4.61 | 6.87 | 1000 | 0 | passed |
| Product page | 8 | 11,483 | 6.82 | 9.69 | 1000 | 0 | passed |
| Newest products of the home page | 1 | 992 | 9.79 | 11.55 | 1000 | 0 | passed |
| Newest products of the home page | 4 | 2,202 | 17.47 | 22.86 | 1000 | 0 | passed |
| Newest products of the home page | 8 | 2,160 | 23.84 | 71.70 | 1000 | 0 | passed |
| Store directory | 1 | 2,516 | 3.73 | 5.20 | 1000 | 0 | passed |
| Store directory | 4 | 4,500 | 8.69 | 11.78 | 1000 | 0 | passed |
| Store directory | 8 | 4,386 | 12.54 | 48.61 | 1000 | 0 | passed |

### Search API

| Case | Clients or device | n | Median ms | P95 ms | Target ms | Failed requests or visits | Verdict |
|---|---|---:|---:|---:|---:|---:|---|
| Search, common word | 1 | 581 | 16.63 | 19.37 | 2000 | 0 | passed |
| Search, common word | 4 | 1,124 | 34.38 | 46.72 | 2000 | 0 | passed |
| Search, common word | 8 | 1,031 | 85.89 | 101.94 | 2000 | 0 | passed |
| Search, exact name | 1 | 424 | 23.17 | 26.01 | 2000 | 0 | passed |
| Search, exact name | 4 | 824 | 47.39 | 62.85 | 2000 | 0 | passed |
| Search, exact name | 8 | 621 | 110.01 | 214.12 | 2000 | 0 | passed |
| Search, no match | 1 | 763 | 12.70 | 15.23 | 2000 | 0 | passed |
| Search, no match | 4 | 1,517 | 25.14 | 36.83 | 2000 | 0 | passed |
| Search, no match | 8 | 1,350 | 73.12 | 90.93 | 2000 | 0 | passed |
| Filter by price | 1 | 743 | 13.12 | 15.10 | 2000 | 0 | passed |
| Filter by price | 4 | 1,579 | 24.39 | 30.55 | 2000 | 0 | passed |
| Filter by price | 8 | 1,541 | 61.75 | 83.11 | 2000 | 0 | passed |

### Checkout API

| Case | Clients or device | n | Median ms | P95 ms | Target ms | Failed requests or visits | Verdict |
|---|---|---:|---:|---:|---:|---:|---|
| 1 item | 1 | 903 | 7.98 | 11.50 | 1000 | 0 | passed |
| 1 item | 4 | 1,804 | 15.41 | 21.94 | 1000 | 0 | passed |
| 1 item | 8 | 2,246 | 25.50 | 38.48 | 1000 | 0 | passed |
| 3 items from 3 stores | 1 | 544 | 11.93 | 16.30 | 1000 | 0 | passed |
| 3 items from 3 stores | 4 | 700 | 26.91 | 140.52 | 1000 | 0 | passed |
| 3 items from 3 stores | 8 | 1,042 | 53.28 | 135.43 | 1000 | 0 | passed |
| 10 items | 1 | 283 | 19.86 | 29.77 | 1000 | 0 | passed |
| 10 items | 4 | 336 | 93.80 | 151.25 | 1000 | 0 | passed |
| 10 items | 8 | 335 | 189.79 | 538.89 | 1000 | 0 | passed |
| 3 items, all clients the same products | 4 | 669 | 28.92 | 152.13 | 1000 | 0 | passed |
| 3 items, all clients the same products | 8 | 693 | 100.40 | 200.79 | 1000 | 0 | passed |

### Admin and merchant API

| Case | Clients or device | n | Median ms | P95 ms | Target ms | Failed requests or visits | Verdict |
|---|---|---:|---:|---:|---:|---:|---|
| Admin analytics page, 7 days | 1 | 100 | 306.54 | 336.47 | 2000 | 0 | passed |
| Admin analytics page, 7 days | 4 | 100 | 1,501.69 | 1,902.67 | 2000 | 0 | passed |
| Admin analytics page, 7 days | 8 | 100 | 3,082.96 | 3,377.18 | 2000 | 0 | failed |
| Merchant sales, large store, 7 days | 1 | 241 | 41.18 | 44.96 | 2000 | 0 | passed |
| Merchant sales, large store, 7 days | 4 | 444 | 89.55 | 115.37 | 2000 | 0 | passed |
| Merchant sales, large store, 7 days | 8 | 351 | 217.45 | 294.87 | 2000 | 0 | passed |
| Merchant sales, medium store, 7 days | 1 | 2,576 | 3.51 | 5.39 | 2000 | 0 | passed |
| Merchant sales, medium store, 7 days | 4 | 4,854 | 7.94 | 10.64 | 2000 | 0 | passed |
| Merchant sales, medium store, 7 days | 8 | 6,229 | 12.34 | 16.32 | 2000 | 0 | passed |
| Merchant sales, small store, 7 days | 1 | 2,622 | 3.38 | 5.62 | 2000 | 0 | passed |
| Merchant sales, small store, 7 days | 4 | 5,332 | 7.20 | 9.67 | 2000 | 0 | passed |
| Merchant sales, small store, 7 days | 8 | 6,550 | 11.85 | 15.70 | 2000 | 0 | passed |
| Admin analytics page, 30 days | 1 | 100 | 751.59 | 827.64 | 2000 | 0 | passed |
| Admin analytics page, 30 days | 4 | 100 | 2,556.87 | 2,895.39 | 2000 | 0 | failed |
| Admin analytics page, 30 days | 8 | 100 | 5,716.24 | 7,109.02 | 2000 | 0 | failed |
| Merchant sales, large store, 30 days | 1 | 100 | 149.80 | 216.64 | 2000 | 0 | passed |
| Merchant sales, large store, 30 days | 4 | 116 | 349.49 | 416.56 | 2000 | 0 | passed |
| Merchant sales, large store, 30 days | 8 | 100 | 897.48 | 1,003.12 | 2000 | 0 | passed |
| Merchant sales, medium store, 30 days | 1 | 1,371 | 6.92 | 8.93 | 2000 | 0 | passed |
| Merchant sales, medium store, 30 days | 4 | 3,083 | 12.46 | 16.68 | 2000 | 0 | passed |
| Merchant sales, medium store, 30 days | 8 | 3,031 | 20.19 | 52.31 | 2000 | 0 | passed |
| Merchant sales, small store, 30 days | 1 | 1,512 | 6.31 | 7.98 | 2000 | 0 | passed |
| Merchant sales, small store, 30 days | 4 | 3,134 | 12.29 | 16.32 | 2000 | 0 | passed |
| Merchant sales, small store, 30 days | 8 | 2,878 | 19.61 | 58.26 | 2000 | 0 | passed |
| Admin analytics page, 90 days | 1 | 49 | 2,033.22 | 2,157.81 | 2000 | 0 | failed |
| Admin analytics page, 90 days | 4 | 77 | 5,307.96 | 5,989.89 | 2000 | 0 | failed |
| Admin analytics page, 90 days | 8 | 65 | 12,984.43 | 14,781.87 | 2000 | 0 | failed |
| Merchant sales, large store, 90 days | 1 | 100 | 508.19 | 550.67 | 2000 | 0 | passed |
| Merchant sales, large store, 90 days | 4 | 100 | 1,079.32 | 1,204.37 | 2000 | 0 | passed |
| Merchant sales, large store, 90 days | 8 | 100 | 2,775.00 | 3,349.15 | 2000 | 0 | failed |
| Merchant sales, medium store, 90 days | 1 | 555 | 17.73 | 19.83 | 2000 | 0 | passed |
| Merchant sales, medium store, 90 days | 4 | 1,190 | 32.27 | 45.32 | 2000 | 0 | passed |
| Merchant sales, medium store, 90 days | 8 | 763 | 95.96 | 186.71 | 2000 | 0 | passed |
| Merchant sales, small store, 90 days | 1 | 605 | 16.12 | 18.45 | 2000 | 0 | passed |
| Merchant sales, small store, 90 days | 4 | 1,271 | 30.42 | 42.17 | 2000 | 0 | passed |
| Merchant sales, small store, 90 days | 8 | 952 | 90.65 | 103.16 | 2000 | 0 | passed |
| Merchant orders, large store | 1 | 3,264 | 2.72 | 4.35 | 2000 | 0 | passed |
| Merchant orders, large store | 4 | 5,709 | 6.70 | 9.02 | 2000 | 0 | passed |
| Merchant orders, large store | 8 | 6,597 | 11.72 | 15.64 | 2000 | 0 | passed |
| Merchant orders, medium store | 1 | 3,406 | 2.60 | 4.11 | 2000 | 0 | passed |
| Merchant orders, medium store | 4 | 5,976 | 6.35 | 8.84 | 2000 | 0 | passed |
| Merchant orders, medium store | 8 | 6,898 | 11.16 | 14.63 | 2000 | 0 | passed |
| Merchant orders, small store | 1 | 3,293 | 2.65 | 4.41 | 2000 | 0 | passed |
| Merchant orders, small store | 4 | 6,003 | 6.30 | 8.66 | 2000 | 0 | passed |
| Merchant orders, small store | 8 | 6,810 | 11.26 | 15.59 | 2000 | 0 | passed |

### Desktop and emulated mobile

| Case | Clients or device | n | Median ms | P95 ms | Target ms | Failed requests or visits | Verdict |
|---|---|---:|---:|---:|---:|---:|---|
| Home page | desktop | 30 | 480.90 | 554.10 | 1000 | 0 | passed |
| Store page, large store | desktop | 30 | 456.35 | 486.60 | 1000 | 0 | passed |
| Product page | desktop | 30 | 436.90 | 514.70 | 1000 | 0 | passed |
| Search, common word | desktop | 30 | 445.80 | 483.50 | 2000 | 0 | passed |
| Merchant overview, large store | desktop | 30 | 480.40 | 730.70 | 2000 | 0 | passed |
| Merchant sales, large store, 30 days | desktop | 30 | 600.95 | 733.60 | 2000 | 0 | passed |
| Admin analytics, 30 days | desktop | 30 | 1,211.25 | 1,361.80 | 2000 | 0 | passed |
| Checkout: from the press to the confirmation | desktop | 30 | 46.30 | 74.10 | 1000 | 0 | passed |
| Home page | mobile | 30 | 889.65 | 1,023.70 | 1000 | 0 | failed |
| Store page, large store | mobile | 30 | 810.40 | 857.00 | 1000 | 0 | passed |
| Product page | mobile | 30 | 655.45 | 680.90 | 1000 | 0 | passed |
| Search, common word | mobile | 30 | 789.05 | 966.40 | 2000 | 0 | passed |
| Merchant overview, large store | mobile | 30 | 822.25 | 941.70 | 2000 | 0 | passed |
| Merchant sales, large store, 30 days | mobile | 30 | 995.60 | 1,064.90 | 2000 | 0 | passed |
| Admin analytics, 30 days | mobile | 30 | 1,601.45 | 1,861.30 | 2000 | 0 | passed |
| Checkout: from the press to the confirmation | mobile | 30 | 166.10 | 254.40 | 1000 | 0 | passed |
