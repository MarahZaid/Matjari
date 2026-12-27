# P18 · Products and inventory

[Raw results](results.json) · [Regression output](regression.txt) · [P17 demonstrations](../p17/README.md)

## Live check from the repository root

```bash
python3 -B database/experiments/p18/show.py
python3 -B database/experiments/p17/show.py
```

These commands validate and display saved evidence. To collect fresh T01 and T02 evidence, run the following in WSL with Python 3.12 and Docker Desktop. Confirm the active Linux data disk is on D: and the image digest pinned in P17 is cached. Allow several minutes for startup and loading.

```bash
mkdir -p /mnt/d/MatjariDB102
python3 -B database/experiments/p18/measure.py
```

Pass the printed run directory's results.json as the argument to p18/show.py to check the new run. The P17 isolation helper names the container with a p17 prefix and verifies its removal with its anonymous data volume. No P17 workloads run. The loader reuses P9 seed 28102, checks TSV hashes or regenerates missing inputs, loads all five files without warnings and checks row counts and reserved stock. P9's scoped schema subset includes 001–003 and 005–009. No shared connection or production DDL is involved.

## Measurement boundaries

**T01.** After adding 010, warm each of 12 synthetic catalogue and inventory SELECT shapes once. Reset the digest summary only on the disposable server. Rotate the workload order for seven passes. Query performance_schema.events_statements_summary_by_digest from a separate connection without a selected database. Restrict to p18 SELECTs and exact workload sample SQL. Require seven successful calls per shape. Order by AVG_TIMER_WAIT descending (picoseconds divided by 10⁹ gives ms), then digest. Retain all 12 ranks. Run EXPLAIN ANALYZE for the first ten after the snapshot. Each sql field includes literal representative parameters. Timings reflect SQL execution under these parameters, including a substring search control. The plans are separate executions. Mean rows examined come from SUM_ROWS_EXAMINED divided by calls.

**T02.** Use the same MySQL 8.4.13 instance, 512 MiB buffer pool and 100,000 products. ANALYZE each arm, warm the identical store-1 page once and measure 15 reads. Add only migration 010 between arms. Compare the 21 ordered rows and SHA-256 of every product column before and after each arm. Allocation uses mysql.innodb_index_stats size in pages multiplied by @@innodb_page_size. It measures reserved index space.

Insert 500 copied rows with new IDs and SKUs, then independently toggle active on 500 existing rows. Require 500 changed rows each time. Measure each statement between server NOW(6) markers inside a transaction, then roll back. Discard two warm-ups, report the median of seven intervals. These numbers include the INSERT SELECT source scan and statement maintenance, excluding commit and rollback. Fixed before/after order, caches, background activity and single-host variability limit attribution. No sustained throughput or full-scale response claim follows.

## Integrated regression

```bash
npm --prefix apps/api test
npm --prefix apps/web test
npm --prefix apps/web run lint
npm --prefix apps/web run build -- --outDir "$(mktemp -d)/dist"
git diff --check
```

The API suite requires localhost listeners. The sandbox initially denied binding, then 384/384 passed with loopback access. Web tests passed 13/13. Build passed. ESLint failed on the existing cart effect and customer page exports with one additional cleanup warning. See regression.txt. The application and migrations are unchanged. No shared-system acceptance or 50-million-row test ran.

## T02 · Show the cost of migration 010

[Recorded index comparison](index.json) for ix_products_store_active_newest (tenant_id, store_id, active, created_at DESC, id DESC).

| Same operation | Without | With |
|---|---:|---:|
| Store 1 newest 21, mean ms | 62.547 | 0.585 |
| Rows examined per call | 22,176 | 21 |
| Candidate allocated bytes | 0 | 4,734,976 |
| Insert 500, median ms | 23.711 | 252.928 |
| Toggle active on 500, median ms | 13.043 | 77.046 |

The original store/SKU lookup read 22,155 rows and sorted 20,803 active matches before returning 21. The new range scan returned the same page directly in index order. The plan's 22,155 lookup rows and the statement counter's 22,176 examined rows measure different stages. Adding the index cost 4,734,976 allocated bytes (289 16-KiB pages). Other index allocations varied slightly. Both write batches slowed down. The additional index requires an entry per insert and moving entries when active changes. Samples varied substantially, particularly the indexed insert at 68.459–1,454.256 ms. Do not attribute the whole difference to the index alone.

**Run history.** The later 12-query window on that first instance contained an impossible mean for newest (15,811,494,813 ms in a run under six minutes). The entire ranking window was discarded. index.json preserves the two earlier, separate 15-call read windows and writes plus a diagnostic value. Their read plans independently show the change in access path. The focused retry below rebuilds only the indexed workload. The revised runner checks mean against total, maximum and monotonic elapsed time and rejects entire inconsistent windows up to a three-attempt limit.

```bash
python3 -B database/experiments/p18/measure.py --ranking-only
```

## T01 · Ten slowest digests in the indexed laboratory workload

The table below supersedes the T01 and T02 gaps in the historical P17 audit. These are the slowest of 12 TM2 workload shapes. The [JSON](results.json) contains the full ranking, exact SELECT samples, timers and ten executed plans. Read rows examined as the statement average. Iterator counts in the explanations are from EXPLAIN ANALYZE.

| Rank and query | Mean ms | Examined | Why this plan costs time |
|---|---:|---:|---|
| 1 · Text search | 120.679 | 100,021 | Leading-wildcard Coffee predicates on name or description scanned all 100,000 products. The sort received 34,648 matches. This is the SQL control, not Elasticsearch. |
| 2 · Inventory page | 80.608 | 44,884 | Starting from store products caused 22,155 inventory key probes. The sort processed 21,709 joined rows to retain 1,020 and discard the first 1,000. |
| 3 · Global recent | 67.819 | 100,021 | No tenant/store equality prefix for the newest index. The scan read 100,000 and sorted 93,987 active candidates for 21 results. |
| 4 · Availability | 53.969 | 22,210 | Store/SKU lookup produced 22,155 rows. Price sorting took 20,803 active inputs before 28 stock probes yielded 21 matches. |
| 5 · Category counts | 49.206 | 22,162 | The store lookup filtered down to 20,803 rows. Temporary aggregation condensed them into seven groups. The final seven-row sort was small. |
| 6 · Price | 48.957 | 22,176 | The selected store key lacked currency and price ordering. Filtering 22,155 rows left 18,741 EUR candidates for the price sort. |
| 7 · Alphabetical | 43.793 | 22,176 | The store/SKU lookup could not return name order. The top-21 sort consumed 20,803 active products. |
| 8 · Low stock | 39.516 | 21,729 | The scope index found 21,709 rows. Computing on-hand minus reserved per row left 3,524 for sorting by availability. |
| 9 · Stock totals | 32.623 | 21,709 | The sums needed both quantity columns from every scoped inventory row. Aggregation could not stop at a page boundary. |
| 10 · Missing inventory | 1.957 | 3,435 | Ordered primary scan visited 2,829 products. The antijoin probed inventory 626 times to find 20 gaps. |

**Live explanation.** Show the sorting metric and the first plan, then contrast the store-specific newest page before and after 010. The indexed newest page was rank 11 at 0.660 ms in the separate T01 window. Use the 15-call paired comparison above for T02. Group evidence still needs full-scale workflows, response times and tenant denial on the integrated dataset.
