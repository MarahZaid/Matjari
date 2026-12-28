-- PROPOSAL ONLY. Measured on the private T02 lab (docs/db102/final/T02.md), not applied to any shared database.
-- A word index for product searches that match little or nothing; those otherwise read every product.
-- Needed for large catalogues only: with 100,000 products the scan stays far below the 2 second target.
-- The index only proposes products. The API still checks the original text condition, the product, its store and
-- its tenant, and always checks products changed since the last refresh directly, so a stale index hides nothing.
-- After this file run: node apps/api/scripts/derived-data.mjs refresh --approved search   (then regularly)
-- Order against the API release does not matter: the API scans while these tables are missing or not filled.
SELECT DATABASE(), VERSION();

CREATE TABLE search_words (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  word VARCHAR(200) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  products INT UNSIGNED NOT NULL, -- estimate, used to choose the rarest word
  PRIMARY KEY (id),
  UNIQUE KEY uq_search_words_word (word)
) ENGINE=InnoDB;

CREATE TABLE search_word_products (
  word_id INT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (word_id, product_id)
) ENGINE=InnoDB;

-- One row. Products changed at or after indexed_through are not trusted to be in the index.
CREATE TABLE search_word_state (
  id TINYINT UNSIGNED NOT NULL,
  indexed_through DATETIME(3) NULL,
  products INT UNSIGNED NOT NULL DEFAULT 0,
  running_through DATETIME(3) NULL,
  running_after_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  CONSTRAINT chk_search_word_state_one_row CHECK (id = 1)
) ENGINE=InnoDB;

ALTER TABLE products ADD INDEX ix_products_updated (updated_at), ALGORITHM=INPLACE, LOCK=NONE;

-- Rollback: DROP TABLE search_word_products, search_words, search_word_state; ALTER TABLE products DROP INDEX ix_products_updated;
