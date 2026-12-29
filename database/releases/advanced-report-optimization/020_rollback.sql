-- Undoes 020_order_report_totals.sql. Needs DROP and TRIGGER. No order is changed: everything here is derived from orders.
-- The order matters: the API stops using the totals first, then the triggers go, then the tables they write to.
SELECT DATABASE(), VERSION();
DELETE FROM order_totals_state;
DROP TRIGGER IF EXISTS orders_totals_insert;
DROP TRIGGER IF EXISTS orders_totals_update;
DROP TRIGGER IF EXISTS orders_totals_delete;
DROP TABLE order_totals_state, order_total_changes, order_daily_totals, product_daily_sales;
