# Products & Inventory shared migration ledger

**Target:** `matjari_shared` on `alaadere`, MySQL 8.0.46. Foreign key checks enabled. Source of the shared status is the operator's manual DBeaver report. The operator applied each migration individually and verified its resulting definition. This ledger makes no assertion about migrations outside 005–010.

| Migration | Shared status | Operator-verified result |
|---|---|---|
| [005](migrations/005_proposed_product_media.sql) | Applied individually | Product media definition verified. |
| [006](migrations/006_proposed_inventory_movement_delta.sql) | Applied individually | Widened inventory movement definition verified. |
| [007](migrations/007_proposed_product_constraints.sql) | Applied individually | Updated product constraints verified. |
| [008](migrations/008_proposed_inventory_adjustment_requests.sql) | Applied individually | Adjustment request table definition verified. |
| [009](migrations/009_proposed_product_search_outbox.sql) | Applied individually | Product revision and outbox definitions verified. |
| [010](migrations/010_proposed_products_store_newest_index.sql) | Separately approved and applied individually | Five-column newest-first index verified with descending `created_at` and `id`. Previous product indexes retained. |

**Proposals, 28 December 2026. None is applied.**

| File | Decision |
|---|---|
| [Reduced 016](releases/final-50m/016_reduced_orders_report_indexes.sql) | Selected. Kept outside `migrations/`. Apply either this file or the original 016, never both |
| [017](migrations/017_proposed_users_role_lock_index.sql), [018](migrations/018_proposed_event_daily_counts.sql) | Selected, unchanged |
| [Original 016](migrations/016_proposed_t02_workload_indexes.sql) | Kept as the tested proposal. **Do not apply to the shared database** |
| [019](migrations/019_proposed_product_search_words.sql) | Deferred |

Commands: [RELEASE-50M.md](../docs/db102/final/RELEASE-50M.md).

**Proposal, 29 December 2026. Not applied.**

| File | Decision |
|---|---|
| [020](releases/advanced-report-optimization/020_order_report_totals.sql) | Daily order totals for the reports: four tables, five triggers, one function. Tested on private servers only. Kept outside `migrations/`. Procedure: [DEPLOYMENT.md](releases/advanced-report-optimization/DEPLOYMENT.md) |

The [manual deployment record](../docs/db102/product-schema-deployment.md) contains the shared metadata totals and table counts. The [P13.2 JSON](../docs/db102/evidence/p132-20261212-rehearsal.json) records migration hashes, data digests, FK orphan counts, and smoke outcomes from the isolated restore only.
