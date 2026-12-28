-- Undoes 017_proposed_users_role_lock_index.sql. Quick; works with the rights of marah.
SELECT DATABASE(), VERSION();
ALTER TABLE users DROP INDEX ix_users_platform_role, ALGORITHM=INPLACE, LOCK=NONE;
