-- PROPOSAL ONLY. Measured on the private T02 lab (docs/db102/final/T02.md), not applied to any shared database.
-- Daily event totals for the admin reports. Only finished days are stored; the current day is always counted
-- from events, so checkout and page views never wait for a counter row.
-- There is no foreign key to events: partitioning events by event_time stays possible (T06).
-- Platform-wide totals for platform administrators only. No tenant, store or customer data is stored here.
-- After this file run: node apps/api/scripts/derived-data.mjs refresh --approved events   (then once a day)
-- Order against the API release does not matter: the API counts from events while these tables are missing or empty.
SELECT DATABASE(), VERSION();

CREATE TABLE event_daily_counts (
  event_date DATE NOT NULL,
  event_type VARCHAR(70) NOT NULL,
  event_count BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (event_date, event_type)
) ENGINE=InnoDB;

-- One row. Days up to sealed_through are complete in event_daily_counts.
-- Events with an id above checked_event_id are checked for late arrivals in already finished days.
CREATE TABLE event_rollup_state (
  id TINYINT UNSIGNED NOT NULL,
  sealed_through DATE NULL,
  checked_event_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  seen_event_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  refreshed_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT chk_event_rollup_state_one_row CHECK (id = 1)
) ENGINE=InnoDB;

-- Rollback: DROP TABLE event_daily_counts, event_rollup_state;
