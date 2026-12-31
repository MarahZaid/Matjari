# T08 · Batch B snapshot decision

**Accepted for isolated replication of the 28 December 2026 pre-merge snapshot.** This decision covers the restored snapshot at the recorded GTID boundary. It grants no runtime, transfer or cutover permission. The mixed server continues to serve the application. Any subsequent writes, migrations or recovery coordinates on that server need separate reconciliation before cutover.

## Evidence chain

The [original reports](https://github.com/MarahZaid/Matjari/tree/ead0ccd37505bff21b5c4b601fa8c4471cae5014/docs/db102/database-completion/evidence) come from `feature/database-completion` at `ead0ccd37505bff21b5c4b601fa8c4471cae5014`. The private Batch B terminal capture is the restored-side record. To reproduce the comparison from the repository root with that commit available locally, run

```bash
python3 infrastructure/replication/reconcile-b.py "/path/to/private/Batch B capture.txt"
```

This reads Git objects and text only. It checks the recorded receipt against the pinned script and report. Alaa's original receipt checker hashed the archive. Keep the archive and terminal capture private.

| Original evidence | Reconciliation |
|---|---|
| shared-storage.txt | alaadere, matjari_shared, MySQL 8.0.46, 20 GiB directory, 151.5707 → 121.6936 GiB Windows free during loading. Its pending backup entry predates the backup report. |
| shared-post-load-backup.txt | Same filename and SHA-256 as the Batch B pin. Gzip passed, source-data=2. Batch B supplies the pending restore result. |
| shared-final-counts.txt | All 24 names and exact counts match. [Complete paired baseline](../../../infrastructure/replication/expected-counts.tsv) lists the identical original and restored values once, totaling **74,308,796** rows. |
| shared-full-load.txt | 4,900 consecutive final2026 checkpoints, 202,000 through 10,000,000 orders in 2,000-order increments following the existing 200,000-order stage. Final report matches the verification JSON. |
| shared-full-verification.json | 50,000,000 generated facts (orders plus events), 16,320.082191228908 recorded database seconds. All five reported invalid counts zero. |

The approved file was `matjari-post-load-pre-merge-20261228-195457.sql.gz`, 1,762,458,681 bytes measured locally, SHA-256 `cec5edf471079fc61f1fdf9d5cc872bd194e9a9daf38d0a8fe78dab7a5ee452d`. The [A/B card](../../../infrastructure/replication/ALAA.md) identifies the mixed source as `3126e6b2-d46b-11f1-a74e-00155df7b1f1`. The backup report omits that UUID and the exact original log position. Preserve those coordinates privately for T07. Only the new dedicated dump supplies the replication boundary.

## Generated subset and restored totals

| Table | Generated | Original full | Batch B | Outside generated count |
|---|---:|---:|---:|---:|
| events | 40,000,000 | 40,000,005 | 40,000,005 | 5 |
| orders | 10,000,000 | 10,000,001 | 10,000,001 | 1 |
| order_items | 14,001,325 | 14,001,326 | 14,001,326 | 1 |
| payments | 10,000,000 | 10,000,001 | 10,000,001 | 1 |

Shorouq's generated subset had 400,525 cancelled orders, 400,525 cancellation events, 10,000,000 purchases and payments covering 10,000,000 distinct orders. Invalid order totals, item amounts/scope, payments, event tenant/store/customer scope and order subtotals were each **zero**. These are original loader results. Batch B independently verified restoration, counts and FK integrity. No currency-grouped sums were recorded, so there is no historical sum comparison. No new monetary scan is required. This evidence cannot establish byte-for-byte row equality after import.

## Schema and checkpoint

Batch B reported one application schema, 24 InnoDB base tables, 29 checked foreign keys including composite keys and zero detected orphans. No views, triggers, routines, scheduled events or table partition clauses appeared. The 23 application definitions match the separate `full-tested-schema.sql` lab reference after ignoring AUTO_INCREMENT counters, ASCII CHECK literal introducers (_latin1 vs _utf8mb4), and two lab indexes. The lab includes `ix_audit_time_id` and `ix_stores_status_name_id`. [Migration 004](https://github.com/MarahZaid/Matjari/blob/ead0ccd37505bff21b5c4b601fa8c4471cae5014/database/migrations/004_proposed_db102_query_indexes.sql) explicitly marks these as proposals. Do not add them. The five reports contain no independent shared-server DDL or migration ledger. The comparison establishes compatibility with the available reference, without certifying live migration parity.

The extra table `db102_shared_seed_runs` matches the [loader control definition](https://github.com/MarahZaid/Matjari/blob/ead0ccd37505bff21b5c4b601fa8c4471cae5014/apps/api/scripts/shared-seed.mjs) and has one row on both sides. Batch B did not display its values. Check that single row during D against the loader-derived expectations of run final2026, next_order 10000001, items_loaded 14001325, verified_through 10000000 and load_seconds approximately 16320.082191. Stop on any discrepancy. No further Batch B scan is needed.

## Dedicated source at the end of Batch B

Server ID 8201, UUID `2dd61afe-0391-11f2-b226-00155d801291`. Executed GTIDs advanced from that UUID's :1 at primary.000002 position 376 to `2dd61afe-0391-11f2-b226-00155d801291:1-10972` at primary.000010 position 1008080396. Validation enforced empty purged history, GTID consistency, ROW/FULL, disabled networking and super_read_only. The final position was stable across validation.

| primary log suffix | Bytes | primary log suffix | Bytes |
|---|---:|---|---:|
| 000001 | 180 | 000006 | 1,074,246,004 |
| 000002 | 1,074,342,311 | 000007 | 1,074,425,018 |
| 000003 | 1,074,617,589 | 000008 | 1,073,833,629 |
| 000004 | 1,074,242,269 | 000009 | 1,074,339,608 |
| 000005 | 1,074,250,143 | 000010 | 1,008,080,396 |

Total 9,602,377,147 bytes. All ten reported encryption off. Retain privately. C: free space went from 128.3 to 100.3 GiB and WSL free from 910.9 to 882.2 GiB at the last sample. These are overlapping physical and virtual capacity readings.
