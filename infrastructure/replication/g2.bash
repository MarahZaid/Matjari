# Frozen post-cleanup set. Never infer an expected boundary from either server.
g2_alaa=2dd61afe-0391-11f2-b226-00155d801291
g2_hiba=9446c4a2-0482-11f2-bda9-8c5d2bc14825
g2_set="$g2_alaa:1-11042,$g2_hiba:1"
g2_seal="@@read_only AND @@super_read_only AND @@skip_replica_start
 AND @@enforce_gtid_consistency='ON' AND @@gtid_mode='ON' AND @@log_bin
 AND @@binlog_format='ROW' AND @@sync_binlog=1 AND @@innodb_flush_log_at_trx_commit=1
 AND @@event_scheduler='DISABLED' AND @@version LIKE '8.0.46%'
 AND GTID_SUBSET(@@global.gtid_executed,'$g2_set')
 AND GTID_SUBSET('$g2_set',@@global.gtid_executed)
 AND GTID_SUBSET(@@global.gtid_purged,'$g2_set')
 AND NOT EXISTS(SELECT 1 FROM information_schema.schemata WHERE schema_name NOT IN
 ('mysql','performance_schema','information_schema','sys','matjari_shared'))
 AND (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='matjari_shared' AND engine='InnoDB')=24"
