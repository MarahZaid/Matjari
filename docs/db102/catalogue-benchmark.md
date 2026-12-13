# P9–P10 Catalogue benchmarks

## Evidence and isolation

The 10,000-product correctness gate ran before the 100,000-product campaign. The original checkpoints remain available as [gate JSON](evidence/p9p10-20261211181217-gate.json), [gate chart](evidence/p9p10-20261211181217-gate.svg), and [initial 100k JSON](evidence/p9p10-20261211181217-main.json). The [final JSON](evidence/p9p10-20261211181217-final.json) includes the follow-up measurements and the [paired charts](evidence/p9p10-20261211181217-final.svg) summarize comparable groups.

The runner used MySQL 8.4.13, image digest `sha256:32e5836cf9530d670b55a27114f647c7d6bca27efacb87b47f83b41e7362c378`, in independent network-disabled Docker containers with local sockets, a 1 GiB InnoDB buffer pool and a 3 GiB memory ceiling per container. The runner verified foreign key enforcement and provisioned the instances with binary logging and buffer pool dump and restore disabled. Only the private `matjari_benchmark` instances were used. The existing SQL from 001–003 and 005–009 was composed for the benchmark schema. Application databases and migration files were outside the workload. Server-side LOAD DATA uses a benchmark account granted FILE inside its private instance. Elasticsearch 9.6.0 received bulk requests only for this run's `matjari-bench-*` indexes through short-lived scoped keys. The normal application aliases were outside the workload.

The Windows Docker VHDX was on D:. The output files and seed artifacts are at `/mnt/d/MatjariDB102/p9p10-20261211181217`. Preflight recorded 857,462,317,056 free bytes on D: and 6,670,295,040 on C:. These are preflight observations. The MySQL server containers run one measured arm at a time. Kibana was paused for the campaign. Docker volumes and benchmark indexes were retained for inspection.

## P9 dataset and correctness

Seed 28102 uses Python MT19937, 40 tenants and 200 stores, with skewed store sizes, price distributions, currency, nullable categories, Arabic and English text, and in-stock, zero-available and missing inventory. Both loading methods produced equal ordered table digests at each tier and the gate generator reproduced its manifest. This is a product workload. The team-wide Orders and Events dataset is separate.

The SQL gate recorded 22 InnoDB tables and checked generated category and inventory relationships. The 10k gate used the real MySQL schema and indexed two stored IDs in real Elasticsearch. The isolated API used real MySQL hydration with captured Elasticsearch candidates. It preserved IDs `9007199254740993` and `9223372036854775809`, the decimal string `99999999999.99`, and UNKNOWN stock, and continued via cursors on both tested search paths. This covers the P6 deferred stored-BIGINT path for these catalogue operations. Other phase-specific large-ID cases retain their original scope. MySQL 8.4.13 is measured for this campaign. The earlier end-to-end MySQL 8.0 suites retain their recorded version and coverage.

## P10 methodology

Single-user workloads used fixed deterministic parameters. Paired read queries used identical SQL and checked ordered page digests with either the baseline migration indexes or one additional physical candidate index. Raw evidence contains SQL, traditional EXPLAIN and EXPLAIN ANALYZE iterator output, samples and InnoDB counters where collected. Query timing, plan timing and client wall timing have distinct boundaries. The cold tests restarted only the benchmark engine with buffer restore and dump disabled. OS and Docker page caches were uncontrolled. The charts use medians for measured queries and sums of elapsed per-table loading for E1.

| Experiment | Workload and correctness check | Measured result |
|---|---|---|
| E1, bulk loading | Separate schema per arm, same deterministic rows, foreign keys retained, 500-row multi-value INSERT statements versus server-side LOAD DATA. Timings include loading and commits, excluding artifact generation and pre-copy. | At 10k, 21,230 rows across all generated tables took 40.818 s INSERT and 54.914 s LOAD DATA. At 100k, 199,381 rows took 95.563 s and 95.741 s respectively. One arm per method per tier gives no stable loader ranking. |
| E2, composite index and selectivity | Existing indexes versus `(tenant_id,store_id,active,created_at DESC,id DESC)`, with large, medium and small stores, tenant prefix, and store-only controls. | Large store median 44.554 → 0.822 ms, store 50 1.225 → 0.717 ms, and store 175 0.912 → 0.756 ms. The large store baseline examined 22,155 index rows in its plan, passed 20,803 active rows to sorting, and the candidate read 21 rows. Tenant prefix 7.385 → 6.917 ms, store-only 3.474 → 4.124 ms. |
| E3, catalogue filters | Store 1, active, EUR 10–150, with price-only, category and three availability queries. Checked positive counts and equal ordered pages without and with the candidate. | See the measured filter pairs below. |
| E4, pagination | With and without the same composite index, OFFSET 1000 versus keyset with a preselected cursor. Ordered page digests matched. Cursor acquisition is outside timing. | Baseline OFFSET 48.628 ms and keyset 44.347 ms. With the index, OFFSET 47.025 ms and keyset 0.662 ms. |
| E5, search behavior | English, Arabic, common token and misspelling. Literal SQL substrings and ranked Elasticsearch candidates with MySQL hydration have different retrieval semantics and page order. | Indexed 93,987 docs in 88.812 s including refresh, about 1,058 docs/s. Primary storage was 13,333,833 bytes. Reported search time is specific to the measured boundary and retrieval semantics. |
| E6, maintenance cost | Controlled batches against physical index absence and presence. Sampled writes and catalog byte estimates. | Initial indexed-price batch update median 179.128 ms absent and 1,145.099 ms present, with 10 samples per arm and 1,000 rows per batch. Candidate index creation took 4.688 s in that initial run. |

