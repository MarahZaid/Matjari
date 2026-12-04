# Measured results and limitations

Run 2026-12-04 on a fresh, script-owned, socket-only MySQL 8.4.13 instance. [Raw evidence](evidence/run.json) includes SQL, all five wall-clock samples, EXPLAIN ANALYZE trees, index inventory, Performance Schema counters, settings and the captured deadlock report. The server uses a 32 MiB buffer pool, default durability settings shown in the evidence, and an isolated temporary datadir. This is a single synthetic run, not a production baseline; cache, optimizer statistics, OS scheduling and host load matter. The queries are the SQL shapes used by administration and directory routes; timings exclude HTTP and unrelated query stages. The candidate indexes were created only in the disposable database. Baseline → candidate timings are medians of five client wall-clock samples, in milliseconds. EXPLAIN ANALYZE executes the query separately.

| Query | Before ms | After ms | Diagnosis |
|---|---:|---:|---|
| Unfiltered recent audit page | 27.857 | 0.822 | baseline scans and sorts 50,000 audit rows; candidate reverse-scans time index |
| Tenant-filtered recent audit page | 0.509 | 0.595 | existing tenant/time index already helps |
| Name-sorted directory first page, empty search | 26.765 | 0.617 | baseline scans/sorts stores; status/name candidate can stop early |
| First directory page, substring `special` | 24.687 | 0.670 | ordered index finds enough early matches in this distribution; substring itself is not seekable |
| Directory count, substring `special` | 23.484 | 50.841 | must count all matches; candidate plan can be worse |
| Admin user search `%999%` | 5.705 | 6.293 | leading wildcard still scans; neither candidate targets it |

Results should not be interpreted as end-to-end endpoint latency: each endpoint may issue an additional exact count or other queries. In particular, the directory's exact count is a remaining bottleneck even when its page gets faster. Unpaginated tenant/admin lists, deep OFFSET pages, leading-wildcard searches and category/newest variants need workload-specific evaluation. These two indexes remain [review-only proposals](../../database/migrations/004_proposed_db102_query_indexes.sql), not a shared deployment.

## Bulk loading and footprint

100,200 rows loaded in 3.099 s = 32,331.0 rows/s. mysql2 multi-row INSERT batches of 500, autocommit; indexes and FKs enabled; excludes schema setup and category seeds. The mix is 200 tenants, 10,000 users, 10,000 memberships, 30,000 stores and 50,000 audit rows; nine category rows are created during schema setup and excluded from load rate. Rows are generated in memory and sent in 500-row multi-value INSERT batches with autocommit, existing unique/secondary indexes and FKs enabled; elapsed time includes client construction/transmission and commits, not DDL. This is one batched method, not a comparison with LOAD DATA or an optimized production loader.

| Table | Exact synthetic rows | Data bytes | Secondary index bytes | Combined allocated bytes/row |
|---|---:|---:|---:|---:|
| audit_logs | 50,000 | 4,734,976 | 4,227,072 | 179.2 |
| store_categories | 9 | 16,384 | 16,384 | 3640.9 |
| store_media | 0 | 16,384 | 0 | n/a |
| stores | 30,000 | 3,686,400 | 6,356,992 | 334.8 |
| tenant_memberships | 10,000 | 1,589,248 | 245,760 | 183.5 |
| tenants | 200 | 16,384 | 16,384 | 163.8 |
| users | 10,000 | 1,589,248 | 491,520 | 208.1 |

Sizes are InnoDB allocated data and secondary-index lengths after ANALYZE, before candidate indexes. Exact row counts are known from this generator; `information_schema.TABLE_ROWS` in the raw evidence is an estimate. Small-table minimum allocation, clustered primary-key pages, row data, free space and page fill make bytes/row approximate. Server logs, binlogs, temp space, backups and replicas are excluded. See the index report for candidate sizes and write costs.

Existing generators are deterministic (seed 42) and skew tenant assignments. `generate_admin_seed.py` creates 198 tenants and 997 stores; `generate_users_memberships.py` creates 99,998 users and 19,998 memberships, including one owner per generated tenant. Their fixed ID ranges, in-memory membership lists, fixed output under `~/matjari_seed`, and baseline assumptions are suitable for a bounded lab, not resumable multi-million generation or concurrent runs. `generate_loading_benchmark.py` consumes a fixed 10,000-row file and produces SQL targeting `matjari_bench` and a server-side import path; it was not run, because it could touch an existing teammate benchmark. Use a fresh temporary instance, streaming generation, checkpointed ranges, verified FK order, disk forecasts and controlled concurrency for scale. This experiment's separate generator does not modify those files.

## Cold InnoDB buffer-pool reads

Before each query the script cleanly restarts its own server with buffer-pool load disabled. It measures the application's tenant-store list including the optional category join; page reads are the delta in global `Innodb_buffer_pool_reads` during the query. OS cache was **not** cleared, so these are cold InnoDB-buffer-pool measurements, not cold physical-disk measurements. Startup/background reads can contribute; EXPLAIN ANALYZE is collected afterward on a warmed buffer pool.

| Tenant | Returned stores | Wall ms | InnoDB pages read |
|---|---:|---:|---:|
| Small | 75 | 30.234 | 83 |
| Large | 15,000 | 133.711 | 134 |

The actual list is unpaginated: the large tenant returns and sorts all its stores, with a category lookup per row in the recorded plan. Pagination and a tenant/name index are candidates for future measured changes, not implemented silently here.

## Concurrency and recovery

Eight simultaneous workers exercise four independent pairs of membership rows. Reverse first-lock order plus a barrier creates four cycles: four commits, four 1213 deadlocks, zero 1205 timeouts. Ascending user-id order commits all eight with zero deadlocks and zero timeouts. A second forced-deadlock run exercises the actual retry helper: four 1213 retries, eight eventual commits, zero final 1213/1205 failures. All tested role invariants held. This is a deliberately constructed multi-row administration scenario, not an existing bulk API route, and it does not establish universal deadlock freedom. `SHOW ENGINE INNODB STATUS` captures the latest deadlock in the raw evidence.

Actual API requests against the same MySQL instance produced one 200 and one 409 for concurrent last-owner demotions, with one active owner remaining; the successful membership change generated one audit row. Self-disable and last-owner disable returned 409, a wrong-tenant edit returned 403, and an unchanged store edit generated no extra audit. A database trigger forcing the audit insert to fail made store edit/create, membership change, tenant status change and cover delete return 500 with the corresponding data unchanged. The isolated process crash test retained its committed audit row and rolled back its uncommitted row on restart; it does not simulate power loss. See [transaction matrix](transactions.md) for scope and remaining gaps.
