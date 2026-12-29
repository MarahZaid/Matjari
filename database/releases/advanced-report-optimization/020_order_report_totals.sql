-- PROPOSAL ONLY. Measured on private MySQL 8.0.46 servers, not applied to any shared database.
-- Results: docs/db102/final/evidence/advanced-report-optimization. Procedure: DEPLOYMENT.md in this folder.
-- Kept outside database/migrations, like the reduced 016: it contains triggers, which the schema tools do not expect yet.
--
-- Daily order totals and daily product sales for the admin overview and the merchant sales report, exact at every commit:
--   answer = daily rows + order_total_changes, read by one statement.
-- Three triggers on orders append every change of an order to order_total_changes, in the transaction that makes the change.
-- They only append, so orders never wait for each other here. derived-data.mjs refresh moves the changes into the daily rows.
-- The products of a changed order are read from order_items. The application writes them together with the order and never
-- changes them. If anything else updates or deletes items, two more triggers switch the totals off in the same transaction.
-- order_totals_guard() lets the API see, in the snapshot of its report, that all five triggers have existed without a break
-- since the daily rows were built. If not, the API reads orders.
-- The comments 'Matjari proposal 020' mark what belongs to this file: release.sh removes nothing without them.
--
-- Run it as an administrator: with binary logging, CREATE TRIGGER needs more than the TRIGGER right. That account becomes
-- the DEFINER of the triggers and must not be deleted, or no order can be written any more.
-- The API account needs no new right to write orders. To use the totals it needs the rights in 020_grants.sql; without them, or
-- before the first fill (derived-data.mjs rebuild), the API reads orders as before.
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
) ENGINE=InnoDB COMMENT='Matjari proposal 020';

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
) ENGINE=InnoDB COMMENT='Matjari proposal 020';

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
) ENGINE=InnoDB COMMENT='Matjari proposal 020';

-- Exactly one row. The daily rows are used only while fingerprint equals order_totals_guard(). NULL: not built, or switched off.
CREATE TABLE order_totals_state (
  id TINYINT UNSIGNED NOT NULL,
  fingerprint CHAR(64) NULL,
  rebuilt_at DATETIME(3) NULL,
  refreshed_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT chk_order_totals_state_one_row CHECK (id = 1)
) ENGINE=InnoDB COMMENT='Matjari proposal 020';
INSERT INTO order_totals_state (id) VALUES (1);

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

-- Items are only ever inserted by the application, so these two cost a checkout nothing.
CREATE TRIGGER order_items_totals_update AFTER UPDATE ON order_items FOR EACH ROW
  UPDATE order_totals_state SET fingerprint = NULL WHERE id = 1
    AND (OLD.order_id, OLD.tenant_id, OLD.store_id, OLD.product_id, OLD.currency, OLD.quantity, OLD.line_total)
     <> (NEW.order_id, NEW.tenant_id, NEW.store_id, NEW.product_id, NEW.currency, NEW.quantity, NEW.line_total);

CREATE TRIGGER order_items_totals_delete AFTER DELETE ON order_items FOR EACH ROW
  UPDATE order_totals_state SET fingerprint = NULL WHERE id = 1;

-- Identifies these five triggers by name, table and time of creation; NULL when one is missing. A trigger that was dropped and
-- created again has another time, because orders may have changed in between. It runs with the rights of its creator: the API
-- account sees no triggers, and the TRIGGER right would also let it drop them.
CREATE FUNCTION order_totals_guard() RETURNS CHAR(64) READS SQL DATA SQL SECURITY DEFINER COMMENT 'Matjari proposal 020'
  RETURN (SELECT IF(COUNT(*) = 5, SHA2(GROUP_CONCAT(trigger_name, ' ', event_object_table, ' ', created ORDER BY trigger_name), 256), NULL)
    FROM information_schema.triggers WHERE trigger_schema = DATABASE()
    AND (event_object_table = 'orders' AND trigger_name IN ('orders_totals_insert', 'orders_totals_update', 'orders_totals_delete')
      OR event_object_table = 'order_items' AND trigger_name IN ('order_items_totals_update', 'order_items_totals_delete')));
