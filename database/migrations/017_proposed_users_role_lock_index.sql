-- PROPOSAL ONLY. Measured on the private T05 lab (docs/db102/final/T05.md), not applied to any shared database.
-- Select and verify the intended database explicitly before execution.
-- Admin status and membership changes run
--   SELECT id, status FROM users WHERE platform_role = 'platform_admin' ORDER BY id FOR UPDATE
-- Without this index InnoDB scans the table and locks every user row, so one admin action
-- waits for, and blocks, every customer's cart and checkout transaction.
SELECT DATABASE(), VERSION();
ALTER TABLE users
  ADD INDEX ix_users_platform_role (platform_role, id),
  ALGORITHM=INPLACE, LOCK=NONE;
-- Rollback: ALTER TABLE users DROP INDEX ix_users_platform_role;
