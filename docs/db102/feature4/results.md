# Feature 4 · Measured DB102 results

**All five pilots completed on the same 19,060-record input.** The strongest dashboard improvements came from covering indexes for date-filtered event and order queries. Consistent lock ordering eliminated the deliberate cycle in the eight-worker schedule. Neither finding establishes service latency or performance at 50 million records.

## Basis of comparison

The [evidence guide](README.md) identifies the scripts and raw reports at `d9120bf`. All five JSON reports have matching migration fingerprints, seed 42, batch size 500 and seven input manifests. Across ten disposable server runs, MySQL `8.0.46-0ubuntu0.24.04.6` reported zero loading warnings. The reports record successful integrity checks, server cleanup and input removal. Node.js was `v26.15.0`.

Tables display milliseconds to three decimals, rates to two decimals and percentage changes to one decimal unless indicated. Counts and byte totals are exact. The linked JSON retains the original floating-point values. Calculations use unrounded measurements. Offline tests check the harness separately.

## T01 · Query processing

[T01 raw plans and samples](evidence/query-pilot-13cd4073-029d-45e7-827b-558bf84c926a.json) under `baseline.variants` cover seven application shapes and twelve variants. Each had one warm-up and ten timed prepared executions on the same connection. The 120 timings include socket delivery and decoding. Both EXPLAIN forms were captured separately. Rows examined are Performance Schema statement totals divided by ten and can include temporary results.

| Query | Median ms | Min ms | Max ms | Examined/run | Access and selected keys |
| --- | ---: | ---: | ---: | ---: | --- |
| Q1-7 Events by type, 7d | 0.724 | 0.629 | 1.624 | 489 | range `ix_events_time` |
| Q1-30 Events by type, 30d | 2.140 | 1.829 | 2.515 | 2,103 | range `ix_events_time` |
| Q1-90 Events by type, 90d | 3.049 | 2.805 | 3.441 | 10,006 | Table scan |
| Q1-all Events by type, all | 3.145 | 2.945 | 3.465 | 10,006 | Table scan |
| Q2-7 Daily activity, 7d | 0.537 | 0.434 | 0.845 | 490 | Covering range `ix_events_time` |
| Q2-30 Daily activity, 30d | 1.139 | 1.004 | 1.505 | 2,127 | Covering range `ix_events_time` |
| Q2-90 Daily activity, 90d | 2.605 | 2.419 | 3.220 | 6,057 | Covering range `ix_events_time` |
| Q3 Customer count | 0.359 | 0.309 | 0.543 | 1,000 | Table scan |
| Q4 Order statuses | 1.324 | 1.214 | 1.651 | 5,006 | Table scan |
| Q5 Sales by currency | 1.464 | 1.352 | 1.936 | 5,002 | Table scan |
| Q6 Profile | 0.182 | 0.105 | 0.360 | 1 | const `PRIMARY` → const `uq_customers_user` |
| Q7 Addresses | 0.175 | 0.125 | 0.303 | 4 | const `uq_customers_user` → ref `ix_addresses_customer` |

Event windows ended June 30, 2026. Q3 counted registrations from January 1–15. Q4 and Q5 used June orders. Q5 sums non-cancelled order amounts separately by currency and does not verify payments. Customer reads used synthetic user 42.

Five variants scanned their entire base table. Across the measured executions, 90 temporary tables were created and none spilled to disk. Q3 estimated 111 qualifying customers and returned a count of 505. The order filters estimated 553 and 460 qualifying rows against 1,035 and 864 observed. Q2 already used a covering timestamp index. These observations motivated testing date-first covering indexes and an alternative event grouping order.

## T02 · Indexing

[T02 raw runs and comparisons](evidence/index-pilot-11acdc46-9780-4c73-b2d7-54cd02d85ae2.json) contain 60 variant measurements and both plan formats for each. The five fresh instances used the same inputs and query parameters. All result hashes matched T01. The comparison baseline is **T02 B0**. Its timings differ from the earlier T01 run.

