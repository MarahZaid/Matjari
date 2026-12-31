# Shared migration ledger

**State of `matjari_shared`, recorded after the release of 28 December 2026.** The [manifest](schema/deployed-manifest.json) lists the same steps with file hashes; the [ERD and DDL](schema/README.md) are built from it.

| Migration | Shared status | Evidence |
|---|---|---|
| 001, 002, 003, 011 | Applied | Read from the server on 28 December ([runbook](../docs/SHARED_DEPLOYMENT_RUNBOOK.md#state-of-the-shared-server)) |
| [004](migrations/004_proposed_db102_query_indexes.sql) | **Not applied** | Its two indexes are absent from the [index list](../docs/db102/final/evidence/final-50m/release/schema-after.json) |
| 005–010 | Applied | [Operator's record](#migrations-005-to-010) below |
| 012–015 | Never used | No files |
| [016, original](migrations/016_proposed_t02_workload_indexes.sql) | **Not applied. Do not apply** | [Status after the release](../docs/db102/final/evidence/final-50m/release/status-after.txt) |
| [016, reduced](releases/final-50m/016_reduced_orders_report_indexes.sql) | Applied, 28 December, 78 s | [Log](../docs/db102/final/evidence/final-50m/release/apply.txt) |
| [017](migrations/017_proposed_users_role_lock_index.sql) | Applied, 28 December, 1 s | Same log |
| [018](migrations/018_proposed_event_daily_counts.sql) | Applied, 28 December, 1 s; totals filled and verified | Same log, [fill](../docs/db102/final/evidence/final-50m/release/derived.txt) |
| [019](migrations/019_proposed_product_search_words.sql) | **Not applied**, deferred | Status after the release |
| [020](releases/advanced-report-optimization/020_order_report_totals.sql) | **Not applied**, optional proposal | [Tested on private servers](../docs/db102/final/evidence/advanced-report-optimization/README.md); [evaluated](../docs/db102/final/evidence/full-scale-migration-020/README.md) on a disposable full-scale database, 31 December |

## Migrations 005 to 010

**Target:** `matjari_shared` on `alaadere`. Foreign key checks enabled. Source of the shared status is the operator's manual DBeaver report. The operator applied each migration individually and verified its resulting definition. This section makes no assertion about migrations outside 005–010.

| Migration | Shared status | Operator-verified result |
|---|---|---|
| [005](migrations/005_proposed_product_media.sql) | Applied individually | Product media definition verified. |
| [006](migrations/006_proposed_inventory_movement_delta.sql) | Applied individually | Widened inventory movement definition verified. |
| [007](migrations/007_proposed_product_constraints.sql) | Applied individually | Updated product constraints verified. |
| [008](migrations/008_proposed_inventory_adjustment_requests.sql) | Applied individually | Adjustment request table definition verified. |
| [009](migrations/009_proposed_product_search_outbox.sql) | Applied individually | Product revision and outbox definitions verified. |
| [010](migrations/010_proposed_products_store_newest_index.sql) | Separately approved and applied individually | Five-column newest-first index verified with descending `created_at` and `id`. Previous product indexes retained. |

## Decisions on 016 to 020

| File | Decision |
|---|---|
| [Reduced 016](releases/final-50m/016_reduced_orders_report_indexes.sql) | Applied. Kept outside `migrations/`. Never apply the original 016 as well |
| [Original 016](migrations/016_proposed_t02_workload_indexes.sql) | Kept as the file behind the local experiments |
| [019](migrations/019_proposed_product_search_words.sql) | Deferred: every search meets its target at 12,002 products |
| [020](releases/advanced-report-optimization/020_order_report_totals.sql) | Daily order totals for the reports: four tables, five triggers, one function. Tested on private servers and on a disposable full-scale database, never on `matjari_shared`. It corrected the largest store's report but not the administrator page. Kept outside `migrations/`. Procedure: [DEPLOYMENT.md](releases/advanced-report-optimization/DEPLOYMENT.md) |

Commands and rollback of the release: [RELEASE-50M.md](../docs/db102/final/RELEASE-50M.md).

The [manual deployment record](../docs/db102/product-schema-deployment.md) contains the shared metadata totals and table counts. The [P13.2 JSON](../docs/db102/evidence/p132-20261212-rehearsal.json) records migration hashes, data digests, FK orphan counts, and smoke outcomes from the isolated restore only.
