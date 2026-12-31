#!/usr/bin/env bash
# Targeted recovery for the interrupted approved T08 run. No downloads.
set +x
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
export LC_ALL=C
unset PYTHONPATH PYTHONHOME BASH_ENV
[[ $(id -un) == alaa && $HOME == /home/alaa ]] || { echo "Wrong WSL user" >&2; exit 1; }
[[ $# == 1 && ( $1 == --inspect || $1 == --backup ) && $EUID != 0 ]] || {
  echo "Use --inspect (read only), or --backup only after approval." >&2; exit 2;
}
mode=$1
sudo -v
run_source() {
sudo -n /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C HOME=/root \
  /bin/bash -seuE -o pipefail -- "$mode" <<'ROOT'
umask 077
exec 3>&1 1>&2
mode=$1
phase=setup
fail() { echo "STOP ($phase): $*" >&2; exit 1; }
trap 'rc=$?; echo "STOP ($phase), line $LINENO, status $rc" >&2; exit "$rc"' ERR
tools=/var/tmp/t08-pxb.fbrxR8Tj
[[ $(realpath -e "$tools") == "$tools" && $(stat -c %u:%a "$tools") == 0:700 ]] ||
  fail "Expected original private root directory"
cd "$tools"
if [[ -e backup.log || -L backup.log ]]; then
  [[ -f backup.log && ! -L backup.log ]] || fail "Unexpected log type"
  tail -n 12 backup.log
  fail "Original backup log exists. Review before any retry."
fi
echo "Original backup.log absent."
[[ ! -e stage && ! -L stage ]] || fail "Original staging directory exists"
export HOME="$tools" TMPDIR="$tools"
recipient='ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJeUeRLuVA4co33D4XTn1FfvAWEjIoCBDnvgaVzy0qGH'
base=/var/lib/matjari-t08
sock=$base/run/server.sock
uuid=2dd61afe-0391-11f2-b226-00155d801291
guard() {
  phase="source guard"
  [[ -S $sock ]] || fail "Dedicated socket missing"
  [[ $(realpath -e "$base/data") == "$base/data" ]] || fail "Datadir path mismatch"
  # MySQL 8.0.46 reports its internal system file as bare ibdata1.
  [[ -f "$base/data/ibdata1" && $(realpath -e "$base/data/ibdata1") == "$base/data/ibdata1" ]] ||
    fail "System tablespace outside dedicated datadir or missing"
  local link failures
  link=$(find "$base/data" -type l -print -quit)
  [[ -z $link ]] || fail "Datadir contains a symbolic link"
  failures=$(/usr/bin/mysql --no-defaults --protocol=SOCKET --socket="$sock" -uroot -BNr \
    --skip-reconnect -e "SELECT CONCAT_WS(',', 'checked',
    IF((@@server_id=8201 AND @@server_uuid='$uuid'),NULL,'identity'),
    IF((CURRENT_USER()='root@localhost' AND @@gtid_mode='ON' AND @@log_bin AND @@read_only AND @@version LIKE '8.0.46%'),NULL,'login/version/read-only/GTID mode'),
    IF((@@datadir='$base/data/' AND @@socket='$sock' AND @@super_read_only),NULL,'datadir/socket/seal'),
    IF((@@global.gtid_executed='$uuid:1-10972' AND @@global.gtid_purged=''),NULL,'GTID boundary'),
    IF((@@log_bin_basename='$base/bin/primary'),NULL,'binlog path'),
    IF(((SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name
      NOT IN ('mysql','sys','information_schema','performance_schema','matjari_shared'))=0),NULL,'schema isolation'),
    IF(((SELECT COUNT(*) FROM mysql.user)=5),NULL,'account count'),
    IF(((SELECT COUNT(*) FROM mysql.user WHERE account_locked='N' AND Host='localhost'
      AND ((User='root' AND plugin='auth_socket') OR
           (User='t08_stream' AND plugin='caching_sha2_password')))=2),NULL,'account mapping'),
    IF(((SELECT COUNT(*) FROM mysql.user WHERE account_locked='N')=2),NULL,'unlocked accounts'),
    IF((COALESCE(@@innodb_data_home_dir,'')='' AND NOT EXISTS(
      SELECT 1 FROM information_schema.innodb_datafiles
      WHERE PATH IS NULL OR NOT (
        (SPACE=0 AND CAST(PATH AS BINARY) IN ('ibdata1','./ibdata1'))
        OR PATH REGEXP '^[.]/(matjari_shared/[^/]+[.]ibd|sys/sys_config[.]ibd|undo_00[12])$'))),NULL,'tablespace paths'),
    IF(((SELECT COUNT(*) FROM information_schema.tables
      WHERE table_schema='matjari_shared' AND engine='InnoDB')=24),NULL,'application tables'))") </dev/null
  [[ $failures == checked ]] || fail "Failed checks: ${failures#checked,}"
}
guard
phase="memory reserve"
awk '/^MemAvailable:/ {ok=($2>=4194304)} END {exit !ok}' /proc/meminfo ||
  fail "Less than 4 GiB available or unreadable memory counter"
phase="verified tool reuse"
tree=$(python3 -I - <<'TREE'
import hashlib, os, stat, sys
from pathlib import Path
root=Path('native')
h=hashlib.sha256()
for p in [root,*sorted(root.rglob('*'))]:
    st=p.lstat()
    if st.st_uid!=os.geteuid() or (not p.is_symlink() and st.st_mode & 0o022):
        sys.exit("Unsafe native tree")
    if p.is_symlink(): tag='L'+os.readlink(p)
    elif p.is_dir(): tag='D'
    elif p.is_file():
        with p.open('rb') as src:
            tag='F'+hashlib.file_digest(src,'sha256').hexdigest()
    else: raise SystemExit('Unexpected native entry')
    h.update((str(p)+'\0'+tag+'\0').encode())
print(h.hexdigest())
TREE
)
[[ $tree == 6f734fee46807c58d50ea0cd49f14d6945d7a3e8f40ab6b989a3f84222e14259 ]] ||
  fail "Extracted files differ from pinned packages"
bin="$tools/native/usr/bin"
export LD_LIBRARY_PATH="$tools/native/usr/lib/x86_64-linux-gnu"
phase="compression and recipient test"
printf 'T08 test' | "$bin/zstd" -q -1 -c | "$bin/age" -r "$recipient" >/dev/null
if [[ $mode == --inspect ]]; then
  echo "T08 guards passed now. Inspection only. No backup started."
  exit 0
fi
phase="backup"
work=$(mktemp -d /var/tmp/t08-retry.XXXXXXXX)
cd "$work"
export HOME="$work" TMPDIR="$work"
echo "Private retry log: $work/backup.log"
echo "T08 sealed source verified. Starting encrypted stream."
mkdir stage
export GOMAXPROCS=2
# Default consistency locks and server compatibility checks remain enabled.
if
timeout -k 60s 2h ionice -c2 -n7 nice -n 12 "$bin/xtrabackup" --no-defaults \
  --backup --stream=xbstream --parallel=2 --target-dir="$work/stage" \
  --user=root --socket="$sock" --datadir="$base/data" --log-bin="$base/bin/primary" \
  --lock-ddl-timeout=30 --backup-lock-timeout=30 --ftwrl-wait-timeout=30 \
  </dev/null 2>"$work/backup.log" |
  nice -n 12 "$bin/zstd" -q -1 -T2 --check -c |
  nice -n 12 "$bin/age" -r "$recipient" >&3
then status=("${PIPESTATUS[@]}")
else status=("${PIPESTATUS[@]}")
fi
[[ ${status[*]} == "0 0 0" ]] ||
  fail "xtrabackup=${status[0]} zstd=${status[1]} age=${status[2]}. See $work/backup.log"
grep -Fq 'completed OK!' "$work/backup.log" || fail "Missing XtraBackup success marker"
guard
ROOT
}
if [[ $mode == --inspect ]]; then
  run_source
  exit 0
fi
mountpoint -q /mnt/d
[[ $(findmnt -no SOURCE -T /mnt/d) == [Dd]:* ]]
(( $(df -B1 --output=avail /mnt/d | tail -1) >= 52*1024**3 ))
(( $(df -B1 --output=avail /var/tmp | tail -1) >= 2*1024**3 ))
out=$(mktemp -d /mnt/d/T08-8201-10972-retry.XXXXXXXX)
echo "New output: $out"
cd "$out"
trap 'echo "Incomplete. Preserve files. Do not transfer without READY." >&2' ERR
# Only ciphertext leaves the privileged pipeline. Bound output to 32 GiB.
writer='
import os, shutil, sys, hashlib
src=sys.stdin.buffer
first=src.read(2**20)
if not first: sys.exit(0)  # Parent checks producer status and manifest.
with open("SHA256SUMS.partial","x") as manifest:
    for i in range(64):
        buf=first if i==0 else src.read(2**20)
        if not buf: break
        if i==0 and not buf.startswith(b"age-encryption.org/v1\n"):
            sys.exit("Unexpected stream header")
        name="physical.age.%03d"%i
        digest=hashlib.sha256()
        with open(name,"xb") as f:
            for j in range(512):
                if j: buf=src.read(2**20)
                if not buf: break
                if j%16==0 and shutil.disk_usage(".").free < 20*2**30 + 16*2**20:
                    sys.exit("D: reserve reached")
                digest.update(buf)
                f.write(buf)
            f.flush()
            os.fsync(f.fileno())
        print(digest.hexdigest(),name,sep="  ",file=manifest,flush=True)
    if src.read(1): sys.exit("Encrypted stream exceeds 32 GiB")
'
run_source | python3 -I -c "$writer"
[[ -s SHA256SUMS.partial ]] || { echo "No ciphertext received. Stop." >&2; exit 1; }
sha256sum --check --strict SHA256SUMS.partial
mv -T SHA256SUMS.partial SHA256SUMS
sha256sum SHA256SUMS > READY.partial
mv -T READY.partial READY
echo "T08 SUCCESS: verified encrypted backup in $out"
cat READY
echo "Share physical.age.* and SHA256SUMS privately. Confirm the digest separately."

# Use the same private file exchange as the logical seed. Send individual
# parts without repacking. Retry only names flagged by the receiver.
# Do not share private logs, tool directories or any credentials.
