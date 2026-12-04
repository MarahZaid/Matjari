-- PROPOSAL ONLY. The isolated DB-102 experiment tested these indexes.
-- Select an explicitly reviewed target with the database owner; no USE statement.
-- Creating indexes consumes storage, increases write costs, and DDL may implicitly
-- commit or wait for metadata locks. Measure the actual workload first.
CREATE INDEX ix_audit_time_id ON audit_logs (created_at, id);
CREATE INDEX ix_stores_status_name_id ON stores (status, name, id);
-- Rollback only after review: DROP INDEX ix_audit_time_id ON audit_logs;
-- DROP INDEX ix_stores_status_name_id ON stores;
