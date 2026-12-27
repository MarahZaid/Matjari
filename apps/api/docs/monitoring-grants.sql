-- FOR ALAA, on the shared MySQL server (alaadere, 8.0.46), as an administrator. No restart, no table changes.
-- Creates a monitoring account that cannot read or change any Matjari table.
-- 'localhost' is right: connections through Tailscale reach MySQL as localhost.
-- The first statement prints a generated password once. Send it to Marah privately.
CREATE USER 'matjari_monitor'@'localhost' IDENTIFIED BY RANDOM PASSWORD;
GRANT PROCESS ON *.* TO 'matjari_monitor'@'localhost';
GRANT SELECT ON performance_schema.data_lock_waits TO 'matjari_monitor'@'localhost';
SHOW GRANTS FOR 'matjari_monitor'@'localhost';
-- Undo: DROP USER 'matjari_monitor'@'localhost';