The original schema declares 50 indexes. B0's inventory lists 52 including `fk_movements_actor` and `fk_movements_product` on `inventory_movements`. Each candidate inventory lists 53. The two foreign-key support indexes explain the difference between declared and observed totals.

| Candidate | Added index | Plan finding |
| --- | --- | --- |
| B1 | `events(event_time, event_type)` | Covering ranges for Q1 windows and Q2 90d, full covering scan for Q1 all |
| B2 | `orders(placed_at, status, currency, total_amount)` | Covering ranges for Q4 and Q5 |
| B3 | `customers(created_at)` | Covering range for Q3 |
| B4 | `events(event_type, event_time)` | Full covering scans for Q1 90d and all, avoiding temporary aggregation and sorting |

The table includes every variant where the candidate key was selected. Improvement is 100 × (B0 median − candidate median) / B0 median.

| Candidate | Variant | B0 ms | Candidate ms | Improvement | Examined/run before → after |
| --- | --- | ---: | ---: | ---: | ---: |
| B1 | Q1-7 | 0.732 | 0.441 | 39.7% | 489 → 489 |
| B1 | Q1-30 | 2.151 | 0.992 | 53.9% | 2,103 → 2,103 |
| B1 | Q1-90 | 3.008 | 2.256 | 25.0% | 10,006 → 5,973 |
| B1 | Q1-all | 3.155 | 2.789 | 11.6% | 10,006 → 10,006 |
| B1 | Q2-90 | 2.638 | 2.563 | 2.8% | 6,057 → 6,057 |
| B2 | Q4 | 1.277 | 0.747 | 41.5% | 5,006 → 1,041 |
| B2 | Q5 | 1.491 | 0.708 | 52.5% | 5,002 → 1,037 |
| B3 | Q3 | 0.248 | 0.157 | 36.7% | 1,000 → 505 |
| B4 | Q1-90 | 3.008 | 1.956 | 35.0% | 10,006 → 10,000 |
| B4 | Q1-all | 3.155 | 1.668 | 47.1% | 10,006 → 10,000 |

B1 improved Q1 30d despite the same number of examined rows. B4 read all 10,000 index entries for Q1 90d but eliminated the sort and temporary table. B4 was unused for short windows and all trends. B1 was unused for Q2 7d and 30d. Q2 7d was 73.6% slower in B1 with the original key still selected, illustrating the risk of attributing all timing differences to a new index.

### Write and storage costs

Creation time covers an empty table. INSERT covers one committed load of the affected table. UPDATE is the median of ten rolled-back key-changing statements after a warm-up, using 500 event or order rows or 100 customer rows. Each timing pair starts with B0.

| Run | Creation ms | INSERT ms | UPDATE ms | UPDATE change | Allocated index bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| B1 | 19.940 | 347.737 → 288.138 | 4.309 → 6.136 | +42.4% | 2,899,968 → 3,440,640 |
| B2 | 21.072 | 250.872 → 223.884 | 3.434 → 5.472 | +59.4% | 1,114,112 → 1,392,640 |
| B3 | 19.812 | 23.475 → 28.612 | 0.621 → 0.916 | +47.4% | 49,152 → 98,304 |
| B4 | 17.375 | 347.737 → 326.977 | 4.309 → 6.595 | +53.0% | 2,899,968 → 3,440,640 |

Allocated data bytes were unchanged. Index figures are table-level allocation estimates. All four indexed-column updates cost more. Total loading time varied from 618.689 to 754.169 ms across the five runs. One load per configuration cannot establish an INSERT advantage. Retest B1 and B2 with realistic read/write frequencies. Compare B4 separately if historical queries dominate. No deployment decision follows from these trials.

## T03 · Bulk loading

[T03 raw loader evidence](evidence/bulk-pilot-fe358945-c8cc-42af-b137-3af4b2fd4f65.json) records 72.998214 ms to generate 1,479,466 bytes of TSV once. The two methods consumed identical verified rows on separate fresh instances with constraints enabled. Load time excludes generation and schema setup.

