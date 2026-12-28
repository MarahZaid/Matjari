-- REVIEW REFERENCE ONLY; do not execute on shared MySQL.
-- Full application schema from migration 001–011, not a new migration.
-- For exact SHOW CREATE-based tested DDL, run lab.py rehearse; see its evidence/full-tested-schema.sql.

-- SOURCE 001_create_matjari.sql SHA256=15e4d86d70de9c5242f141298b4e654dc8c7e4d5a9951c3887bf858bc9c3941f
-- MATJARI: initial shared-schema multi-tenant design
-- Target: MySQL 8.4, InnoDB. NEW database only; does not touch matjari_test or shopdb.
-- Review with the entire team before first execution. Do not run as a recurring migration.
CREATE DATABASE IF NOT EXISTS matjari_completion_lab CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
USE matjari_completion_lab;

-- Identity and tenant administration
CREATE TABLE tenants (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(180) NOT NULL,
  slug VARCHAR(190) NOT NULL,
  plan ENUM('starter','business','enterprise') NOT NULL DEFAULT 'starter',
  status ENUM('active','suspended') NOT NULL DEFAULT 'active',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id), UNIQUE KEY uq_tenants_slug (slug)
) ENGINE=InnoDB;

CREATE TABLE users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  full_name VARCHAR(160) NOT NULL,
  email VARCHAR(254) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  platform_role ENUM('customer','platform_admin') NOT NULL DEFAULT 'customer',
  status ENUM('active','disabled') NOT NULL DEFAULT 'active',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id), UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB;

