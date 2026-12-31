# Alaa · isolated T08 execution card

These batch names apply to this card only. Ignore the older backup A/B instructions for this run. Use an ordinary Bash shell on alaadere in Ubuntu-24.04, in the directory containing these scripts. Keep the terminal open. No reboot or WSL shutdown during the run. Use a private terminal without recording.

## Confirmed post-load snapshot · pre-merge

Alaa supplied these details and Shorouq confirmed them. The SQL archive stays on Alaa's machine. Restoration succeeded. See the [snapshot decision](../../docs/db102/t08/SNAPSHOT.md) and [C/D card](../../docs/db102/t08/BATCH_CD.md). The A/B instructions below are historical. Do not rerun them.

- Local file `/home/alaa/matjari-backups/matjari-post-load-pre-merge-20261228-195457.sql.gz`
- SHA-256 `cec5edf471079fc61f1fdf9d5cc872bd194e9a9daf38d0a8fe78dab7a5ee452d`
- Original UUID `3126e6b2-d46b-11f1-a74e-00155df7b1f1`
- Approximately 1.7 GiB compressed. Record the exact byte count printed by preflight for Batch B. This is a local measurement. The confirmed digest independently identifies the contents.
- Reported mysqldump options `--single-transaction --quick --no-tablespaces --set-gtid-purged=OFF --source-data=2 --routines --events --triggers --databases matjari_shared`

## Checkpoint 0 · before approval

```bash
python3 alaa-b.py check
tailscale.exe serve status
netsh.exe interface portproxy show all
df -h /var/lib
free -h
```

Require a successful Windows listener check and exclusive temporary loopback bind, no WSL listener on 13381, no proxy or Serve mapping on 13381, and the existing 3306 → 127.0.0.1:3306 mapping intact. The bind releases immediately. Repeat before C. Confirm the data directory will be on the Ubuntu C: VHD. Confirm 8201 is unique and 8202 reserved for Hiba.

Require at least 100 GiB free on **each** filesystem after staging, plus 8 GiB available WSL memory. This provisional budget assumes the reported 20 GiB loaded size, up to 30 GiB ROW logs, 15 GiB temporary growth and 35 GiB reserve. Check the owner's actual loaded size, write volume and other C: consumers first. Defer if they exceed this allowance. Virtual free space cannot compensate for physical shortage. This budget excludes future backups and ongoing retention.

## A · Alaa must explicitly approve setup

```bash
bash alaa-a.sh
systemctl show matjari-t08.service -p ActiveState -p MainPID -p MemoryMax -p CPUQuotaPerSecUSec
ss -Hltn 'sport = :13381'
```

Proceed only on script success, active service, no TCP listener and a new UUID distinct from the mixed UUID with only its own :1 bootstrap GTID. Record the UUID privately. The transient unit has no automatic restart. Its mysql-owned 0700 directories sit below a root-owned directory. Initialization has no password inside a private socket directory with TCP and X disabled. Bootstrap immediately switches root to OS root socket authentication and seals writes. If initialization or bootstrap fails, stop the unit below. Do not rerun A over any artifacts. A named AppArmor profile is added only on enabled systems using Ubuntu's installed template. Unexpected template, denial, or missing cgroup support requires local review. Never disable enforcement or edit the shared profile.

## B · separate approval for local use only

Confirm explicit project-owner permission for local restore of the identified snapshot and Alaa's separate approval for B. Confirmation of metadata alone grants no permission. Require a protected immutable local regular gzip mysqldump of matjari_shared with CREATE DATABASE and USE, GTID export OFF, and only commented source coordinates. Reject mixed, physical, pre-load or unreviewed inputs. The importer runs as database root. Require owner SQL review for client commands, global settings, GTID or binlog overrides, accounts, definers, jobs and unrelated references. A digest does not check SQL scope. No transfer is authorized here.

```bash
umask 077
python3 alaa-b.py restore
```

Enter the Batch A UUID, approval and preflight byte count when prompted. The script checks the pinned SHA-256 and repeats gzip integrity verification before import. Leave the monitor visible. It samples Windows and Linux free bytes about every five seconds during streaming and interrupts the client below 35 GiB on either side or on probe error. Sampling cannot guarantee a hard quota. Keep an independent terminal available. If growth accelerates, stop early.

The [completed reconciliation](../../docs/db102/t08/SNAPSHOT.md) supersedes the earlier acceptance checklist. All 24 exact counts match. The original generated-data checks cover order-level amounts. No original monetary sums by currency exist. Do not rerun validation or request an unmatched monetary scan. Batch D checks the loader row at the accepted GTID boundary.

## Abort on any failure

Press Ctrl+C once in the foreground importer. In the second WSL terminal confirm the unit command and stop only this instance. If the automatic guard trips, do this as well. Do not wait for validation.

```bash
systemctl show matjari-t08.service -p ExecStart -p MainPID
# Proceed only for /usr/sbin/mysqld --defaults-file=/etc/matjari-t08.cnf
sudo systemctl stop matjari-t08.service
sudo tail -n 40 /var/lib/matjari-t08/run/error.log
sudo journalctl -k --grep='apparmor="DENIED"' -n 10
```

Allow graceful shutdown and rollback. Never force-kill, delete files, purge logs, reset GTIDs or resume a partial import. Preserve partial storage for review. A failed import may have committed statements. Stopping will not reclaim VHD space.

## Hold for C

Leave the copy sealed. No cutover or replication. Reconcile later changes separately. Keep Hiba's existing quarantined replica untouched. Reserve alaa-dere.tail6c7067.ts.net TCP 13381 → Windows loopback 13381 → verified WSL loopback 13381 only after an effective tailnet restriction to Hiba's approved runtime, positive and negative access tests, verified DNS TLS and client certificates for forwarded identities. Preserve 3306. Require separate owner transfer consent, Alaa approval and a reviewed dedicated-source seed with matching GTIDs before any transfer. Never send mixed logs or use this old snapshot as a new-source GTID seed.
