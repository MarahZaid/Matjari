# Design review of the Matjari schema

Findings on migrations 001 to 011, and on 016 to 019 where stated. **Nothing was changed.** Each fix needs a new migration and the team's approval.

"Tested" means that the statement was run on private MySQL 8.4.13 and 8.0.46 servers; the results are in [validation.json](validation.json).

## What works well

- Tenant isolation is part of the keys. A product, cart item, order line or stock row that names another tenant's store or product is rejected (tested).
- Orders keep the name, SKU and price at the time of purchase, and deleting a store with orders is refused (tested).
- Stock cannot be reserved beyond what is on hand (tested).

## Missing rules

The API follows all of these rules today. The risk is data that does not come through the API, above all the bulk load of 50 million rows.

**After the load:** the loader checked its own rows and found no violation of D1, D2 or D3 ([verification](../../docs/db102/database-completion/evidence/shared-full-verification.json)). That covers the generated rows only, not the few rows created through the site, and it does not replace a constraint.

| # | Priority | Finding | Possible fix |
|---|---|---|---|
| D1 | High | **An event may name a tenant that does not exist** when its store is empty (tested). MySQL skips a combined foreign key if one column is NULL | Foreign key `events.tenant_id` to `tenants`. Not possible once `events` is partitioned; then check the data after loading |
| D2 | High | `orders.total_amount` need not equal subtotal plus shipping, and `order_items.line_total` need not equal price times quantity (tested) | Two CHECK constraints. Check loaded data first |
| D3 | Medium | The currency of an order line or a payment may differ from its order, and a payment may have any amount (tested) | Checks after loading; a constraint would need the currency in the keys |
| D4 | Low | A customer may have two default addresses (tested) | Unique index on a generated column |
| D5 | Low | One checkout may create two orders for the same store and currency (tested) | Unique key on `(checkout_reference, tenant_id, store_id, currency)` |
| D6 | Low | Currency accepts any three characters (tested) | CHECK for three capital letters |
| D7 | Low | `product_search_outbox` has no foreign key to `products`. This is deliberate: a deleted product still needs its last message | None; keep it documented |

## Partitioning `events` (T06)

**The merged proposal does not do this.** It keeps `events` unchanged and adds a separate [partitioned copy](../completion/events-partition-proposal.sql), so no foreign key is lost. The rest of this section explains why `events` itself should not be partitioned.

MySQL does not allow foreign keys on partitioned InnoDB tables, and the partition column must be in every unique key. Monthly partitions therefore need the primary key `(id, event_time)` and **both foreign keys of `events` removed**.

A rehearsal showed the consequence: MySQL then accepts an event that links tenant 1 to a store of tenant 2. The API sets both values itself, but loaded data must be checked:

```sql
SELECT COUNT(*) FROM events e LEFT JOIN stores s ON s.tenant_id = e.tenant_id AND s.id = e.store_id
WHERE e.store_id IS NOT NULL AND s.id IS NULL;   -- must be 0
```

`orders` would be harder to partition: `order_items` and `payments` point to it, so four foreign keys would go.

## Indexes

| # | Priority | Finding | Suggestion |
|---|---|---|---|
| I1 | Medium | **`ix_products_store_active` is redundant.** `ix_products_store_active_newest` (migration 010) starts with the same columns. It is the only redundant index MySQL's `sys` schema reports, with or without 016 to 019 | Drop it after measuring |
| I2 | Medium | On `events`, no API query filters by tenant, store or customer. `ix_events_tenant_time` is unused by the API; `ix_events_store_time` and `ix_events_customer_time` are needed only by the foreign keys | They were in place during the bulk load. Measure their size at 40 million events before deciding |
| I3 | Low | `ix_movements_scope_time` serves no API query | Drop it, or keep it for a planned report |
| I4 | Low | Customer order history sorts by `id`, but its index is `(customer_id, placed_at)`, so MySQL sorts the customer's orders each time (seen in the plan) | No action while customers have few orders |
| I5 | Low | Two indexes on `inventory_movements` were created by MySQL and are named after the foreign keys | None; harmless |

I2 and I3 consider the API only. Check reports and experiments before dropping anything.

## Unused columns

- `products.image_url`: the API never reads or writes it; images are in `product_media`.
- `events.customer_id`: the API never fills it; only the generated events have a value. Reports per customer would therefore show generated data only.

## Inconsistent documents

- The headers of the generated DDL files and `schema.config.json` say that no partitioning DDL exists. Correct both at the next build.
- Files 002 to 011 are still named "proposed", although all except 004 are on the shared server. Do not rename them now, because scripts use the names.
- The [migration ledger](../migration-ledger.md) covers only 005 to 010.
- [README_TEAM.md](../README_TEAM.md) describes the first 17 tables and says that the schema was never executed.
- The shared server runs MySQL 8.0.46, while the project specification and the proposal say 8.4. The schema is the same on both, but the report should state the version used.