Initial store 1 USD price/category/availability queries returned zero rows. Their raw evidence remains available as an empty-range control. The representative filter comparison uses store 1 EUR with positive match counts.

At 100k, product data and secondary indexes occupied 17,350,656 and 22,085,632 bytes according to MySQL table metadata, or approximately 394 bytes per product combined. Inventory data and indexes occupied 6,832,128 and 4,734,976 bytes, or approximately 118 bytes per inventory row combined. These are allocation estimates from metadata. The benchmark does not establish production index recommendations or sustained throughput.

| E3 verified filter | Matching rows | Baseline median (ms) | Candidate median (ms) |
|---|---:|---:|---:|
| Price | 18,741 | 44.833 | 1.025 |
| Category and price | 6,062 | 49.581 | 0.803 |
| In stock and price | 12,874 | 50.468 | 1.117 |
| Out of stock and price | 5,479 | 57.133 | 0.929 |
| Unknown stock and price | 388 | 53.069 | 6.401 |

The E5 equivalent control used the deliberately isolated `commonprobe` token, tenant 1 and store 1, and ID ordering. Both paths matched 206 products with the same ordered 20-ID page. MySQL hydration recovered those same Elasticsearch hits. Over ten timed repetitions, median client wall time was 184.772 ms for MySQL and 212.401 ms for Elasticsearch plus MySQL. Elasticsearch server-reported median `took` was 4.5 ms. This verifies equivalence for the planted token on this dataset and shows the impact of measuring the whole retrieval path.

## Reproduction

From the repository root with Docker Desktop storage verified on D:, Node and installed API dependencies, the pinned MySQL image, and the existing private Matjari Elasticsearch configuration, choose a fresh run directory. Supply the private configuration directory by path only. It must contain the runbook's CA file and bootstrap password file with restricted permissions. Keep application traffic quiescent during timing. The 10k gate copies the Node binary and API dependencies into the network-isolated container.

```sh
RUN=/mnt/d/MatjariDB102/p9p10-unique-run
read -r -p 'Private Matjari search configuration directory: ' SEARCH_CONFIG
python3 -B database/experiments/catalogue-benchmark/run.py "$RUN" --search-config "$SEARCH_CONFIG"
python3 -B database/experiments/catalogue-benchmark/run.py "$RUN" --followup
python3 -B database/experiments/catalogue-benchmark/run.py "$RUN" --corrected-fixtures --search-config "$SEARCH_CONFIG"
python3 -B database/experiments/catalogue-benchmark/chart.py "$RUN/evidence.json" "$RUN/results.svg"
```

Use `--gate-only` for a new gate and `--resume-final` after its completed cross-engine checkpoint. Inspect ownership labels, running processes, and the last checkpoint before resuming. Preserve prior evidence separately before supplementing a checkpoint. A failed first benchmark MySQL initialization exceeded its startup wait. The measured runs used the longer bounded wait and fresh private containers.

## Course evidence and boundaries

- **T01** includes loading measurements, store-size-dependent iterator work, pagination cost, engine-cold versus warm samples, and measurement boundaries.
- **T02** includes scoped composite index comparisons, leftmost-prefix controls, physical write maintenance, and table and index allocation estimates.
- **T03** includes repeatable skewed generation, tenant/store scope, exact IDs and prices, foreign keys and inventory invariants.
- One million products, team Orders/Events scaling, concurrency under sustained load, fault recovery and comparative search quality metrics remain separate work. These experiments do not change the shared deployment status.

## Reading the results

The newest composite index is the strongest candidate for a later production review. It lets the hot-store query stop near the page boundary and supports efficient continuation with a cursor. The store-only control shows why the leftmost tenant key matters. Keep the category and price indexes experimental until their read benefit is weighed across more store sizes against the observed write cost. Query allocation and write costs also depend on existing overlapping indexes and update frequency.

The engine-restart probes recorded 3,302.741 ms for store 1 with 91,159 logical requests and 343 buffer misses, and 699.822 ms for store 175 with 1,452 requests and 64 misses. These are single client-wall first-query observations and engine counter deltas that can include background work. A miss can be served by the OS cache. The follow-up maintenance medians, absent → present, were 228.290 → 1,090.147 ms for indexed-price updates, 161.169 → 285.220 ms for metadata updates, and 414.048 → 552.499 ms for batch inserts. The latter trials had wide dispersion and used a fixed arm order. The final logical checksums matched after the write workload.

Literal SQL query medians for `commonprobe`, `Coffee`, `قهوة`, and `Headphons` were 57.838, 95.715, 69.192, and 116.930 ms with the runner's SQL timing. Elasticsearch server-reported median `took` was 5.5, 16.5, 13, and 5.5 ms. Ranked Elasticsearch client plus MySQL hydration medians were 230.159, 246.560, 238.400, and 214.294 ms. Those pairs use different retrieval semantics, SQL ordering and timing boundaries. The timed search workload used synthetic queries and produced no relevance quality metric.

During the targeted follow-up, the private MySQL container showed 532.3 MiB of 3 GiB at a point-in-time sample, 59.1% CPU and cumulative block I/O of 59.4 MB read and 16.8 MB written. WSL had 2.6 GiB available and 90 MiB swap in use. The D: run directory used 36 MiB, excluding Docker volumes. These are snapshots without peak telemetry. A 1M tier could test whether relative performance changes when data and indexes constrain the buffer pool or SSD. The 100k tier already exposes the plan and skew differences required here. Defer 1M until the team needs that additional evidence and approves an explicit memory, runtime and disk budget. Reconcile tenant and store IDs with the team before any broader dataset load. This campaign used a provisional manifest because no verified shared manifest was available.
