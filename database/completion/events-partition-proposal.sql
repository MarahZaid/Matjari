-- PROPOSAL ONLY. DO NOT EXECUTE on matjari_shared without Marah and Alaa approval.
-- The FK-bearing events table remains canonical. All INSERT/DELETE/account
-- semantics remain unchanged. This is a rebuildable analytics snapshot.
-- Match the tested laboratory layout, not an ALTER of events.
CREATE TABLE events_analytics_projection (
  id BIGINT UNSIGNED NOT NULL,
  event_time DATETIME(3) NOT NULL,
  tenant_id BIGINT UNSIGNED NULL,
  store_id BIGINT UNSIGNED NULL,
  customer_id BIGINT UNSIGNED NULL,
  event_type VARCHAR(70) NOT NULL,
  PRIMARY KEY (id,event_time)
) ENGINE=InnoDB
PARTITION BY RANGE COLUMNS(event_time) (
  PARTITION p_before VALUES LESS THAN ('2026-01-01'),
  PARTITION p01 VALUES LESS THAN ('2026-02-01'),
  PARTITION p02 VALUES LESS THAN ('2026-03-01'),
  PARTITION p03 VALUES LESS THAN ('2026-04-01'),
  PARTITION p04 VALUES LESS THAN ('2026-05-01'),
  PARTITION p05 VALUES LESS THAN ('2026-06-01'),
  PARTITION p06 VALUES LESS THAN ('2026-07-01'),
  PARTITION p07 VALUES LESS THAN ('2026-08-01'),
  PARTITION p08 VALUES LESS THAN ('2026-09-01'),
  PARTITION p09 VALUES LESS THAN ('2026-10-01'),
  PARTITION p10 VALUES LESS THAN ('2026-11-01'),
  PARTITION p11 VALUES LESS THAN ('2026-12-01'),
  PARTITION p12 VALUES LESS THAN ('2027-01-01'),
  PARTITION p_future VALUES LESS THAN (MAXVALUE)
);
-- Review disk, MDL, long-running transactions and snapshot consistency first.
-- In the lab only, after loading rows in id order, build these two indexes.
ALTER TABLE events_analytics_projection
  ADD INDEX ix_time_type(event_time,event_type),
  ADD INDEX ix_scope_time_type(tenant_id,store_id,event_time,event_type);

-- Example maintenance (NOT executed automatically):
-- ALTER TABLE events_analytics_projection REORGANIZE PARTITION p_future INTO (
--   PARTITION p202701 VALUES LESS THAN ('2027-02-01'),
--   PARTITION p_future VALUES LESS THAN (MAXVALUE)
-- );
-- No DROP PARTITION on canonical data. Switch analytics reads back to events
-- before retiring the projection; preserve old projection until verified.
