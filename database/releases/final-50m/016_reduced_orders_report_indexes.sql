-- DEPLOYMENT VARIANT of database/migrations/016_proposed_t02_workload_indexes.sql, for the shared 50M dataset.
-- Not applied to any shared database yet. Selected by docs/db102/final/evidence/final-50m (before/ and t01-before/).
-- Run it only through release.sh in this folder; see docs/db102/final/RELEASE-50M.md.
--
-- APPLY EITHER THIS FILE OR THE ORIGINAL 016, NEVER BOTH. This file stays outside database/migrations on purpose,
-- so that no script which applies that folder can pick up both.
--   Original 016 already applied: this file fails with 1091 (ix_orders_store_time is already gone) and changes nothing.
--   This file already applied: the original 016 would still add its two products indexes, then fail with 1091.
--
-- Two new indexes. ix_orders_store_time (tenant_id, store_id, placed_at) is dropped in the same statement, because it is
-- a left prefix of ix_orders_store_report. The foreign key fk_orders_store keeps two other usable indexes:
-- uq_orders_scope_id and ix_orders_store_report.
-- Deferred from the original: ix_orders_store_status, ix_events_time_type and both products indexes.
SELECT DATABASE(), VERSION();
ALTER TABLE orders
  ADD INDEX ix_orders_placed_report (placed_at, status, currency, total_amount),
  ADD INDEX ix_orders_store_report (tenant_id, store_id, placed_at, status, payment_status, currency, total_amount),
  DROP INDEX ix_orders_store_time,
  ALGORITHM=INPLACE, LOCK=NONE;
