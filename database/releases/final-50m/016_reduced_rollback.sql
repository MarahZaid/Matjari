-- Undoes 016_reduced_orders_report_indexes.sql. Builds ix_orders_store_time again, so it needs time, disk space and
-- the same quiet moment as the migration. Works with the rights of marah (no DROP needed).
SELECT DATABASE(), VERSION();
ALTER TABLE orders
  ADD INDEX ix_orders_store_time (tenant_id, store_id, placed_at),
  DROP INDEX ix_orders_placed_report,
  DROP INDEX ix_orders_store_report,
  ALGORITHM=INPLACE, LOCK=NONE;
