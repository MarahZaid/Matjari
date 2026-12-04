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
