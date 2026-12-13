-- APPROVED FOR PREPARATION ONLY. Select and verify the intended database explicitly.
-- Requires InnoDB, the existing products (tenant_id, store_id, id) unique key,
-- and users (id). Verify migration 006 before enabling full-range adjustments.
-- Verify the definition and enforced CHECKs on MySQL 8.0.46 and the target 8.4
-- release. MySQL 8.0 requires 8.0.16 or newer for enforced CHECK constraints.
-- Keep success records indefinitely; no automatic expiry, purge, or key reuse.
-- Product and actor deletion is restricted while a request record references them.
CREATE TABLE inventory_adjustment_requests (
  tenant_id BIGINT UNSIGNED NOT NULL,
  store_id BIGINT UNSIGNED NOT NULL,
  actor_user_id BIGINT UNSIGNED NOT NULL,
  idempotency_key VARBINARY(128) NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  request_fingerprint BINARY(32) NOT NULL,
  response_body JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (tenant_id, store_id, actor_user_id, idempotency_key),
  KEY ix_adjustment_requests_product (tenant_id, store_id, product_id),
  KEY ix_adjustment_requests_actor (actor_user_id),
  CONSTRAINT fk_adjustment_requests_product
    FOREIGN KEY (tenant_id, store_id, product_id)
    REFERENCES products (tenant_id, store_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_adjustment_requests_actor
    FOREIGN KEY (actor_user_id) REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT chk_adjustment_requests_key
    CHECK (OCTET_LENGTH(idempotency_key) BETWEEN 1 AND 128),
  CONSTRAINT chk_adjustment_requests_body
    CHECK (JSON_TYPE(response_body) = 'OBJECT')
) ENGINE=InnoDB;
-- DDL implicitly commits. On unexpected failure, inspect actual state before retrying.
-- Stop adjustment traffic before recovery. Preserve replay records and reconcile
-- with stock, movements and audit. Dropping this table is destructive and requires
-- separate approval and a restorable backup; it can make old retries apply twice.
