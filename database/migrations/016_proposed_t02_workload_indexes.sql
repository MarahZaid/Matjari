-- PROPOSAL ONLY. Measured on the private T01/T02 lab (docs/db102/final/T02.md), not applied to any shared database.
-- DEPLOY ORDER: release the API code with the JOIN_PREFIX hint first, then apply this file. With the earlier
-- API code these indexes made the home page about 7 times slower in the lab (54 ms -> 380 ms).
-- To roll back, drop the indexes first and only then return to the earlier code.
-- Numbers 012-015 are left free for the migrations already planned by the backend owner.
-- Select and verify the intended database explicitly. Check free disk space first: every ADD INDEX needs
-- space for the new index plus sort files. Save the T01 "before" ranking before applying this file.
-- The two DROP INDEX clauses remove an index whose columns are a left prefix of its replacement.
SELECT DATABASE(), VERSION();

-- Newest products across all stores (home page, search) and the price filter/sort.
-- The home page also needs the JOIN_PREFIX hint in apps/api/src/public-catalogue.js.
ALTER TABLE products
  ADD INDEX ix_products_active_newest (active, created_at DESC, id DESC),
  ADD INDEX ix_products_active_price (active, currency, price, id),
  ALGORITHM=INPLACE, LOCK=NONE;

-- 1. Merchant orders filtered by status. 2. Admin order totals by date.
-- 3. Merchant sales totals: the old (tenant_id, store_id, placed_at) index made covering.
ALTER TABLE orders
  ADD INDEX ix_orders_store_status (tenant_id, store_id, status, id),
  ADD INDEX ix_orders_placed_report (placed_at, status, currency, total_amount),
  ADD INDEX ix_orders_store_report (tenant_id, store_id, placed_at, status, payment_status, currency, total_amount),
  DROP INDEX ix_orders_store_time,
  ALGORITHM=INPLACE, LOCK=NONE;

-- Admin events by type and by day, answered from the index alone.
ALTER TABLE events
  ADD INDEX ix_events_time_type (event_time, event_type),
  DROP INDEX ix_events_time,
  ALGORITHM=INPLACE, LOCK=NONE;

-- Rollback:
-- ALTER TABLE products DROP INDEX ix_products_active_newest, DROP INDEX ix_products_active_price;
-- ALTER TABLE orders ADD INDEX ix_orders_store_time (tenant_id, store_id, placed_at),
--   DROP INDEX ix_orders_store_status, DROP INDEX ix_orders_placed_report, DROP INDEX ix_orders_store_report;
-- ALTER TABLE events ADD INDEX ix_events_time (event_time), DROP INDEX ix_events_time_type;
