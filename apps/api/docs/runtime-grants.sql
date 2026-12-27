-- Smallest rights the full API was tested with (tests/live.stack.sh in apps/web applies this file).
-- PROPOSAL for the database owner: adapt the account and host, and review it before any shared use.
-- Run with the target schema selected. No DDL, no FILE, no GRANT OPTION, no schema-wide rights.
-- UPDATE (column) also satisfies the FOR UPDATE row locks, which MySQL refuses with SELECT alone.
-- shared-api.mjs always writes the search outbox and expects the account name matjari_api, so there also: GRANT SELECT, INSERT ON product_search_outbox.
GRANT SELECT, INSERT, UPDATE (status) ON users TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE (status) ON tenants TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE (role), DELETE ON tenant_memberships TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE ON stores TO 'matjari_app'@'localhost';
GRANT SELECT ON store_categories TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON store_media TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON categories TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON products TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON inventory TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON product_media TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE (id) ON inventory_movements TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE (created_at) ON inventory_adjustment_requests TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE ON customers TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON customer_addresses TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE ON carts TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON cart_items TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE ON orders TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT ON order_items TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT, UPDATE ON payments TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT ON checkout_requests TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT ON events TO 'matjari_app'@'localhost';
GRANT SELECT, INSERT ON audit_logs TO 'matjari_app'@'localhost';

-- Monitoring uses its own account: see monitoring-grants.sql.
