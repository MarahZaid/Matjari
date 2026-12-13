-- Apply only after the local target and both absent objects are verified.
-- Each DDL statement implicitly commits. Inspect any partial application.
ALTER TABLE products
  ADD COLUMN search_revision BIGINT UNSIGNED NOT NULL DEFAULT 0;

CREATE TABLE product_search_outbox (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id BIGINT UNSIGNED NOT NULL,
  store_id BIGINT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  revision BIGINT UNSIGNED NOT NULL,
  event_type ENUM('upsert', 'tombstone') NOT NULL,
  payload_version SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  payload JSON NOT NULL,
  state ENUM('pending', 'leased', 'delivered', 'dead') NOT NULL DEFAULT 'pending',
  attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
  available_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  lease_token BINARY(16) NULL,
  lease_expires_at DATETIME(3) NULL,
  last_error_code VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  delivered_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_product_search_revision (tenant_id, store_id, product_id, revision),
  KEY ix_product_search_ready (state, available_at, id),
  KEY ix_product_search_leases (state, lease_expires_at, id),
  KEY ix_product_search_retention (state, delivered_at, id),
  CONSTRAINT chk_product_search_revision CHECK (revision > 0 AND payload_version > 0),
  CONSTRAINT chk_product_search_payload CHECK (JSON_TYPE(payload) = 'OBJECT'),
  CONSTRAINT chk_product_search_lease CHECK (
    (state = 'leased' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (state <> 'leased' AND lease_token IS NULL AND lease_expires_at IS NULL)
  ),
  CONSTRAINT chk_product_search_delivery CHECK (
    (state = 'delivered' AND delivered_at IS NOT NULL)
    OR (state <> 'delivered' AND delivered_at IS NULL)
  )
) ENGINE=InnoDB;
