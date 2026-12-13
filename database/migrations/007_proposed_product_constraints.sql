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
