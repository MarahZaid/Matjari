-- Rights for 020, run after it with the schema selected. Replace the account names. Writing orders needs none of them.
-- The API reads the totals. Without these rights it reads orders, as before.
GRANT SELECT ON order_daily_totals TO 'matjari_app'@'localhost';
GRANT SELECT ON product_daily_sales TO 'matjari_app'@'localhost';
GRANT SELECT ON order_total_changes TO 'matjari_app'@'localhost';
GRANT SELECT ON order_totals_state TO 'matjari_app'@'localhost';
GRANT EXECUTE ON FUNCTION order_totals_guard TO 'matjari_app'@'localhost';
-- The account that runs derived-data.mjs ... orders needs the same, and also SELECT on orders, order_items and stores, INSERT,
-- UPDATE and DELETE on these four tables, and TRIGGER on orders and order_items, only to compare the triggers with this release.
-- For verify alone, no INSERT, UPDATE or DELETE is needed.
