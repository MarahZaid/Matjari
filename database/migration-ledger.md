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

The [manual deployment record](../docs/db102/product-schema-deployment.md) contains the shared metadata totals and table counts. The [P13.2 JSON](../docs/db102/evidence/p132-20261212-rehearsal.json) records migration hashes, data digests, FK orphan counts, and smoke outcomes from the isolated restore only.
