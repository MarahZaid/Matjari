-- PROPOSAL ONLY. Measured on private MySQL 8.0.46 servers, not applied to any shared database.
-- Results: docs/db102/final/evidence/advanced-report-optimization. Procedure: DEPLOYMENT.md in this folder.
-- Kept outside database/migrations, like the reduced 016: it contains triggers, which the schema tools do not expect yet.
--
-- Daily order totals and daily product sales for the admin overview and the merchant sales report, exact at every commit:
--   answer = daily rows + order_total_changes, read by one statement.
-- Three triggers append every change of an order to order_total_changes, in the transaction that makes the change.
-- They only append, so orders never wait for each other here. derived-data.mjs refresh moves the changes into the daily rows.
-- The products of a changed order are read from order_items. The application writes them together with the order and never
-- changes them. After editing order_items by hand, run: derived-data.mjs rebuild --approved orders
--
-- Run it as an administrator: with binary logging, CREATE TRIGGER needs more than the TRIGGER right. That account becomes
-- the DEFINER of the triggers and must not be deleted, or no order can be written any more.
-- The API account needs no new right to write orders. To use the totals it needs SELECT on the four tables; without it, or
-- before the first fill, the API reads orders as before.
SELECT DATABASE(), VERSION();

CREATE TABLE order_daily_totals (
  tenant_id BIGINT UNSIGNED NOT NULL,
  store_id BIGINT UNSIGNED NOT NULL,
  order_date DATE NOT NULL,
  status ENUM('pending','confirmed','processing','shipped','delivered','cancelled') NOT NULL,
  payment_status ENUM('unpaid','paid','failed','refunded') NOT NULL,
  currency CHAR(3) NOT NULL,
  order_count BIGINT NOT NULL,
  amount DECIMAL(30,2) NOT NULL,
  PRIMARY KEY (tenant_id, store_id, order_date, status, payment_status, currency),
  KEY ix_order_daily_totals_date (order_date, status, currency, order_count, amount)
) ENGINE=InnoDB;

-- Units and revenue of the products in orders that are not cancelled.
CREATE TABLE product_daily_sales (
  tenant_id BIGINT UNSIGNED NOT NULL,
  store_id BIGINT UNSIGNED NOT NULL,
  order_date DATE NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  currency CHAR(3) NOT NULL,
  units BIGINT NOT NULL,
  amount DECIMAL(30,2) NOT NULL,
  PRIMARY KEY (tenant_id, store_id, order_date, product_id, currency)
) ENGINE=InnoDB;

-- Signed changes that are not in the daily rows yet: +1 order, -1 order, and the amount with the same sign.
CREATE TABLE order_total_changes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id BIGINT UNSIGNED NOT NULL,
  store_id BIGINT UNSIGNED NOT NULL,
  order_date DATE NOT NULL,
  order_id BIGINT UNSIGNED NOT NULL,
  status ENUM('pending','confirmed','processing','shipped','delivered','cancelled') NOT NULL,
  payment_status ENUM('unpaid','paid','failed','refunded') NOT NULL,
  currency CHAR(3) NOT NULL,
  order_count TINYINT NOT NULL,
  amount DECIMAL(15,2) NOT NULL,
  PRIMARY KEY (tenant_id, store_id, order_date, id),
  KEY ix_order_total_changes_id (id)
) ENGINE=InnoDB;

-- One row once the daily rows are complete. The API uses them only while this row exists.
CREATE TABLE order_totals_state (
  id TINYINT UNSIGNED NOT NULL,
  rebuilt_at DATETIME(3) NOT NULL,
  refreshed_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT chk_order_totals_state_one_row CHECK (id = 1)
) ENGINE=InnoDB;

CREATE TRIGGER orders_totals_insert AFTER INSERT ON orders FOR EACH ROW
  INSERT INTO order_total_changes (tenant_id, store_id, order_date, order_id, status, payment_status, currency, order_count, amount)
  VALUES (NEW.tenant_id, NEW.store_id, DATE(NEW.placed_at), NEW.id, NEW.status, NEW.payment_status, NEW.currency, 1, NEW.total_amount);

-- Two rows: the old state leaves, the new one arrives. Nothing when no reported column changed.
CREATE TRIGGER orders_totals_update AFTER UPDATE ON orders FOR EACH ROW
  INSERT INTO order_total_changes (tenant_id, store_id, order_date, order_id, status, payment_status, currency, order_count, amount)
  SELECT OLD.tenant_id, OLD.store_id, DATE(OLD.placed_at), OLD.id, OLD.status, OLD.payment_status, OLD.currency, -1, -OLD.total_amount FROM DUAL
  WHERE (OLD.id, OLD.tenant_id, OLD.store_id, DATE(OLD.placed_at), OLD.status, OLD.payment_status, OLD.currency, OLD.total_amount)
     <> (NEW.id, NEW.tenant_id, NEW.store_id, DATE(NEW.placed_at), NEW.status, NEW.payment_status, NEW.currency, NEW.total_amount)
  UNION ALL
  SELECT NEW.tenant_id, NEW.store_id, DATE(NEW.placed_at), NEW.id, NEW.status, NEW.payment_status, NEW.currency, 1, NEW.total_amount FROM DUAL
  WHERE (OLD.id, OLD.tenant_id, OLD.store_id, DATE(OLD.placed_at), OLD.status, OLD.payment_status, OLD.currency, OLD.total_amount)
     <> (NEW.id, NEW.tenant_id, NEW.store_id, DATE(NEW.placed_at), NEW.status, NEW.payment_status, NEW.currency, NEW.total_amount);

CREATE TRIGGER orders_totals_delete AFTER DELETE ON orders FOR EACH ROW
  INSERT INTO order_total_changes (tenant_id, store_id, order_date, order_id, status, payment_status, currency, order_count, amount)
  VALUES (OLD.tenant_id, OLD.store_id, DATE(OLD.placed_at), OLD.id, OLD.status, OLD.payment_status, OLD.currency, -1, -OLD.total_amount);
