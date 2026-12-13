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
