# T08 destination physical restore

**[Authoritative T08 final report](T08_FINAL_REPORT.md)** · [G2 recovery](G2_RECOVERY.md) · Historical procedure below. Do not use for a G2 restart.

Restored and validated offline on 2026-12-30. [Execution evidence](evidence/physical-restore.md) records the active candidate, checks and timings. Keep replication disabled. The procedure below is retained for reference. Do not rerun it over the existing volumes. Keep the checkpointed logical
volume, its container, cursor, encrypted seed, manifests and credentials intact.
Never attach any existing database volume to these jobs. Stop on any mismatch
and retain partial artifacts for review.

## Destination pins and checks

- Linux amd64 MySQL 8.0.46-1.el9, mysql UID and GID 999, plugin file verified
  at /usr/lib64/mysql/plugin/auth_socket.so in the matching existing container.
  Socket authentication passed on the disposable restore.
- Use `mysql@sha256:7dcddc01f13bab2f15cde676d44d01f61fc9f99fe7785e86196dfc07d358ae2b`.
- Percona registry tag 8.0.35-36 resolved to Linux amd64
  `percona/percona-xtrabackup@sha256:2632657137c57a0ed626f2c731880f57a0dec368bcaf369a75f7c5321ac4de04`.
  The pinned pull and disposable networkless version and xbstream checks passed
  without database mounts. Docker reported 932 GiB free. Use this same release
  for backup and prepare. Never override the server version check.
- Before receipt require the sealed source UUID, ID 8201, expected GTID below,
  8.0.46 architecture, page size, lower_case_table_names, plugins, paths and
  encryption/keyring inventory. Stop for external tablespaces, missing keys,
  incompatible settings, unexpected schemas or accounts. Require a full backup.
- Confirm D: free space covers ciphertext, compressed extraction, decompressed
  staging, a second full copy, logs and headroom. Docker disk observed at
  D:\DockerData\DockerDesktopWSL\disk\docker_data.vhdx. Verify actual free
  capacity inside Docker as well. Keep working files off C:.

## Pinned receipt and local workflow

Keep the original names in the private Windows folder `D:\T08\physical\incoming`.
Expect `SHA256SUMS` and `physical.age.000` through `physical.age.007`, directly
inside the folder. Seven full parts and a final part total over 3.5 and at
most 4 GiB. The independently supplied SHA-256 of the manifest is
`7ac0b0ea6eb00cccf03406b3ee001fea0d4fc26a31aee79244dafd3ee650402e`.

Only after all downloads have finished, run this from Ubuntu as Hiba.

```bash
bash ~/git/Matjari/infrastructure/replication/hiba-physical.sh receipt
```

The command authenticates the manifest, eight ordered parts and the entire
age stream, then checks Zstandard integrity without writing plaintext or
calling Docker. Keep files unchanged. On failure preserve the original
parts and fetch only the listed damaged or missing ones. A mismatched
manifest requires a new authenticated copy. Stop after receipt.

### Later, only with explicit restoration approval

Use the same script with one phase at a time. Never chain phases. Check
available host memory again before each phase. Large files remain on D:
through the incoming directory and Docker Desktop's D-backed data disk.
Only small progress markers are stored under ~/t08-private. No cleanup on
failure. Stop to inspect failed phases instead of rerunning over partial data.

| Argument | Gate before advancing |
|---|---|
| `--approved-extract` | Reverify the receipt, require fresh labelled volumes and authenticated stream into stage. Check printed metadata, binlog and exact GTID. Unsupported xbstream records, including sparse records, require review. |
| `--approved-prepare` | Require successful prepare, full-prepared metadata and the same GTID. |
| `--approved-copy` | Require empty data volume. Review copied paths and log indexes, quarantined identities and file ownership before boot. |
| `--approved-boot` | Confirm ID 8203 remains unused. Inspect only the new container and wait for socket readiness. |
| `--approved-validate` | Check identity, seal, accounts, channels, GTID differences, checkpoint, normalized DDL, 24 exact counts, 29 FK checks and five final2026 queries. Leave isolated. |

The source uses external Zstandard compression. No second decompression
pass or logical seed tooling applies. The validation queries use the
same loader and schema evidence as Batch B at Git revision ead0ccd37505.
The subtotal check now streams integer cents into a bounded in-memory aggregate to avoid exhausting the container temporary filesystem.

## Local rehearsal, 2026-12-30

The pinned images passed a networkless test on fresh disposable volumes.
A MySQL 8.0.46 instance with two synthetic InnoDB rows, root auth_socket,
GTIDs and super_read_only streamed through XtraBackup, Zstandard, age,
decryption, decompression and xbstream. The backup took an instance backup
lock and flushed binary logs. Prepare and copy-back completed successfully.
After starting with ID 8203 and a fresh UUID, root socket login succeeded.
Both rows and the complete synthetic source GTID interval 1–4 matched.
The test containers and volumes were removed. The Ubuntu native tool downloads
and the missing-part retry check passed separately. Alaa's host and live
transport were not exercised.

## After explicit approval

