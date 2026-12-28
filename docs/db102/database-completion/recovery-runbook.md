# T07: backup and point-in-time recovery runbook (proposal + isolated drill)

**Status, 28 December 2026.** The drill below was run on a private lab with 5,000 orders and events: both good commits recovered, none lost, 36.0 s from the mistake to the checked restore ([evidence](evidence/t07-recovery.json)). For the shared server, the backup taken before the full load passed a gzip check. The backup after the load is pending, no schedule is installed, and a restore of the full dataset has not been timed ([storage record](evidence/shared-storage.txt)).

## Previous verified results (reuse)
See [P17](../p17/README.md#t07--show-scheduled-snapshots-mistake-and-replay) and [raw recovery](../p17/results.json). The measured small three-product fixture restored snapshot 125/70/60; replayed two good commits through position 792 before a bad price update, recovered 135/75/60. Snapshot restore/check 4.9872 s, replay/check 0.8539 s, rebuild including instance replacement 204.237 s. Zero intended transactions were lost. These are previous fixture measurements, not recoverability of 50M records. Do not repeat this exact old experiment merely to collect redundant evidence.

## New isolated complete-schema drill
Follow README commands. The script performs two scheduled full logical backups of the **real application schema**, source-data coordinate embedded in dump, require stable coordinates and SHA-256; good price changes, verified bad commit; archive closed binary log; extract the exact complete-transaction interval with mysqlbinlog, exclusive stop position before bad transaction. Restore to independent datadir/socket, compare **all** table counts and EXTENDED checksums at baseline, replay two good commits, check all table checksums against desired state and verify price values. Evidence includes actual backup bytes/duration, binary log coordinates, valid commits lost, incident-to-validation duration and gap to selected restore point. No cutover, archival transfer, application outage or production disaster is represented by the lab. Never run destructive drill on Alaa's server.

Running recovery requires extra disk for a second instance, snapshots and archive. For 1M or future 50M rehearsal, use capacity approval and measure backup size/restore separately. Restore is on a separate instance at the exact same MySQL version. This small drill rejects log rotation across the desired replay interval rather than silently omitting files. A real multi-log incident requires verified complete ordered chain across every file.

## Recurring strategy (proposed, not installed)
- Target RPO <=5 min; daily consistent full snapshot + verified closed/streamed binary log copies off-host at least every 5 min. RTO <=30 min is a proposed target, not a measured production promise. At 50M rows logical restore may exceed it; evaluate physical backup if needed after measuring actual duration.
- Record backup start/finish, version, schema hash, file bytes, encrypted off-host copy checksum and binlog coordinate. Treat lag in log archival, failed job, low disk, missing/damaged artifact and failed verification as alerts.
- Retention proposal: seven daily snapshots, four weekly copies and >=7 days of source/binlog history, **retain every log needed by every retained restorable snapshot** (longer for weekly snapshots). Never purge based only on age without index/manifest coverage and verified off-host copy. Off-host encrypted storage and 3-2-1 copies; restrict and audit backup identities, avoid writing any secret in command history. Test restore monthly and before major schema changes. No automatic retention deletes are installed.
- For the private normally stopped lab, reproducible one-shot periodic jobs:
```bash
python3 database/completion/lab.py snapshot --lab "$HOME/db102-recovery"
python3 database/completion/lab.py archive --lab "$HOME/db102-recovery"
```
Both jobs start only the checked private datadir, use a file lock, preserve all archived binlogs by SHA-256, and stop their process. A user systemd timer or cron on Ubuntu may schedule snapshot daily and archive every 5 minutes (course demonstration can use the finite two-tick drill). Example cron **for the disposable lab only**, with reviewed absolute paths:
```cron
0 2 * * * /usr/bin/python3 /home/USER/projects/Matjari-final-backend/database/completion/lab.py snapshot --lab /home/USER/db102-recovery >> /home/USER/db102-recovery/schedule.log 2>&1
*/5 * * * * /usr/bin/python3 /home/USER/projects/Matjari-final-backend/database/completion/lab.py archive --lab /home/USER/db102-recovery >> /home/USER/db102-recovery/schedule.log 2>&1
```
Templates not installed. Ensure PATH contains MySQL tools; cron overlap is rejected by file lock, requiring retry and alerting. This is not a shared continuously running service strategy. Alaa must approve a separate scheduler and read-only backup user for her real live server, privilege review (SELECT, SHOW VIEW, TRIGGER, plus required snapshot/binlog coordination privileges on that server version), source-data snapshot consistency, TLS, backups on independent storage, continuous log shipping, retention, and restore drill. Do not give application user backup privileges. No global settings/grants have been changed.

## Incident procedure
1. Notify owner/team, freeze writes and disable background writers via agreed application controls if coordinated; do not stop or overwrite source. Preserve immutable backup files, binlog index, closed/open log copies and current data; check source MySQL version, ROW format, durability and available log continuity.
2. Identify incident and last safe commit boundary from mysqlbinlog decoded transaction listing. Do not choose a timestamp blindly around simultaneous commits; use exact file/position and GTID if present. Record investigation start/incident time. Verify backup SHA and baseline row counts.
3. Provision separate matching MySQL version with private access and enough disk. Restore full dump with matching version mysql client. Verify table counts, schema, constraints and business totals.
4. For single segment, generate replay with `mysqlbinlog --verify-binlog-checksum --start-position=START --stop-position=BEFORE_BAD LOGFILE > replay.sql`. For multiple logs, use the first start position, intermediate entire files, and final exclusive stop position, in correct order, keeping whole transactions. Inspect GTID strategy and use an approved replica/recovery procedure; never blindly skip/reset GTIDs on production. Replay into only verified recovery target.
5. Verify exact customer/tenant scoped links, order totals per currency, audited affected rows, checksums and application read-only smoke. Reconcile legitimate subsequent transactions; selected restore point may intentionally exclude good later writes. Check RPO/RTO (latest recoverable committed event vs incident, incident-to-validated service including real cutover). Keep recovered system out of service on any failed check.
6. Only with owner + team approval repair affected data or perform controlled cutover, keeping original source and backups for rollback. Update report with actual downtime/commits lost, version, size, replay range and evidence; do not claim targets achieved until measured.

## Live video
Show actual timer job timestamps and backup checksums, wrong committed price in disposable schema, binlog file/positions, exact independent restore checksum and expected prices, elapsed recovery timing. Existing P17 real evidence remains an alternative for the instructor's live drill next to the full-schema run.
