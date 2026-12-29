-- Undoes 020_order_report_totals.sql. No order is changed: everything here is derived from orders.
-- RUN IT WITH release.sh rollback, which first checks that the objects with these names belong to 020.
-- The order matters: without the function the API stops using the totals, then the triggers go, then the tables they write to.
-- So orders can be written after every single step, and an interrupted rollback is completed by running it again.
SELECT DATABASE(), VERSION();
DROP FUNCTION IF EXISTS order_totals_guard;
DROP TRIGGER IF EXISTS orders_totals_insert;
DROP TRIGGER IF EXISTS orders_totals_update;
DROP TRIGGER IF EXISTS orders_totals_delete;
DROP TRIGGER IF EXISTS order_items_totals_update;
DROP TRIGGER IF EXISTS order_items_totals_delete;
DROP TABLE IF EXISTS order_totals_state, order_total_changes, order_daily_totals, product_daily_sales;