1. Reserve project matjari-t08-physical, container matjari-t08-hiba-physical-1,
   and fresh volumes matjari-t08-hiba-physical-stage and
   matjari-t08-hiba-physical-data. Abort on name collisions. Inspect mount
   identities and verify both volumes empty before writing. Use nocopy.
   Disable networking, port publication and automatic restart for every job.
2. Receive under D:\T08\physical\incoming with private access. Verify the
   independent manifest digest, archive size and hash, recipient, chunk count,
   order and age authentication using the receipt check above.
   Do not feed this to the logical seed importer. Reject unsafe archive paths
   and links. Extract the authenticated xbstream into /stage only using
   `xbstream -x -C /stage`. Check every pipeline exit status.
3. For native ZSTD use `xtrabackup --no-defaults --decompress --parallel=2 --target-dir=/stage`.
   For external compression decode before xbstream instead. Keep originals.
   Inspect backup-my.cnf, xtrabackup_checkpoints, xtrabackup_info and
   xtrabackup_binlog_info. Reject unexpected absolute paths or source secrets.
   Run `xtrabackup --no-defaults --prepare --use-memory=512M --target-dir=/stage`.
   Require clean completion, full-prepared status and matching snapshot GTIDs.
4. Mount the new empty destination at /var/lib/mysql only for copy-back.
   Run `xtrabackup --no-defaults --copy-back --target-dir=/stage --datadir=/var/lib/mysql`.
   Retain staging. Set only the new data tree to 999:999 after checking links.
   Before first boot quarantine any copied auto.cnf, mysqld-auto.cnf and source
   PEM files outside the candidate datadir on protected storage. Review log
   indexes, channels and paths. Never remove InnoDB redo, undo or system files.
5. Launch mysqld directly as mysql, bypassing image initialization, with
   --no-defaults first, --datadir=/var/lib/mysql, --server-id=8203 (verify
   uniqueness), --skip-networking, --mysqlx=OFF, --skip-replica-start,
   --event-scheduler=DISABLED, --persisted-globals-load=OFF, --local-infile=OFF,
   --secure-file-priv=NULL, --skip-ssl, --skip-auto-generate-certs,
   --plugin-load-add=auth_socket.so, --socket=/var/run/mysqld/hiba.sock,
   --pid-file=/var/run/mysqld/hiba.pid, --gtid-mode=ON,
   --enforce-gtid-consistency=ON, --log-bin=physical-bin,
   --relay-log=physical-relay, --binlog-format=ROW, --read-only=ON,
   --super-read-only=ON and matching source page size and case mode.
   Provide private writable tmpfs for /tmp and /var/run/mysqld, the latter
   owned by 999:0 with mode 0710 so the capability-restricted OS root client can reach it. Keep the socket private to this container. Use a read-only
   root filesystem, drop capabilities and apply the existing T08 resource limits.
   Validate options against the pinned image before the data-bearing start.

## Offline administration and acceptance

Only after verifying the candidate name, image, mounts and isolation, connect
as OS root inside that container. Keep mysqld running as mysql.

```bash
docker exec -it --user 0:0 -e MYSQL_HISTFILE=/dev/null matjari-t08-hiba-physical-1 \
  mysql --no-defaults --protocol=SOCKET --socket=/var/run/mysqld/hiba.sock -uroot
```

```sql
SELECT CURRENT_USER(), @@server_uuid, @@server_id, @@datadir, @@skip_networking,
       @@super_read_only, @@global.gtid_executed, @@global.gtid_purged;
SELECT PLUGIN_NAME,PLUGIN_STATUS FROM information_schema.plugins
 WHERE PLUGIN_NAME='auth_socket';
SELECT User,Host,plugin,account_locked FROM mysql.user;
SELECT CHANNEL_NAME FROM performance_schema.replication_connection_configuration;
SHOW REPLICA STATUS;
```

Require root@localhost, ACTIVE auth_socket, ID 8203 and a UUID distinct from
2dd61afe-0391-11f2-b226-00155d801291 and 2a538908-03bf-11f2-bf76-abd73584f53f.
On authentication failure stop and inspect plugin loading, socket permissions
and source account mapping. Never disable grant checks or initialize the data.

Compare GTIDs with backup metadata and the sealed set
`2dd61afe-0391-11f2-b226-00155d801291:1-10972`. A physical restore may lack
GTIDs held in source binlogs. Stop for reconciliation if sets differ. Never
reset GTIDs, replay the logical seed header or purge logs. For approved local
account changes disable session binlogging first, keep networking off, briefly
lift super_read_only only on this candidate, lock the copied t08_stream@localhost
and restore super_read_only immediately. Verify no extra GTIDs. Retain socket
root locally. Do not change source credentials or reuse source server keys.

Validate 24 application InnoDB tables, final2026 loader checkpoint, counts
against the accepted snapshot (74,308,796 total), application invariants and
absence of unexpected schemas, active accounts and channels. Keep offline.
Before any later network phase require independent server TLS material as
needed, the verified client identity and pinned source CA, source hostname
verification, GTID continuity and separate authorization. No cleanup or cutover.
