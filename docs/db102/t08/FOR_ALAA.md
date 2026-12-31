# Alaa · Matjari-only deployment decision

**[Authoritative T08 final report](T08_FINAL_REPORT.md)** · [G2 recovery](G2_RECOVERY.md) · Historical procedure below. Do not use for a G2 restart.

**Archived decision and pre-deployment instructions.** The dedicated pair completed Batch F. The mixed server and application remain unchanged.

**Do not grant Hiba a replication account on the mixed server.** This supersedes the earlier conditional GTID conversion and account instructions. The existing instance is outside the change scope. No changes to its GTIDs, binlog filters, grants, listener, forwarding, databases or retention.

## Administrator findings supplied by Alaa

MySQL 8.0.46, server ID 1, binary logging enabled, ROW, retention 2,592,000 seconds (30 days), GTID mode OFF and consistency OFF. No source include/exclude filters. SHOW REPLICA STATUS and SHOW REPLICAS returned no rows at inspection. Offline/unregistered consumers remain possible. MySQL binds to loopback and has TLS available. The supplied position is a status observation only. It is not a snapshot coordinate. The server hosts matjari_shared alongside unrelated databases. Avoid copying the full admin transcript into evidence.

MySQL [replica filtering](https://dev.mysql.com/doc/refman/8.0/en/replication-rules.html) controls execution after receipt. The receiver can write unrelated events into relay logs. Restricting the login host, using TLS, granting only REPLICATION SLAVE or filtering on Hiba cannot make this feed private. Source filtering would change the recovery history available for [T07 point-in-time recovery](https://dev.mysql.com/doc/refman/8.0/en/point-in-time-recovery-binlog.html). Keep raw binlogs, physical backups and mixed dumps inside Alaa's trust boundary. Never send any of them to Hiba.

## Approved-window tasks for Alaa

The team wants continuous replication of the actual loaded workload. Request approval for one dedicated writer on Alaa's side and a single-writer cutover. [Backup commands and sequencing](SHARED_DEPLOYMENT.md#execution-batches). If the writer cannot move, stop. A source-side capture service would require a separate design and authorization. Do not substitute a filtered channel on Hiba.

1. Allocate storage for the new instance, dumps and retained logs. Use a separate data directory, new UUID, socket, private port, service and credentials. Keep both instances distinct even if they share a host. Exclude unrelated users, databases, jobs and data. No shared datadir or copied system tables.
2. Identify the forwarding service, ACL and effective client host. Assign a distinct Tailscale endpoint for the new writer, allow only authorized peers and block public access. Preserve the old endpoint for existing T07 needs. Verify that forwarding passes MySQL TLS end to end. Shorouq has not configured custom TLS certificates. Provision or verify a trusted CA and certificate matching the new DNS name, protect the server key and distribute only the public CA. Configure ssl_ca, ssl_cert and ssl_key on the new instance. Require secure transport there once all authorized clients support it. Verify a nonempty session Ssl_cipher with hostname verification from each actual client runtime.
3. Use the new-source settings below from first startup. Prepare Matjari-only app, monitoring, backup and definer identities with reviewed privileges. Keep scheduled events disabled until the old jobs are fenced. Coordinate both backup points and sign off T07 recovery with Shorouq. An administrator with access to the old instance must approve the brief global read lock for backup A. Do not run it during performance measurements.
4. Before any application switch, verify the real API and worker configuration can use the new address, TLS identity and credentials. Confirm worker queues, scheduled jobs and writes cannot reach both sources. Do not relax the application's existing endpoint checks. Record the old and new identities privately. No live failover is authorized.

## Only on the new dedicated source after approval

Create the new server with the following startup settings in its own configuration. ID 8201 is proposed, pending uniqueness confirmation. No transition or reboot of the existing instance is needed. Reserve 8202 for Hiba. Size storage against measured write rates.

```ini
[mysqld]
server-id=8201
event-scheduler=OFF
log-bin=matjari-bin
binlog-format=ROW
binlog-row-image=FULL
gtid-mode=ON
enforce-gtid-consistency=ON
sync-binlog=1
innodb-flush-log-at-trx-commit=1
binlog-expire-logs-seconds=2592000
```

Verify the new source through a local administrator session. Stop if the UUID is the original one, the ID is 1, the server hosts unrelated data or the endpoint is unconfirmed. A different server ID alone is insufficient. Check TLS and the exact client origin from inside the eventual replica runtime.

```sql
SELECT VERSION(), @@server_uuid, @@server_id, @@log_bin, @@binlog_format,
       @@gtid_mode, @@enforce_gtid_consistency, @@have_ssl;
SHOW DATABASES;
SHOW MASTER STATUS;
```

On that dedicated instance only, replace VERIFIED_HOST with the exact confirmed host in every line. No wildcard hosts. Require a private ACL and verified server identity. If forwarding collapses peers to localhost, require exclusive access and a client certificate identity. Use an unrecorded private session. Check first that the account does not already exist.

```sql
CREATE USER 't08_stream'@'VERIFIED_HOST' IDENTIFIED BY RANDOM PASSWORD REQUIRE SSL;
GRANT REPLICATION SLAVE ON *.* TO 't08_stream'@'VERIFIED_HOST';
SHOW GRANTS FOR 't08_stream'@'VERIFIED_HOST';
```

Transfer the generated password once via an approved secret manager. Do not include it in shell arguments, Git, chat, logs or video. No application, administration, backup or monitoring grants. Supply the approved new source identity, port, CA and certificate DNS name separately. Confirm the new T07 recovery chain and snapshot with Shorouq before enabling traffic. See [MySQL replication account](https://dev.mysql.com/doc/refman/8.0/en/replication-howto-repuser.html).

## Abort and rollback

Before writer cutover, leave the application on its existing writer and quarantine the new service. If new writes have started, pause writers and reconcile all acknowledged changes before any return to the old endpoint. Never allow dual writers. For channel decommissioning, Hiba stops the new channel first. Confirm no active stream remains before locking only the newly created account on the new source. Drop only after final approval.

```sql
ALTER USER 't08_stream'@'VERIFIED_HOST' ACCOUNT LOCK;
-- Only after final decommission approval
DROP USER 't08_stream'@'VERIFIED_HOST';
```

Do not reset GTIDs, purge logs or remove backup material. Live failover remains separately gated.