| Method | Load ms | Rows/s | Warnings | Data bytes | Index bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Parameterized INSERT, batches of 500 | 809.366 | 23,549.30 | 0 | 3,686,400 | 4,308,992 |
| Server-side LOAD DATA INFILE | 565.978 | 33,676.24 | 0 | 3,686,400 | 4,308,992 |

The elapsed-time ratio was 1.4300× in favor of LOAD DATA. The allocation totals cover the seven loaded tables. They exclude server workspace, logs and backups. A single comparison cannot predict sustained throughput. See the [scale plan](large-data-plan.md).

## T04 · Transaction boundaries

[T04 session timeline](evidence/transaction-pilot-65912045-d969-4d27-bbbf-6166ef40109a.json) records two verified connections. The harness grouped the customer phone upsert and ownership-scoped address edit in a transaction. The application handlers issue individual statements. For the isolation tests the writer committed between two ordinary address-list reads in the reader's transaction.

| Scenario | First observation | After writer action | After transaction boundary |
| --- | --- | --- | --- |
| Atomic rollback | Pending phone visible only to A | Address 1043 belongs to user 43, update affected 0 rows | Explicit rollback preserved SQL NULL phone and original labels |
| Atomic commit | B saw no pending change | Owned address 1042 update affected 1 row | B saw the new phone and label together |
| READ COMMITTED | Address 1042 | T04 alternate | T04 alternate |
| REPEATABLE READ | Address 1042 | Address 1042 | T04 alternate |

The phone upsert reported two affected rows for one changed duplicate-key record. Only READ COMMITTED exposed the second committed label during the same reader transaction. All four scenarios verified ownership and restored original contents, including the phone omitted from the generated hashes.

## T05 · Lock contention and recovery

[T05 waits, attempts and label snapshots](evidence/concurrency-pilot-0f90708d-6e32-4806-ac2f-95ebbb235651.json) records one observer and eight worker connections. A–C used two workers each. D1 and D2 used four disjoint pairs over three rounds each. Wait counts are the confirmed primary-key blocker/waiter edges at the scheduled observation points. Latency covers a logical transaction including any retries. p95 uses nearest rank.

| Schedule | Wait edges | Attempts | Commits / logical | 1213 | Retries | Median ms | p95 ms | Elapsed ms | Commits/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A Row wait | 1 | 2 | 1 / 2 | 0 | 0 | 7.867 | 8.150 | 10.253 | 97.53 |
| B Opposite | 1 | 2 | 1 / 2 | 1 | 0 | 5.759 | 7.524 | 10.727 | 93.22 |
| C Ascending | 1 | 2 | 2 / 2 | 0 | 0 | 5.921 | 7.550 | 9.045 | 221.11 |
| D1 Opposite + retry | 12 | 36 | 24 / 24 | 12 | 12 | 28.228 | 52.578 | 161.200 | 148.88 |
| D2 Ascending | 12 | 24 | 24 / 24 | 0 | 0 | 11.432 | 17.497 | 51.065 | 469.99 |

- A recorded connection 9 waiting for 8 on key 1042. Acquisition took 5.583 ms. The waiter intentionally rolled back.
- B recorded the initial wait on 1042 and worker 2 as the 1213 victim. The survivor committed. The JSON includes an InnoDB deadlock excerpt.
- C recorded a wait on key 42. Both workers committed in ascending lock order.
- D1 recorded workers 2, 4, 6 and 8 as victims in each round. All 12 recovered on the first whole-transaction retry. No 1205 timeout was demonstrated.
- D2 retained 12 observed waits but recorded zero deadlocks. Median latency fell 59.5% and observed throughput was 3.16× D1. D1 deliberately creates cycles and includes retry backoff.

All five schedules verified committed tokens on both addresses, unchanged control customer 43, restored fixtures and no remaining observed waits. The experiment demonstrates prevention of this particular cycle. It does not estimate production deadlock rates. Two observations in A–C and 24 per D workload provide limited information about tail latency.

## Submission limits

These controlled runs do not measure sustained load, HTTP latency, browser rendering or shared-schema compatibility. Host CPU, RAM and storage details are absent from the five reports. The [checklist](checklist.md) separates the completed pilot evidence from outstanding team and integration work.
