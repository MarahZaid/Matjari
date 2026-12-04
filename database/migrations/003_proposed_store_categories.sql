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
