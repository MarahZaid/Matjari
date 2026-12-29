-- Rejected strategy: only the changed store and day is recorded; reports count such days from orders until they are counted again.
CREATE TABLE order_dirty_days (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, tenant_id BIGINT UNSIGNED NOT NULL, store_id BIGINT UNSIGNED NOT NULL, order_date DATE NOT NULL,
  PRIMARY KEY (tenant_id, store_id, order_date, id), KEY (id)) ENGINE=InnoDB;
CREATE TRIGGER orders_totals_insert AFTER INSERT ON orders FOR EACH ROW INSERT INTO order_dirty_days (tenant_id, store_id, order_date) VALUES (NEW.tenant_id, NEW.store_id, DATE(NEW.placed_at));
CREATE TRIGGER orders_totals_update AFTER UPDATE ON orders FOR EACH ROW INSERT INTO order_dirty_days (tenant_id, store_id, order_date) VALUES (NEW.tenant_id, NEW.store_id, DATE(NEW.placed_at));
