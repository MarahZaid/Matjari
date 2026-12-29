-- The smallest table that could answer the admin overview alone. Read experiment only: not maintained.
CREATE TABLE order_platform_daily (order_date DATE NOT NULL, status ENUM('pending','confirmed','processing','shipped','delivered','cancelled') NOT NULL,
  currency CHAR(3) NOT NULL, order_count BIGINT NOT NULL, amount DECIMAL(30,2) NOT NULL, PRIMARY KEY (order_date, status, currency)) ENGINE=InnoDB;
INSERT INTO order_platform_daily SELECT order_date, status, currency, SUM(order_count), SUM(amount) FROM order_daily_totals GROUP BY order_date, status, currency;
