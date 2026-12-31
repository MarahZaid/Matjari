# Matjari shared deployment proposal · no application cutover

**Current checkpoint** · [Batch F passed on the isolated pair](evidence/batch-f-live.md). The dedicated Alaa → Hiba channel was last verified on 31 December 2026. The shared application and mixed server remain separate from the exercise.

Alaa confirmed one mixed MySQL instance with unfiltered binary logs and GTID OFF. **Do not attach Hiba to that instance, including with replica filters.** Read [Alaa's decision sheet](FOR_ALAA.md). The diagram is a proposal, not the present live topology.

```mermaid
flowchart LR
  M[Existing mixed writer] -->|Full T07 chain stays private| B[Owner-controlled recovery storage]
  M -->|Approved consistent Matjari-only logical export| D[New dedicated Matjari writer]
  A[Matjari API] -. approved single-writer cutover .-> D
  D -->|New backup and GTID history| T[New T07 chain]
  D -->|Only after authorization · TLS and GTID| H[Hiba read-only replica]
```

## Decision after the full load

**Recommended for approval:** move the authoritative Matjari workload to a dedicated MySQL 8.0.46 primary on Alaa's side and continuously replicate from there to Hiba. Use one coordinated cutover, no dual writes and no direct stream from the old server. The original mixed instance stays unchanged. No deployment commands in this document have run.

The confirmed post-load archive has been restored on the dedicated instance. Retain the pre-load and post-load material with Alaa. The older backup A/B labels below describe recovery generations. Use the C/D card for the current execution sequence.

## Minimum handoff

- **Team** approves the new authoritative writer, write freeze, measurement schedule and recovery owner. No direct mixed-source stream is approved in any case. Do not point any application at a copy while both can accept independent writes.
- **Shorouq** records final migrations, partitions, table engines, data and index sizes, peak change rate, tool version, each source UUID, timestamps, consistent snapshot boundary, DDL freeze, manifest digest, restore test and retained log range. Keep full recovery media with its owner.
- **Alaa** confirms the dedicated server identity, unique server IDs, scoped dataset, permitted users and schema objects, private endpoint and certificate chain. Confirm any views, definers, triggers, stored programs, jobs, foreign keys and embedded values have no unrelated dependencies or secrets. Quarantine unreviewed objects. Share only a sanitized manifest before transfer.

## Two distinct backup boundaries

1. **Existing server → dedicated writer.** Only an authorized, reviewed logical export of matjari_shared can be reused directly. A physical or mixed T07 backup stays with Alaa. If necessary the owner can restore privately and extract the approved schema from that restore. Do not transfer raw logs or system tables. For a logical export use a consistent InnoDB snapshot with no concurrent DDL, or a separately coordinated consistency method for other engines. Suppress importing original GTID history (mysqldump option `--set-gtid-purged=OFF`). [MySQL warns that a partial dump can carry server-wide GTIDs](https://dev.mysql.com/doc/refman/8.0/en/mysqldump.html). No blanket import of users, DEFINER clauses, replication commands or unrelated metadata. Review SQL before execution. A checksum alone does not certify scope.
2. For an actual migration, freeze Matjari writes, including workers, at the approved final snapshot boundary through validation and cutover, or arrange reviewed source-side delta capture. An earlier backup needs all subsequent approved changes reconciled. Capture source coordinates with the snapshot for T07 provenance. The administrator's observed position is neither the snapshot boundary nor the new server's position. Restore and validate in quarantine. Preserve the original complete T07 chain for pre-cutover recovery. Record the cutover timestamp and last old / first new write. Do not mix logs from different servers.
3. **Dedicated writer → Hiba.** Take a tested new consistent T07 baseline on the dedicated GTID-enabled writer and associate the snapshot with its own exact executed set and retained binlogs. Reuse that new backup for Hiba when its approved scope and recovery metadata match. Never assign current GTIDs to stale data. Check missing/purged intervals and errant GTIDs before starting any channel.
4. Use encrypted authenticated transfer, verify an independently received digest, preserve the original backup, and test the new T07 recovery chain before accepting live writes. A clone used solely for demonstrations must be described as a copy with its own writes.

## Local quarantine

**Prepared locally, 2026-12-28.** MySQL 8.0.46 validated the options with --validate-config in an isolated transient container. The new matjari-t08-hiba-data volume was empty at creation. Docker reported 987,435,392 KiB free on the volume filesystem (about 942 GiB virtual, subject to physical D: space). The new matjari-t08-hiba-replica-1 container is in Created state on matjari-t08-hiba-quarantine with 2 CPUs, 2.5 GiB RAM and no published ports. No startup, restore, network handoff or live connection has occurred. Do not rerun provisioning.

[Preparation script](../../../infrastructure/replication/prepare-hiba.sh) and [Compose](../../../infrastructure/replication/compose.hiba.yaml) use a pinned MySQL 8.0.46 image, independent project, empty named volume, internal-only network, no published ports or secrets, disabled restart and no entrypoint auto-initialization. The [configuration](../../../infrastructure/replication/hiba-replica.cnf.example) is for post-restore use. Its proposed ID 8202 must be unique. Do not start against raw empty storage. Bootstrap/import requires a distinct offline procedure with private credentials, correct ownership, log/GTID controls and no network. A physical restore needs independent UUID and channel review. Never mount lab, team or Muqeem directories.

The preparation script is for fresh installation only. No repeated provisioning or compose down. After approval, replace the quarantine network with a reviewed private route scoped to the dedicated source only. Verify outbound connectivity, TLS CA, DNS identity and source UUID from the actual runtime. Keep inbound TCP disabled. Keep super_read_only and skip-replica-start enabled. Start only an explicitly authorized channel, supply credentials securely and check both threads, UUID, errors, receipt/application lag and approved data at the same watermark. Verify after every restart. Keep all shared application traffic on the approved writer pending acceptance. If validation fails, isolate the replica and retain diagnostics. Live failover needs separate approval.

## Capacity

The reported 20 GiB is database storage, not a measured compressed transfer size. D: had 794 GiB free. Retain the existing provisional 300 GiB budget pending actual archive, staging, log generation, retention and restored sizes. Do not add virtual and physical capacity. A 20 GiB transfer at 25 Mbps effective throughput would take about 1.9 hours before restore and catch-up. Use actual compressed bytes × 8 / measured bits per second to schedule. Alaa needs independent space for the new writer, logs, dumps and recovery testing.

## Execution batches

### A · Preserve the benchmark and migrate the loaded database

1. Marah and Shorouq finish the paired Before/After runs on the same server, data, workload, concurrency, cache policy and client path. Record migration/index state, settings and timestamp. Keep dump, restore, replication and network transfer activity outside both runs. If measurements require a pristine copy earlier, agree on a separate baseline. Take backup A only when the intended final state is confirmed. Measure any replication overhead separately on the dedicated writer.
2. After authorization, quiesce Matjari traffic, scripts, jobs, direct writers, DDL and workers through cutover. Keep the old endpoint fenced. Verify all required tables are InnoDB, check long transactions and coordinate the brief server-wide read lock taken for source coordinates. If this lock cannot be allowed, reschedule. Keep unrelated applications and global read-only settings unchanged. If old scheduled events cannot be fenced safely, stop.
3. Shorouq runs A using the existing approved local backup identity on the old server. Preserve and verify the output. Review scope and objects on Alaa's side. Restore the approved Matjari data on the fresh isolated dedicated writer with GTID enabled, no live clients or event execution. Verify expected migrations, partitions, indexes, business totals and scoped samples. No old position or GTID history should be applied. Prepare and test the new backup and recovery chain.

### B · Create the new recovery baseline and seed the replica

Run B only on the verified new, Matjari-only writer after import and server-local account setup. Check GTID ON, consistency ON and a nonempty executed set. Preserve B and the new source's complete subsequent log chain with Alaa and Shorouq. Restore-test the baseline and point-in-time recovery in isolation. Preserve both generations of recovery material and record the handover timestamp. Review that B contains only approved objects. A schema dump does not back up system accounts, configuration or keys. Keep a separate private admin recovery procedure for those. With partial dumps MySQL includes server-wide GTIDs, so a dedicated server with reviewed scope is essential. Never restore B onto the old server or send mixed-source binlogs to Hiba.

### Exact backup commands for A and B

Bash on the relevant source host, MySQL 8.0.46 client. **Run one invocation per boundary in separate verified sessions.** Use the approved socket and a private login path holding only local connection credentials. Set BACKUP_DIR to protected storage with sufficient free space. Use an independent trusted UUID from the signed-off inventory for each source. Verify the source's identity before invoking. The function refuses a mode or identity mismatch. Do not use a password on the command line.

```bash
backup_matjari() (
  set -euo pipefail
  umask 077
  case "$1" in
    A) mode=OFF; id=1 ;;
    B) mode=ON; id=8201 ;;
    *) exit 2 ;;
  esac
  opts=(--no-defaults --login-path="${LOGIN_PATH:?}" --protocol=SOCKET --socket="${MYSQL_SOCKET:?}")
  actual=$(mysql "${opts[@]}" -NBe "SELECT CONCAT_WS('/',@@server_uuid,@@server_id,@@gtid_mode,@@enforce_gtid_consistency,@@log_bin)")
  [[ "$actual" == "${EXPECTED_UUID:?}/$id/$mode/$mode/1" ]] || { echo 'Source mismatch' >&2; exit 1; }
  if [[ "$1" == B ]]; then
    [[ $(mysql "${opts[@]}" -NBe "SELECT @@GLOBAL.gtid_executed <> '' AND NOT EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name NOT IN ('mysql','information_schema','performance_schema','sys','matjari_shared'))") == 1 ]]
  fi
  dest=$(mktemp -d "${BACKUP_DIR:?}/matjari-$1-XXXXXXXX")
  cd -- "$dest"
  f=matjari_shared.sql.gz
  mysqldump "${opts[@]}" --single-transaction --quick --no-tablespaces \
    --set-gtid-purged="$mode" --source-data=2 --routines --events \
    --triggers --databases matjari_shared | gzip -1 > "$f.partial"
  gzip -t "$f.partial"
  mv "$f.partial" "$f"
  sha256sum "$f" > "$f.sha256"
  sha256sum -c "$f.sha256"
  stat -c '%s bytes' "$f"
  pwd
)
```

- **Old mixed server only:** set the old socket, UUID, backup login and destination, then run `backup_matjari A`. This is the final post-load migration dump. Its commented coordinates belong only to the old T07 chain.
- **New dedicated writer only:** load its own socket, UUID, backup login and destination in a new session, define the same function and run `backup_matjari B`. This is the replica seed. If the agreed server ID changes, update the explicit ID guard first. The backup operator must be able to see all schemas for the scope check. Verify the commented source coordinates and exact GTID_PURGED metadata in B privately before use. Reject incomplete archives. Keep failed partial files quarantined.

Record timestamps, version, engine/DDL sign-off, UUID, exact snapshot coordinates from each dump, B's executed set, size, digest and subsequent log availability in the private manifest. Never use later live coordinates. See [mysqldump options and locking](https://dev.mysql.com/doc/refman/8.0/en/mysqldump.html) and [point-in-time recovery](https://dev.mysql.com/doc/refman/8.0/en/point-in-time-recovery-binlog.html).

### C · Synchronize, validate and route

1. Transfer only reviewed B through an approved encrypted channel. Verify the byte count and digest using the receipt check above. Restore to a new, isolated, correctly owned data directory with unique UUID, GTID ON, no prior GTIDs, events disabled and no network or application exposure. Use an authorized bootstrap session during restore. Honor B's GTID_PURGED and disabled session binlogging. Re-enable read_only and super_read_only before attaching. Require matching snapshot GTIDs, no errant history and no missing purged interval.
2. Only after approval, give the replica restricted egress to the verified dedicated endpoint. Use SOURCE_AUTO_POSITION=1, SOURCE_SSL=1, SOURCE_SSL_CA and SOURCE_SSL_VERIFY_SERVER_CERT=1, with a verified DNS name and a dedicated stream account. Supply credentials privately at channel start. Do not apply A's file position. Check actual session encryption, Source_UUID, both threads, error counters, retrieved/executed sets, lag and a scoped marker. See [MySQL encrypted replication](https://dev.mysql.com/doc/refman/8.0/en/replication-encrypted-connections.html).
3. With old writers still fenced, update the approved endpoint allowlist, app, monitoring, outbox, workers, backup job and scheduler to the new writer. Drain and replace old pools and check caches. Keep all reads and writes on the new primary initially. Re-enable only the designated jobs. Test authorized login, tenant denial, browse, stock, checkout and immediate order history. Verify the committed marker reaches Hiba and record actual lag. Never replay a checkout blindly. Optional replica reads require separate integration review. No live promotion.
4. Before the first new write, abort by isolating the candidate and returning to the unchanged old service. After a new commit, freeze writers and reconcile any delta before reverting. If the team agrees to shorter downtime, release the new writer once migration, B, recovery and application checks pass while Hiba restores in parallel. Retain all logs from B until Hiba has caught up. Do not enable replica traffic during that interval.
