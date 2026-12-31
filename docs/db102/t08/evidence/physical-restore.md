# T08 physical restore and offline validation

Hiba, 2026-12-30 UTC. Offline validation passed. No replication channel, network access or application cutover.

## Restore record

- Manifest SHA-256 `7ac0b0ea6eb00cccf03406b3ee001fea0d4fc26a31aee79244dafd3ee650402e`. Eight authenticated encrypted parts, 3,977,973,339 bytes. Zstandard decoded 21,291,420,584 bytes.
- Pinned MySQL 8.0.46 and XtraBackup 8.0.35-36 images in [the restore configuration](../../../../infrastructure/replication/physical-options.bash). Dedicated D-backed Docker volumes `matjari-t08-hiba-physical-stage` and `matjari-t08-hiba-physical-data`. Neither existing recovery storage nor the source was used as a restore target.
- Full backup prepared at LSN 24097058233. XtraBackup reported completed OK on prepare and copy-back. Prepare logged MY-012091 for sys/sys_config, also seen in the disposable test. Both metadata checks matched `primary.000012`, position 197.
- New candidate `matjari-t08-hiba-physical-1`, ID 8203, UUID `9446c4a2-0482-11f2-bda9-8c5d2bc14825`. Docker network none, no published ports, skip-networking, read_only and super_read_only enabled. Socket login as root@localhost via auth_socket passed. Event scheduler disabled. Account and schema inventory matched. No active channel or replica status.
- Source snapshot and restored executed GTIDs matched exactly before and after validation, `2dd61afe-0391-11f2-b226-00155d801291:1-10972`. Both GTID differences were empty. Restored gtid_purged also reports that interval. The source preflight had an empty purged set. No GTID reset, injection, log purge or replication commands were issued.

## Timings

Elapsed from the successful extraction start through the final validation result was 1:29:35. Phase timestamps include monitoring and polling overhead. The initial restricted PATH prevented the Windows memory probe from starting. Using the absolute executable path resolved it before volume creation.

| Phase | Start UTC | End UTC | Elapsed |
|---|---|---|---|
| Initial probe | 18:33:36 | 18:33:41 | 0:00:05 |
| Receipt recheck and extraction | 18:34:43 | 18:45:41 | 0:10:58 |
| Prepare | 18:45:48 | 18:46:06 | 0:00:18 |
| Copy-back and ownership | 18:46:11 | 18:55:18 | 0:09:07 |
| Isolated launch | 18:55:23 | 18:55:29 | 0:00:06 |
| Validation through subtotal temp-space error | 18:55:40 | 19:56:08 | 1:00:28 |
| Streaming subtotals and final checks | 20:03:05 | 20:04:18 | 0:01:13 |

The first successful socket and identity check was at 18:55:49. Counts finished at 19:02:37 and all 29 foreign keys passed by 19:43:22. The initial order-subtotal GROUP BY ran out of container /tmp space (256 MiB, errno 28). No subtotal result was accepted from it. The remaining comparison ran without a server restart using a bounded in-memory integer-cent sum by order ID over all 14,001,326 items, followed by a scan of 10,000,000 generated orders. The original validation had already passed all earlier checks. The time between attempts is included in total elapsed time.

Minimum sampled free space and available memory across 107 resource samples, in MiB: C 8667, D 748175, Windows RAM 833, WSL RAM 3566, Docker storage 911801. WSL and Docker share host resources.

## Data checks

The 23 application DDLs matched the normalized Batch B reference. The loader table definition and primary key were checked separately. 69 indexes across 24 InnoDB tables. No orphan rows detected by the 29 foreign-key checks. Loader `final2026` had next_order 10000001, items_loaded 14001325, verified_through 10000000 and load_seconds 16320.082191228908. Generated data matched 10,000,000 orders, 400,525 cancellations, 14,001,325 items, 10,000,000 payments on distinct orders and 40,000,000 events including 10,000,000 purchases and 400,525 cancellations. No invalid totals, item amounts or scope, payment mismatches, event scope errors or subtotal discrepancies were detected.

| Table | Count | Checked UTC |
|---|---:|---|
| audit_logs | 22 | 18:55:55 |
| cart_items | 0 | 18:55:55 |
| carts | 1 | 18:55:55 |
| categories | 201 | 18:55:56 |
| checkout_requests | 1 | 18:55:56 |
| customer_addresses | 50,001 | 18:55:56 |
| customers | 50,001 | 18:55:56 |
| db102_shared_seed_runs | 1 | 18:55:57 |
| events | 40,000,005 | 18:57:07 |
| inventory | 12,002 | 18:57:07 |
| inventory_adjustment_requests | 5 | 18:57:08 |
| inventory_movements | 8 | 18:57:08 |
| order_items | 14,001,326 | 18:58:36 |
| orders | 10,000,001 | 19:02:21 |
| payments | 10,000,001 | 19:02:34 |
| product_media | 2 | 19:02:34 |
| product_search_outbox | 12,003 | 19:02:34 |
| products | 12,002 | 19:02:35 |
| store_categories | 9 | 19:02:35 |
| store_media | 0 | 19:02:35 |
| stores | 1,000 | 19:02:36 |
| tenant_memberships | 20,001 | 19:02:36 |
| tenants | 200 | 19:02:36 |
| users | 150,003 | 19:02:37 |
| **Total** | **74,308,796** | |
