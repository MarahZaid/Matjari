#!/usr/bin/env bash
# Review first. Run once as Alaa in Ubuntu WSL. No restore or service changes.
set +x
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
export LC_ALL=C
unset PYTHONPATH PYTHONHOME BASH_ENV
[[ $(id -un) == alaa && $HOME == /home/alaa ]] || { echo "Wrong WSL user" >&2; exit 1; }
[[ $# == 1 && $1 == --backup && $EUID != 0 ]] || {
  echo "Usage after approval: bash alaa-physical.sh --backup" >&2; exit 2;
}
mountpoint -q /mnt/d
[[ $(findmnt -no SOURCE -T /mnt/d) == [Dd]:* ]]
(( $(df -B1 --output=avail /mnt/d | tail -1) >= 52*1024**3 ))
(( $(df -B1 --output=avail /var/tmp | tail -1) >= 2*1024**3 ))
sudo -v
out=/mnt/d/T08-8201-10972-physical
mkdir -- "$out"  # refuse collisions, including previous partial attempts
cd "$out"
trap 'echo "Incomplete. Preserve files. Do not transfer without READY." >&2' ERR
# Only ciphertext leaves the privileged pipeline. Bound output to 32 GiB.
writer='
import os, shutil, sys, hashlib
src=sys.stdin.buffer
with open("SHA256SUMS.partial","x") as manifest:
    for i in range(64):
        buf=src.read(2**20)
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
    if src.read(1) or not manifest.tell(): sys.exit("Invalid archive size")
'
sudo -n /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C HOME=/root \
  /bin/bash -seu -o pipefail <<'ROOT' | python3 -I -c "$writer"
umask 077
exec 3>&1 1>&2
cd /var/tmp
work=$(mktemp -d /var/tmp/t08-pxb.XXXXXXXX)
cd "$work"
echo "Private tools and log: $work" >&2
export HOME="$work" TMPDIR="$work"
recipient='ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJeUeRLuVA4co33D4XTn1FfvAWEjIoCBDnvgaVzy0qGH'
# Noble AMD64 payloads pinned from Percona and Ubuntu metadata.
# No repository edits, package installation, maintainer scripts or service hooks.
python3 -I - <<'FETCH'
import hashlib, urllib.request
packages = [
    ('pxb', '722b5d048af47177e96021e3d60313a8240547f898a53f0e041f127fbb412bbe', 'https://repo.percona.com/pxb-80/apt/pool/main/p/percona-xtrabackup-80/percona-xtrabackup-80_8.0.35-36-1.noble_amd64.deb'),
    ('age', '22ed034e16d8a7662d94dbb8d9f644f01284c6d87bc6b619903e38ba91125337', 'https://archive.ubuntu.com/ubuntu/pool/universe/a/age/age_1.1.1-1ubuntu0.24.04.3_amd64.deb'),
    ('zstd', 'b4b2eb8543555897d07fa90c7804fc697d905d6535ffdedfb622266186ab9b84', 'https://archive.ubuntu.com/ubuntu/pool/main/libz/libzstd/zstd_1.5.5+dfsg2-2ubuntu0.1_amd64.deb'),
    ('libaio1t64', '433212b33e26d424605c01cec1de33b63f2cc12870987b4cb7b3625baba66a19', 'https://archive.ubuntu.com/ubuntu/pool/main/liba/libaio/libaio1t64_0.3.113-6build1.1_amd64.deb'),
    ('liblz4-1', '319331270d5cc52d5ebffe51c941d7b01b432bc402c2924b557209a64d4ecbad', 'https://archive.ubuntu.com/ubuntu/pool/main/l/lz4/liblz4-1_1.9.4-1build1.1_amd64.deb'),
    ('libzstd1', 'e1fde746dfc7e66f0606c2d4e2c55c8f1f430f37ac3a634680ba77e73c114bdb', 'https://archive.ubuntu.com/ubuntu/pool/main/libz/libzstd/libzstd1_1.5.5+dfsg2-2ubuntu0.1_amd64.deb'),
]
for name,expected,url in packages:
    digest=hashlib.sha256()
    with urllib.request.urlopen(url,timeout=90) as r, open(name+".deb","xb") as f:
        while chunk:=r.read(1024**2):
            if f.tell()+len(chunk)>64*1024**2: raise SystemExit("Oversize package")
            digest.update(chunk)
            f.write(chunk)
    if digest.hexdigest()!=expected: raise SystemExit("Digest mismatch: "+name)
    print(name,"verified")
FETCH
[[ $(dpkg-deb -f pxb.deb Version) == 8.0.35-36-1.noble ]]
for package in ./*.deb; do dpkg-deb -x "$package" "$work/native"; done
bin="$work/native/usr/bin"
export LD_LIBRARY_PATH="$work/native/usr/lib/x86_64-linux-gnu"
for t in xtrabackup xbstream zstd age; do
  [[ -x $bin/$t ]]
  deps=$(ldd "$bin/$t" 2>&1 || [[ $t == age ]])
  [[ $deps != *"not found"* ]] || { echo "$deps"; exit 1; }
done
version=$("$bin/xtrabackup" --no-defaults --version 2>&1)
echo "$version"
[[ $version == *'version 8.0.35-36 '* ]]
"$bin/xbstream" --help >/dev/null
"$bin/age" --version
printf 'T08 test' | "$bin/zstd" -q -1 -c | "$bin/age" -r "$recipient" >/dev/null
base=/var/lib/matjari-t08
sock=$base/run/server.sock
uuid=2dd61afe-0391-11f2-b226-00155d801291
guard() {
  [[ -S $sock && $(realpath -e "$base/data") == "$base/data" ]]
  local link
  link=$(find "$base/data" -type l -print -quit)
  [[ -z $link ]]
  [[ $(/usr/bin/mysql --no-defaults --protocol=SOCKET --socket="$sock" -uroot -BN \
    --skip-reconnect -e "SELECT @@server_id=8201 AND @@server_uuid='$uuid'
    AND CURRENT_USER()='root@localhost' AND @@gtid_mode='ON' AND @@log_bin AND @@read_only AND @@version LIKE '8.0.46%'
    AND @@datadir='$base/data/' AND @@socket='$sock' AND @@super_read_only
    AND @@global.gtid_executed='$uuid:1-10972' AND @@global.gtid_purged=''
    AND @@log_bin_basename='$base/bin/primary'
    AND (SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name
      NOT IN ('mysql','sys','information_schema','performance_schema','matjari_shared'))=0
    AND (SELECT COUNT(*) FROM mysql.user)=5
    AND (SELECT COUNT(*) FROM mysql.user WHERE account_locked='N' AND Host='localhost'
      AND ((User='root' AND plugin='auth_socket') OR
           (User='t08_stream' AND plugin='caching_sha2_password')))=2
    AND (SELECT COUNT(*) FROM mysql.user WHERE account_locked='N')=2
    AND NOT EXISTS(SELECT 1 FROM information_schema.innodb_datafiles
      WHERE PATH NOT REGEXP '^[.]/(matjari_shared/[^/]+[.]ibd|sys/sys_config[.]ibd|undo_00[12])$')
    AND (SELECT COUNT(*) FROM information_schema.tables
      WHERE table_schema='matjari_shared' AND engine='InnoDB')=24") == 1 ]]
}
guard
awk '/^MemAvailable:/ {ok=($2>=4194304)} END {exit !ok}' /proc/meminfo
echo "T08 sealed source verified. Starting encrypted stream."
mkdir stage
export GOMAXPROCS=2
# Default consistency locks and server compatibility checks remain enabled.
timeout -k 60s 2h ionice -c2 -n7 nice -n 12 "$bin/xtrabackup" --no-defaults \
  --backup --stream=xbstream --parallel=2 --target-dir="$work/stage" \
  --user=root --socket="$sock" --datadir="$base/data" --log-bin="$base/bin/primary" \
  --lock-ddl-timeout=30 --backup-lock-timeout=30 --ftwrl-wait-timeout=30 \
  </dev/null 2>"$work/backup.log" |
  nice -n 12 "$bin/zstd" -q -1 -T2 --check -c |
  nice -n 12 "$bin/age" -r "$recipient" >&3
grep -Fq 'completed OK!' "$work/backup.log"
guard
ROOT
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
