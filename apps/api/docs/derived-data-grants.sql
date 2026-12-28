-- PROPOSAL for the database owner. Run after migrations 018 and 019, with the target schema selected.
-- The API only reads these tables. Without these rights it still answers, but reads all events or all products.
GRANT SELECT ON event_daily_counts TO 'matjari_app'@'localhost';
GRANT SELECT ON event_rollup_state TO 'matjari_app'@'localhost';
GRANT SELECT ON search_words TO 'matjari_app'@'localhost';
GRANT SELECT ON search_word_products TO 'matjari_app'@'localhost';
GRANT SELECT ON search_word_state TO 'matjari_app'@'localhost';
-- The account that runs apps/api/scripts/derived-data.mjs needs SELECT on events and products, and
-- SELECT, INSERT, UPDATE, DELETE on these five tables. It needs no other right.
