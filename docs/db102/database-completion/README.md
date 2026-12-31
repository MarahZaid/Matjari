# DB-102 database completion — T03, T06, T07, T09

**Status, 31 December 2026: complete, and the 50M dataset is loaded.** The loader recorded 10,000,000 orders and 40,000,000 events on the shared server, and its integrity checks passed ([verification](evidence/shared-full-verification.json), [row counts](evidence/shared-final-counts.txt), [what the numbers mean](../final/FINAL-DATASET.md#what-the-dataset-contains)). SQL times on the shared server were measured on 28 December ([T02](../final/T02.md#shared-database-50-million-orders-and-events)), and complete response times on a disposable copy on 30 December ([full-scale performance](../final/FULL-SCALE-PERFORMANCE.md)).

**Backup.** A backup of about 1.7 GiB exists since the load, with a passed gzip check and a SHA-256 checksum ([record](evidence/shared-post-load-backup.txt)). **Full-size restore completed on 29 December 2026 in 2863.683 seconds.** All 24 table counts matched. All five logical integrity checks passed on 30 December. A daily backup is scheduled; a manual run took 202 seconds and an unattended run 229 seconds ([record](evidence/t07-cron-execution.txt)). See [restore](evidence/t07-full-restore.md), [logical verification](evidence/t07-restored-logical-verification.txt) and [backup schedule](evidence/t07-recurring-backup.txt). Off-site storage and the removal of old backups are not verified.

**T08, replication and high availability,** is a separate isolated experiment that restored a physical copy of this dataset on a second computer ([report](../t08/T08_FINAL_REPORT.md)). A replica repeats mistakes made on the source and does not replace these backups.

**T06 has two separate parts, both completed as isolated experiments.** The partitioning experiment is described below. [Tenant-based horizontal sharding](../sharding/README.md) places tenants on two isolated database servers on one physical machine. It has 34 of 34 query cases equal to a single server, six real outage and recovery cycles, and a [fair benchmark](../sharding/fair-benchmark.md) with mixed results. Neither part is used by the application, and the shared 50M data was not touched.

Section 2 records the first, offline phase and is kept as history. The results from real MySQL servers are in the table below. The private lab held 1,000,000 orders and events (the recovery drill with 5,000).

## 1. Requirements and evidence checklist

Sources: instructor's *Multi-Tenant eCommerce Platform*, *Final Project Submission* pp.1–2, T03 slide 42, T06 summary slide 44, T07 recovery plan and summary, T09 golden rules and summary. Final goal is approximately 50M **orders + events** on the actual marketplace, about 200 unequal stores; supporting records are additional. The final rubric gives T06 6, T07 8, T09 6 points. T03's schema/data work supports full-scale flows and schema evidence.

| Objective | Existing valid evidence | New implementation / actual result | Still required |
|---|---|---|---|
| T03 tenancy ADR, existing FK and scoped keys | [ADR](../ADR-shared-schema.md), [previous checklist](../checklist.md), existing 100,200-row experiment | [ERD and DDL of the deployed schema](../../../database/schema/README.md), [verified on the live server](../../../database/schema/README.md#live-verification); no FK removal | – |
| T03 seeded skewed, correlated data | [feature4 small generator](../../../database/generators/feature4-data.mjs) | 1M generated and audited offline, then loaded into a private MySQL: exact counts, 0 violations in 11 integrity checks ([load](evidence/t03-load.json)) | – |
| T03 LOAD DATA, PK order, bytes/row; indexes after | [earlier loading and cold query evidence](../results.md) | 1M orders and events with all related rows in 74.9 s, 53.6 s of it in the database; index-after-load measured on the T06 projection; [cold queries](evidence/t03-cold.json) for a small and a large store | – |
| T03 ~50M actual data / marketplace speed | Not proven before | **Loaded on the shared server** in batches of 2,000 orders: 16,320 s of recorded database time, database directory 20 GiB ([log](evidence/shared-full-load.txt), [storage](evidence/shared-storage.txt)) | – ([measured on 28 December](../final/T02.md#shared-database-50-million-orders-and-events); two reports miss 2 s; [full-scale response times](../final/FULL-SCALE-PERFORMANCE.md): 94 of 102 cases within target) |
| T06 partition justification, pruning, cross-partition query | [P17](../p17/README.md): 100k product projection, actual pruning | Monthly projection of 800,000 events: pruning to 1, 2 or all 14 partitions, results identical to the plain copy, **no speedup for date ranges** ([evidence](evidence/t06-partition.json)) | Confirm with the instructor that a lab projection satisfies T06. [Recommendation: keep it experimental](#recommendation-keep-the-projection-experimental) |
| T06 tenant-based sharding | – | [Isolated experiment](../sharding/delivery.md) on two servers: 34 of 34 query cases equal, 6 of 6 [real outages](../sharding/evidence/s7c-outage.json) recovered, 56,544 [benchmark calls](../sharding/fair-benchmark.md) on up to 1,481,176 logical rows. Slower for small queries across shards, faster for some large reports | – |
| T07 recurring backup, PITR, RPO/RTO | [P17](../p17/results.json): two real snapshots and successful three-product PITR | Full application schema, 5,000-record lab: two timed snapshots, both good commits recovered, 0 lost, all table checksums equal, 36.0 s from the mistake to the checked restore ([evidence](evidence/t07-recovery.json)) | [Full restore completed](evidence/t07-full-restore.md); [logical checks passed](evidence/t07-restored-logical-verification.txt); [daily cron deployed and manually tested](evidence/t07-recurring-backup.txt), and an [unattended run](evidence/t07-cron-execution.txt) succeeded in 229 seconds. Off-site storage remains unverified |
| T09 dashboard/alerts | [P17](../p17/dashboard-run.json) real lock-wait lifecycle | On the 1M lab: lock-wait, deadlock and Redis alerts each fired and resolved through the real API ([evidence](evidence/t09-monitor.json)). [Repeated](repeat-2026-12-28.json) with the merged `monitoring.js` | – |
| Schema/DDL and release | 001–011 previously exercised by backend integration script | [Exported DDL](evidence/full-tested-schema.sql) of the lab. Its 23 tables match the [earlier DDL of 001–011](../../../database/schema/historical/matjari-schema-001-011.sql), apart from character-set labels in six CHECK constraints | – |

The P17 measurements were recorded separately and are not results of this work.

## 2. First phase: offline measurements (seed 28102)

See [generation JSON](evidence/generation.json), [independent audit](evidence/audit.json), [progress transcript](evidence/generator-progress.txt), [unit tests](evidence/generator-tests.txt), [resource precheck](evidence/resources.json), [runtime blocker](evidence/mysql-runtime-blocker.txt).

- On the execution workspace: 9 logical CPUs, ~9.7 GiB RAM, ~19.8 GB free on workspace filesystem (not the student's laptop or server).
- Generated 200,000 orders + 800,000 events, **1,000,000 target rows**; 279,772 items and 200,000 matching payments.
- Dimensions: 200 tenants/stores/owners/memberships/categories each, 12,000 products/inventory, 50,000 shoppers/addresses, 50,200 users. All 200 stores present in generated order sample.
- Large 20 stores: 140,136 orders (70.068%); next 40: 39,962 (19.981%); remaining 140: 19,902 (9.951%).
- 11.415491 s generating and writing TSV batches, hashing and removing them; 87,600 target rows/s. 162,967,085 total TSV bytes (including dimensions and related records); peak batch TSV 14,405,312 bytes. The audit regenerated the same sample and verified row totals, event scopes, quantities and currencies; it took 6.866 s.
- 50M target = 10M orders + 40M events, plus ~14M items and 10M payments, fixed dimensions. Raw TSV linear estimate: fixed 14,405,312 bytes + 50 × 148,561,773 bytes = 7,442,493,962 bytes (~7.44 GB). **This is not InnoDB size**, does not include indexes, binlogs, backup copies or temporary DDL space. The workspace's free disk is insufficient to assume safe full loading. Use measured MySQL datadir from rehearsal and the conservative guard; seek actual server disk approval.

## 3. Fast Ubuntu commands (run from repo root, ordinary user)

> The lab always builds the schema of migrations 001–011, the one behind the recorded evidence. The files 016–019 in the same folder are named as "NOT applied" and skipped, although the shared database now has 017, 018 and a reduced 016; any other migration file stops the run.
>
> **Repeated on 28 December 2026 on the merged branch**, with MySQL 8.4.13 on another computer: same row counts, integrity results, query answers and partitions, a byte-identical schema, and a successful recovery and alert drill ([summary](repeat-2026-12-28.json)). Times differ, as expected.

Prerequisites: Python 3.10+, MySQL Community 8.4 client/server including mysqldump/mysqlbinlog, Redis server/client, Node and npm dependencies in apps/api. No sudo in these lab scripts, no TCP database address, no .env. The lab refuses non-8.4, non-private sockets, identity mismatches, unsafe paths and unexpected migrations. Check actual DDL compatibility with 8.0 independently with owner.

```bash
cd ~/projects/Matjari-final-backend
command -v mysqld mysql mysqldump mysqlbinlog redis-server redis-cli
df -h "$HOME"
free -h
python3 database/completion/test_generate.py
python3 database/completion/lab.py resources --lab "$HOME/db102-one-million"
python3 database/completion/lab.py rehearse --lab "$HOME/db102-one-million"
```

The last command creates a **new** datadir, binds a Unix socket only, applies existing migrations 001–011 into `matjari_completion_lab`, and loads/validates the sample. It shuts down only that subprocess and retains its private data/evidence. It cannot create a shared schema. If interrupted after initialization and schema bootstrap, use the same config and resume, not recreate:

```bash
python3 database/completion/lab.py resume --lab "$HOME/db102-one-million"
```

If initialization/bootstrap itself fails, inspect the failed lab log and use a new lab path after fixing the issue; do not force resume. No manual deletions, forced unlocks, FK disabling or repair of a shared server.

Continue after the 1M run is green:
```bash
python3 database/completion/lab.py cold --lab "$HOME/db102-one-million"
python3 database/completion/lab.py partition --lab "$HOME/db102-one-million"
npm --prefix apps/api ci
python3 database/completion/lab.py monitor --lab "$HOME/db102-one-million"
```
Use a **separate** small source for the controlled recovery mistakes, so one-million-record data stays intact:
```bash
python3 database/completion/lab.py rehearse --records 5000 --lab "$HOME/db102-recovery"
python3 database/completion/lab.py recovery --lab "$HOME/db102-recovery"
```
The small source still has the same fixed catalogue and customer dimensions. T07 snapshots/backups and source/restore data remain in private mode-700 lab directories; do not add them to Git. Preserve only sanitized measurement files and logs. The canonical full schema is exported as `evidence/full-tested-schema.sql` upon successful load. T06 also exports `t06-tested-projection.sql`.

Inspect actual evidence:
```bash
ls -lh "$HOME/db102-one-million/evidence"
cat "$HOME/db102-one-million/evidence/t03-load.json"
cat "$HOME/db102-one-million/evidence/t03-cold.json"
cat "$HOME/db102-one-million/evidence/t06-partition.json"
cat "$HOME/db102-one-million/evidence/t09-monitor.json"
cat "$HOME/db102-recovery/evidence/t07-recovery.json"
```

**The full load on the shared server is done** ([record](evidence/shared-full-load.txt)); do not repeat it. The text below is the earlier plan for a private full-size lab, which was not run. Only after successful 1M evidence and resource review, a completely new isolated local full-scale lab can be explicitly authorized. The guard reads actual 1M config/timing/integrity evidence, checks seed/batch and disk capacity; it deliberately reserves >=3× a conservative scaled datadir plus 2 GiB. This command is provided for review, not executed:
```bash
# ONLY after independent local capacity review and explicit student approval.
python3 database/completion/lab.py full-local --records 50000000 \
  --lab "$HOME/db102-fifty-million" \
  --rehearsal-evidence "$HOME/db102-one-million/evidence/t03-load.json" \
  --accept-local-full-load
```
This lab has no path to the shared server; the separate loader is described in [shared-load.md](shared-load.md). The shared server has real data and non-contiguous IDs and may have independently changed indexes. Do not copy these explicit lab IDs or restore this dump over it. Agree whether the team should use a clean new schema, perform offset/remapping plus verified migration/import, or adopt a clean restored lab dataset through separately approved cutover. Reindex Elasticsearch in approved scope; review store visibility, current stock and live event semantics. All synthetic accounts are deliberately non-login placeholders; the monitor smoke temporarily activates two fixture credentials then restores the original hashes and timestamps. Real demo accounts must be created via normal APIs or by an approved operator. Do not expose passwords/tokens in evidence.

### T03 design specifics
The existing feature4 generator's deterministic scoped references, synthetic identities and event names are retained conceptually, replacing uniform orders with 70/20/10 tier distribution. Integer cents; fixed product SKU/name snapshot, one or two items per order, same-store/currency payment, customer address and one default address. Products' current inventory is a synthetic end-state snapshot, not replayed historical stock movements; historical payments are educational records, not real payments. Orders/events generated across Jan–Dec 27 2026, with correlated increasing order/event times; purchase records correspond to placement even when unpaid, cancellations have explicit events. Per-order seeded PRNG makes resumed batches identical. The schema's canonical parent rows and FK/unique/check constraints stay active. Bulk files are in primary-key order within each table; non-LOCAL LOAD DATA into strict InnoDB transactions. Each fact batch inserts orders, items, payments, events and updates a durable checkpoint atomically. Batch counts are asserted by a control CHECK table. A failed transaction rolls back all its rows; a lost result after commit uses the stored checkpoint. Timing gaps after interruption are reported as incomplete rather than fabricated. Canonical FK-supporting indexes are kept; the T06 independent projection measures deferred secondary-index construction safely. Do not disable constraints for speed.

The historical T03 cold-query result remains valid for its fixture; the new cold runner restarts only its own MySQL with buffer-pool dump/load disabled, measures a large/small store's same sales grouping and global physical reads, then captures EXPLAIN ANALYZE on the subsequent warm run. OS cache is not cleared. MySQL approximate table rows/data/index allocation kept separate from exact counts. Load timing excludes verification and server startup, includes batch generation and SQL round trips. The new API smoke exercises live public catalogue, customer history, merchant scoped sales, another tenant denied, admin events totals and monitoring authorization without writes to application facts; it does not replace full-scale checkout/search benchmarks.

### T06 design choice and proof
`events` is the large append-heavy table behind actual admin analytics date-range and type queries (`apps/api/src/analytics.js`), rather than catalogue projections. RANGE COLUMNS(event_time) by month supports narrow date ranges, two-month ranges, rolling retention and future data. Unbounded queries cannot prune. Primary key includes event_time as every MySQL partitioned unique key must include it. InnoDB user partitioning disallows FKs on both sides: canonical `events` has references to store/customer. Removing FKs or changing ID uniqueness is unacceptable without team decision. The proposal therefore keeps source of truth, writes, FK constraints, and all current API paths unchanged. Plain and monthly projections copy exact id/time/scope/type (not unnecessary metadata); identical primary and secondary keys, exact row-by-row comparison, result equality, EXPLAIN partitions and 8 warm timed repeats (alternating order, discard first). Source projection loads sorted by id; builds indexes afterwards and measures both. No speedup is assumed. See [SQL proposal](../../../database/completion/events-partition-proposal.sql).

#### Recommendation: keep the projection experimental

Reviewed after the merge. It should not become part of the application now:

| Question | Finding |
|---|---|
| Is it faster? | No. One month: 53.0 ms plain, 57.0 ms partitioned. Two months: 93.4 and 98.0 ms. One store: 10.7 and 10.6 ms. The full scan was slightly faster in this run, 502.5 to 475.8 ms, but slower in the [repeat](repeat-2026-12-28.json), 283.7 to 352.4 ms |
| Does the application need it? | The two event reports are covered by [018](../../../database/migrations/018_proposed_event_daily_counts.sql), which is deployed and answers them in under 20 ms (median) on 40 million events. No API query uses the projection's store index |
| What does it cost? | 155 MB for 800,000 events, or 194 bytes per event. In proportion that is about 7 GiB for 40 million events, on a 20 GiB database. It also needs a refresh job that does not exist |
| What does it prove? | Pruning, cross-partition queries and the foreign key restriction, which are the T06 points listed above |

The course slides are not in this repository, so whether the instructor expects partitioned reads in the application must be asked. If so, the steps below apply. The existing partitions end with December 2026: from 1 January 2027 new events fall into `p_future`, and monthly partitions must be added first.

For actual integration, in agreement with the API maintainers: create an independently named projection in an approved migration, build from an agreed consistent snapshot/watermark, validate all scoped rows and date reports, choose refresh mechanism (explicit snapshot/rebuild or project-approved incremental event pipeline, including customer deletion/nulling), expose freshness; only then switch date analytics reads behind a flag. Keep old analytics path as fallback. Atomic rename of newly built projection may wait on MDL; set session lock_wait_timeout during approved release, inspect long transactions first, estimate both-copy storage. Add next month partitions via REORGANIZE p_future before boundary; never drop canonical history as partition maintenance. Rollback: switch flag back to canonical events; preserve projection for inspection, drop only after explicit approval. No dual-write or read-path change has been made. Instructor may require actual partitioned app reads; show existing P17 plus new event projection honestly, and get acceptance/approved integration.

### T09 evidence
New script runs actual application on random localhost HTTP port in the private lab, with a read-only application principal, separate monitor principal (SELECT data_lock_waits, PROCESS for transaction age), and private Redis. Health/summary/alerts use real backend endpoints. Measured SQL SLEEP digest (synthetic slow probe; not T01 ranking), actual DB p95/query count/connections, real waiting row lock held >=10 s with firing/resolved alert, real deadlock count using two local row locks, brief private Redis pause and recovery. User-facing metrics originate from the existing backend. Low privilege/unknown metrics must be null rather than zero; verify SHOW GRANTS and the server version. For the shared account the database owner must approve host-specific database login and SELECT on performance_schema.data_lock_waits; PROCESS is global and exposes transaction details, so request only if acceptable, otherwise leave longest transaction unknown. No elevated privilege for app account. Keep JWT/Redis configured, TLS and grants private, no tokens/passwords logged. Shared production load, deadlocks, saturation or outage are not deliberately induced. Existing earlier checks of logout/revocation remain valid.
