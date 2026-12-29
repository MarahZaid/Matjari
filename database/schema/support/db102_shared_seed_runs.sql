-- Checkpoint table of the 50M bulk loader. It has no migration number: apps/api/scripts/shared-seed.mjs creates it.
-- The statement is the loader's own. The schema build stops if the two ever differ.
CREATE TABLE IF NOT EXISTS db102_shared_seed_runs (
  run_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  config JSON NOT NULL, stores_json JSON NOT NULL, next_order BIGINT UNSIGNED NOT NULL,
  items_loaded BIGINT UNSIGNED NOT NULL, load_seconds DOUBLE NOT NULL, verified_through BIGINT UNSIGNED NOT NULL DEFAULT 0
) ENGINE=InnoDB;