CREATE TABLE tenant_memberships (
  tenant_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  role ENUM('owner','seller') NOT NULL DEFAULT 'seller',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (tenant_id, user_id),
  KEY ix_memberships_user (user_id),
  CONSTRAINT fk_memberships_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT,
  CONSTRAINT fk_memberships_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE stores (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(180) NOT NULL,
  slug VARCHAR(190) NOT NULL,
  description TEXT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  status ENUM('active','suspended') NOT NULL DEFAULT 'active',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_stores_slug (slug),
  UNIQUE KEY uq_stores_tenant_id (tenant_id,id),
  KEY ix_stores_tenant_status (tenant_id,status),
  CONSTRAINT fk_stores_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- Per-store catalog. Each product belongs to exactly one store.
CREATE TABLE categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id BIGINT UNSIGNED NOT NULL,
  store_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(120) NOT NULL,
  slug VARCHAR(140) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_categories_scope_id (tenant_id,store_id,id),
  UNIQUE KEY uq_categories_store_slug (store_id,slug),
  CONSTRAINT fk_categories_store FOREIGN KEY (tenant_id,store_id)
    REFERENCES stores(tenant_id,id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE products (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id BIGINT UNSIGNED NOT NULL,
  store_id BIGINT UNSIGNED NOT NULL,
  category_id BIGINT UNSIGNED NULL,
  sku VARCHAR(80) NOT NULL,
  name VARCHAR(220) NOT NULL,
  description TEXT NULL,
  image_url VARCHAR(1000) NULL,
  price DECIMAL(13,2) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_products_scope_id (tenant_id,store_id,id),
  UNIQUE KEY uq_products_store_sku (store_id,sku),
  KEY ix_products_store_active (tenant_id,store_id,active),
  KEY ix_products_category (tenant_id,store_id,category_id),
  CONSTRAINT chk_products_price CHECK (price >= 0),
  CONSTRAINT fk_products_store FOREIGN KEY (tenant_id,store_id)
    REFERENCES stores(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT fk_products_category FOREIGN KEY (tenant_id,store_id,category_id)
    REFERENCES categories(tenant_id,store_id,id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE inventory (
  product_id BIGINT UNSIGNED NOT NULL,
  tenant_id BIGINT UNSIGNED NOT NULL,
  store_id BIGINT UNSIGNED NOT NULL,
  quantity_on_hand INT UNSIGNED NOT NULL DEFAULT 0,
  reserved_quantity INT UNSIGNED NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (product_id),
  KEY ix_inventory_scope (tenant_id,store_id,product_id),
  CONSTRAINT chk_inventory_reserved CHECK (reserved_quantity <= quantity_on_hand),
  CONSTRAINT fk_inventory_product FOREIGN KEY (tenant_id,store_id,product_id)
    REFERENCES products(tenant_id,store_id,id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE inventory_movements (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id BIGINT UNSIGNED NOT NULL,
  store_id BIGINT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  actor_user_id BIGINT UNSIGNED NULL,
  movement_type ENUM('restock','sale','adjustment','return') NOT NULL,
  quantity_delta INT NOT NULL,
  note VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_movements_product_time (product_id,created_at),
  KEY ix_movements_scope_time (tenant_id,store_id,created_at),
  CONSTRAINT chk_movements_nonzero CHECK (quantity_delta <> 0),
  CONSTRAINT fk_movements_product FOREIGN KEY (tenant_id,store_id,product_id)
    REFERENCES products(tenant_id,store_id,id) ON DELETE RESTRICT,
  CONSTRAINT fk_movements_actor FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Customers are global identities and may shop from different tenants.
CREATE TABLE customers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  phone VARCHAR(30) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id), UNIQUE KEY uq_customers_user (user_id),
  CONSTRAINT fk_customers_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE customer_addresses (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  customer_id BIGINT UNSIGNED NOT NULL,
  label VARCHAR(60) NULL,
  recipient_name VARCHAR(160) NOT NULL,
  line1 VARCHAR(255) NOT NULL,
  line2 VARCHAR(255) NULL,
  city VARCHAR(120) NOT NULL,
  country VARCHAR(120) NOT NULL,
  postal_code VARCHAR(30) NULL,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (id), KEY ix_addresses_customer (customer_id),
  CONSTRAINT fk_addresses_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE carts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  customer_id BIGINT UNSIGNED NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id), UNIQUE KEY uq_carts_customer (customer_id),
  CONSTRAINT fk_carts_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE cart_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  cart_id BIGINT UNSIGNED NOT NULL,
  tenant_id BIGINT UNSIGNED NOT NULL,
  store_id BIGINT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  quantity INT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_cart_product (cart_id,product_id),
  KEY ix_cart_items_product_scope (tenant_id,store_id,product_id),
  CONSTRAINT chk_cart_quantity CHECK (quantity > 0),
  CONSTRAINT fk_cart_items_cart FOREIGN KEY (cart_id) REFERENCES carts(id) ON DELETE CASCADE,
  CONSTRAINT fk_cart_items_product FOREIGN KEY (tenant_id,store_id,product_id)
    REFERENCES products(tenant_id,store_id,id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- One checkout reference may contain multiple orders (one per store/currency group).
CREATE TABLE orders (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  checkout_reference CHAR(36) NOT NULL,
  tenant_id BIGINT UNSIGNED NOT NULL,
  store_id BIGINT UNSIGNED NOT NULL,
  customer_id BIGINT UNSIGNED NOT NULL,
  status ENUM('pending','confirmed','processing','shipped','delivered','cancelled') NOT NULL DEFAULT 'pending',
  payment_status ENUM('unpaid','paid','failed','refunded') NOT NULL DEFAULT 'unpaid',
  currency CHAR(3) NOT NULL,
  subtotal DECIMAL(15,2) NOT NULL,
  shipping_amount DECIMAL(15,2) NOT NULL DEFAULT 0,
  total_amount DECIMAL(15,2) NOT NULL,
  shipping_name VARCHAR(160) NULL,
  shipping_address TEXT NULL,
  placed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_orders_scope_id (tenant_id,store_id,id),
  KEY ix_orders_customer_time (customer_id,placed_at),
  KEY ix_orders_store_time (tenant_id,store_id,placed_at),
  KEY ix_orders_checkout_ref (checkout_reference),
  CONSTRAINT chk_orders_totals CHECK (subtotal >= 0 AND shipping_amount >= 0 AND total_amount >= 0),
  CONSTRAINT fk_orders_store FOREIGN KEY (tenant_id,store_id)
    REFERENCES stores(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT fk_orders_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE order_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id BIGINT UNSIGNED NOT NULL,
  tenant_id BIGINT UNSIGNED NOT NULL,
  store_id BIGINT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  product_name_snapshot VARCHAR(220) NOT NULL,
  sku_snapshot VARCHAR(80) NOT NULL,
  unit_price DECIMAL(13,2) NOT NULL,
  currency CHAR(3) NOT NULL,
  quantity INT UNSIGNED NOT NULL,
  line_total DECIMAL(15,2) NOT NULL,
  PRIMARY KEY (id),
  KEY ix_order_items_order (tenant_id,store_id,order_id),
  KEY ix_order_items_product (tenant_id,store_id,product_id),
  CONSTRAINT chk_order_items_values CHECK (unit_price >= 0 AND quantity > 0 AND line_total >= 0),
  CONSTRAINT fk_order_items_order FOREIGN KEY (tenant_id,store_id,order_id)
    REFERENCES orders(tenant_id,store_id,id) ON DELETE RESTRICT,
  CONSTRAINT fk_order_items_product FOREIGN KEY (tenant_id,store_id,product_id)
    REFERENCES products(tenant_id,store_id,id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- Educational payment records only; do not store card details.
CREATE TABLE payments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id BIGINT UNSIGNED NOT NULL,
  method ENUM('demo','cash_on_delivery','manual') NOT NULL DEFAULT 'demo',
  status ENUM('pending','succeeded','failed','refunded') NOT NULL DEFAULT 'pending',
  amount DECIMAL(15,2) NOT NULL,
  currency CHAR(3) NOT NULL,
  reference_code VARCHAR(120) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_payments_order (order_id),
  CONSTRAINT chk_payments_amount CHECK (amount >= 0),
  CONSTRAINT fk_payments_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- Append-only events are useful for large-scale analytics benchmarks.
CREATE TABLE events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id BIGINT UNSIGNED NULL,
  store_id BIGINT UNSIGNED NULL,
  customer_id BIGINT UNSIGNED NULL,
  event_type VARCHAR(70) NOT NULL,
  event_time DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  metadata JSON NULL,
  PRIMARY KEY (id),
  KEY ix_events_time (event_time),
  KEY ix_events_tenant_time (tenant_id,event_time),
  KEY ix_events_store_time (tenant_id,store_id,event_time),
  KEY ix_events_customer_time (customer_id,event_time),
  CONSTRAINT fk_events_store FOREIGN KEY (tenant_id,store_id)
    REFERENCES stores(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT fk_events_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL,
  CONSTRAINT chk_events_store_tenant CHECK (store_id IS NULL OR tenant_id IS NOT NULL)
) ENGINE=InnoDB;

CREATE TABLE audit_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  actor_user_id BIGINT UNSIGNED NULL,
  tenant_id BIGINT UNSIGNED NULL,
  entity_type VARCHAR(60) NOT NULL,
  entity_id BIGINT UNSIGNED NULL,
  action VARCHAR(70) NOT NULL,
  details JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_audit_tenant_time (tenant_id,created_at),
  KEY ix_audit_actor_time (actor_user_id,created_at),
  CONSTRAINT fk_audit_actor FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_audit_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- Initial validation (should list 17 tables)
SHOW TABLES;
SELECT COUNT(*) AS created_tables
FROM information_schema.tables WHERE table_schema = 'matjari_completion_lab' AND table_type = 'BASE TABLE';


-- SOURCE 002_proposed_store_media.sql SHA256=31931cf3634b54d1b3a3e432fa4157413cb0a8476a0105aac49344526343d991
-- PROPOSAL ONLY: review and execute manually on a chosen database after team coordination.
-- No USE statement: select the intended database explicitly in your SQL client.
CREATE TABLE store_media (
  tenant_id BIGINT UNSIGNED NOT NULL,
  store_id BIGINT UNSIGNED NOT NULL,
  content_type VARCHAR(32) NOT NULL,
  image_data MEDIUMBLOB NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (tenant_id, store_id),
  CONSTRAINT fk_store_media_store FOREIGN KEY (tenant_id, store_id)
    REFERENCES stores (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT chk_store_media_type CHECK (content_type = 'image/webp'),
  CONSTRAINT chk_store_media_size CHECK (OCTET_LENGTH(image_data) <= 262144)
) ENGINE=InnoDB;
-- Rollback, only after backing up desired images: DROP TABLE store_media;


-- SOURCE 003_proposed_store_categories.sql SHA256=edb074d3357a8ff34732fcc197c5726d2a06277fc08194e4a7092662ea8bcf31
-- PROPOSAL ONLY. Select the intended database explicitly before manual execution.
CREATE TABLE store_categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(120) NOT NULL,
  slug VARCHAR(140) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_store_categories_slug (slug)
) ENGINE=InnoDB;

INSERT INTO store_categories (name, slug) VALUES
  ('Fashion','fashion'), ('Home & Living','home-living'), ('Electronics','electronics'),
  ('Beauty','beauty'), ('Books','books'), ('Accessories','accessories'),
  ('Sports','sports'), ('Food & Grocery','food-grocery'), ('Other','other');

ALTER TABLE stores
  ADD COLUMN store_category_id BIGINT UNSIGNED NULL,
  ADD KEY ix_stores_category_status (store_category_id, status, id),
  ADD CONSTRAINT fk_stores_store_category FOREIGN KEY (store_category_id)
    REFERENCES store_categories (id) ON DELETE RESTRICT;

-- Manual rollback, after reviewing any classification data to retain:
-- ALTER TABLE stores DROP FOREIGN KEY fk_stores_store_category,
--   DROP INDEX ix_stores_category_status, DROP COLUMN store_category_id;
-- DROP TABLE store_categories;


-- SOURCE 004_proposed_db102_query_indexes.sql SHA256=3d08cab825f426d14a073f26a16b596bc70a0497efb53fcbecdbad290d0c022e
-- PROPOSAL ONLY. The isolated DB-102 experiment tested these indexes.
-- Select an explicitly reviewed target with the database owner; no USE statement.
-- Creating indexes consumes storage, increases write costs, and DDL may implicitly
-- commit or wait for metadata locks. Measure the actual workload first.
CREATE INDEX ix_audit_time_id ON audit_logs (created_at, id);
CREATE INDEX ix_stores_status_name_id ON stores (status, name, id);
-- Rollback only after review: DROP INDEX ix_audit_time_id ON audit_logs;
-- DROP INDEX ix_stores_status_name_id ON stores;


-- SOURCE 005_proposed_product_media.sql SHA256=dd33e3833ab16f736c2983b468be28cb123de2c5a58e99bcb6a4c5ae34b0a43e
-- PROPOSAL ONLY. Select and verify the intended database explicitly before execution.
-- Confirm product_media is absent, foreign_key_checks is enabled, and products is
-- InnoDB with BIGINT UNSIGNED scope columns and a unique (tenant_id, store_id, id) key.
-- Recheck the target before deployment. DDL implicitly commits and may wait on metadata locks.
SELECT DATABASE(), VERSION(), @@SESSION.foreign_key_checks;
SELECT TABLE_NAME
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_media';
SHOW CREATE TABLE products;

CREATE TABLE product_media (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id BIGINT UNSIGNED NOT NULL,
  store_id BIGINT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  position TINYINT UNSIGNED NOT NULL,
  content_type VARCHAR(32) NOT NULL,
  image_data MEDIUMBLOB NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_product_media_scope_position (tenant_id, store_id, product_id, position),
  CONSTRAINT fk_product_media_product FOREIGN KEY (tenant_id, store_id, product_id)
    REFERENCES products (tenant_id, store_id, id) ON DELETE CASCADE,
  CONSTRAINT chk_product_media_position CHECK (position BETWEEN 1 AND 5),
  CONSTRAINT chk_product_media_type CHECK (CAST(content_type AS BINARY) = _binary'image/webp'),
  CONSTRAINT chk_product_media_size CHECK (OCTET_LENGTH(image_data) BETWEEN 1 AND 262144)
) ENGINE=InnoDB;

-- Destructive reverse migration requires approval, a backup of all media,
-- and coordination with consumers before issuing DROP TABLE product_media.


-- SOURCE 006_proposed_inventory_movement_delta.sql SHA256=eb47a2ed1d0b0e149c0ea4fb4d7ec94253979bbacdf39489a477eb1230249f39
-- PROPOSAL ONLY. Select and verify the intended database explicitly before execution.
-- Confirm quantity_delta is signed INT NOT NULL and chk_movements_nonzero is enforced.
-- Capture the existing table definition and indexes for post-change comparison.
-- Plan for metadata locks and a table copy. DDL implicitly commits.
SELECT DATABASE(), VERSION(), @@SESSION.foreign_key_checks;
SHOW CREATE TABLE inventory_movements;
SHOW INDEX FROM inventory_movements;

-- Recreate the dependent CHECK in the same ALTER so there is no committed
-- intermediate schema without the nonzero constraint.
ALTER TABLE inventory_movements
  DROP CHECK chk_movements_nonzero,
  MODIFY COLUMN quantity_delta BIGINT NOT NULL,
  ADD CONSTRAINT chk_movements_nonzero CHECK (quantity_delta <> 0);

-- Reverse narrowing requires approval, backup, and a write pause. Proceed only
-- if every delta fits signed INT and preserve the CHECK in the reverse ALTER.
-- Read-only range check for recovery (must return no rows):
-- SELECT id, quantity_delta FROM inventory_movements
-- WHERE quantity_delta NOT BETWEEN -2147483648 AND 2147483647;


-- SOURCE 007_proposed_product_constraints.sql SHA256=49844ce83d1edb429b403c84e40606342fcb85f26e7d0d0209c9dfc509636758
-- PROPOSAL ONLY. Select and verify the intended database explicitly before execution.
-- Confirm the products definition, including non-null sku and active, and the
-- existing store-scoped SKU unique key. Run the SELECT below separately and
-- resolve any returned rows before applying the ALTER. DDL implicitly commits.
SELECT DATABASE(), VERSION(), @@SESSION.sql_mode;
SHOW CREATE TABLE products;

SELECT tenant_id, store_id, id, sku, HEX(sku) AS sku_bytes, active
FROM products
WHERE sku IS NULL
   OR CHAR_LENGTH(sku) NOT BETWEEN 1 AND 80
   OR REGEXP_LIKE(sku, '[^A-Z0-9_-]', 'c')
   OR active IS NULL
   OR active NOT IN (0, 1);

-- Check for a disallowed character anywhere, including a trailing newline.
-- The match flag controls case sensitivity without changing the SKU collation.
ALTER TABLE products
  ADD CONSTRAINT chk_products_sku_format CHECK (
    CHAR_LENGTH(sku) BETWEEN 1 AND 80
    AND NOT REGEXP_LIKE(sku, '[^A-Z0-9_-]', 'c')
  ),
  ADD CONSTRAINT chk_products_active CHECK (active IN (0, 1));

-- A reviewed reverse migration can drop chk_products_sku_format and
-- chk_products_active in one ALTER. This reopens writes outside those domains.
-- Recover any separately remediated product data from its own backup.


-- SOURCE 008_proposed_inventory_adjustment_requests.sql SHA256=ac61c0685fdfaa4c48466693f4d8c380f745d5d9c6495b08d205fbc63c5e0adb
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


-- SOURCE 009_proposed_product_search_outbox.sql SHA256=4736800dd4260ec785d548e8b1db79ce093f13d8749b672a7b983f051553071d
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


-- SOURCE 010_proposed_products_store_newest_index.sql SHA256=4cf771789a6e05b61eab943580574538e4e7091b5c663a9cf830f8fc53c4ffc3
-- Proposal only. Verify the selected database, target definition, and approval.
-- Check for an equivalent key and rehearse the exact ALTER on a disposable restore.
ALTER TABLE products
  ADD INDEX ix_products_store_active_newest
    (tenant_id, store_id, active, created_at DESC, id DESC),
  ALGORITHM=INPLACE,
  LOCK=NONE;


-- SOURCE 011_proposed_checkout_requests.sql SHA256=fb9fcebb45e05d1231ceb55f4c74801e0042f3a90931dc55a734f4b4efd1c0e0
-- Apply locally first, then coordinate shared deployment.

CREATE TABLE checkout_requests (
    customer_id BIGINT UNSIGNED NOT NULL,

    idempotency_key VARCHAR(128)
        CHARACTER SET ascii COLLATE ascii_bin NOT NULL,

    request_hash CHAR(64)
        CHARACTER SET ascii COLLATE ascii_bin NOT NULL,

    response_json JSON NOT NULL,

    created_at DATETIME(3)
        NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (customer_id, idempotency_key),

    CONSTRAINT fk_checkout_requests_customer
        FOREIGN KEY (customer_id)
        REFERENCES customers(id)
        ON DELETE RESTRICT

) ENGINE=InnoDB;
