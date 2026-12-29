-- Rejected strategy: every order updates its total at once.
CREATE TRIGGER orders_totals_insert AFTER INSERT ON orders FOR EACH ROW
  INSERT INTO order_daily_totals VALUES (NEW.tenant_id, NEW.store_id, DATE(NEW.placed_at), NEW.status, NEW.payment_status, NEW.currency, 1, NEW.total_amount)
  ON DUPLICATE KEY UPDATE order_count = order_count + 1, amount = amount + NEW.total_amount;
CREATE TRIGGER orders_totals_update AFTER UPDATE ON orders FOR EACH ROW
  INSERT INTO order_daily_totals VALUES
    (OLD.tenant_id, OLD.store_id, DATE(OLD.placed_at), OLD.status, OLD.payment_status, OLD.currency, -1, -OLD.total_amount),
    (NEW.tenant_id, NEW.store_id, DATE(NEW.placed_at), NEW.status, NEW.payment_status, NEW.currency, 1, NEW.total_amount)
  ON DUPLICATE KEY UPDATE order_count = order_count + VALUES(order_count), amount = amount + VALUES(amount);
