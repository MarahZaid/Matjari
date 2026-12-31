#!/usr/bin/env bash
# No default action. Receipt needs no Docker access. Later phases require approval.
set -euo pipefail
umask 077
export LC_ALL=C PATH="$HOME/t08-private/physical-tools:/usr/bin:/bin"
here=$(cd "$(dirname "$0")" && pwd)
source "$here/physical-options.bash"
incoming=/mnt/d/T08/physical/incoming
digest=7ac0b0ea6eb00cccf03406b3ee001fea0d4fc26a31aee79244dafd3ee650402e
key=$HOME/t08-private/physical-ed25519
gtid=2dd61afe-0391-11f2-b226-00155d801291:1-10972
state=$HOME/t08-private/physical-$digest
die(){ echo "$*" >&2; exit 1; }
receipt(){
  [[ $(realpath -e "$incoming") == "$incoming" && $(findmnt -no SOURCE -T "$incoming") == [Dd]:* ]] || die 'Wrong incoming location'
  cd "$incoming"
  [[ $(stat -c %a:%u "$key") == 600:$UID && ! -L $key ]] || die 'Check recipient key'
  bash "$here/hiba-physical-receipt.sh" "$digest" 8
}
[[ $# == 1 ]] || die 'Use receipt for verification only.'
case $1 in
  receipt) receipt; exit 0 ;;
  --approved-extract|--approved-prepare|--approved-copy|--approved-boot|--approved-validate) ;;
  *) die 'Unknown operation' ;;
esac
# Everything below is offline restoration, never part of receipt.
[[ -f /mnt/d/DockerData/DockerDesktopWSL/disk/docker_data.vhdx &&
   $(docker context show) == default && -z ${DOCKER_HOST:-} ]] || die 'Review local Docker disk/context'
[[ $(docker context inspect default -f '{{.Endpoints.docker.Host}}') == unix:///var/run/docker.sock ]]
(( $(df -B1 --output=avail /mnt/d | tail -1) > 80*1024**3 )) || die 'D: headroom low'
awk '/^MemAvailable:/{ok=$2>=3145728} END{exit !ok}' /proc/meminfo || die 'Low WSL memory'
win=$(/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -NonInteractive -Command '(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory' | tr -d '\r')
[[ $win =~ ^[0-9]+$ && $win -ge 2097152 ]] || die 'Low Windows memory'
docker image inspect "$mysql_image" "$pxb_image" >/dev/null
label=matjari.t08.physical
if [[ $1 == --approved-extract ]]; then
  receipt
  names=$(docker ps -a --format '{{.Names}}')
  volumes=$(docker volume ls -q)
  if grep -Fxq "$node" <<<"$names" || grep -Fxq -e "$data" -e "$stage" <<<"$volumes"; then die 'Name collision'; fi
  mkdir "$state"
  cat /proc/sys/kernel/random/uuid > "$state/id"
  for v in "$stage" "$data"; do
    docker volume create --driver local --label "$label=$(cat "$state/id")" "$v"
  done
fi
id=$(cat "$state/id")
[[ $id =~ ^[0-9a-f-]{36}$ ]]
for v in "$stage" "$data"; do
  docker volume inspect "$v" | python3 -I -c '
import json,sys
v,=json.load(sys.stdin)
if not (v["Driver"]=="local" and not v["Options"] and v["Labels"].get(sys.argv[1])==sys.argv[2]): sys.exit("Wrong volume")' "$label" "$id"
done
S="type=volume,src=$stage,dst=/stage,volume-nocopy"
D="type=volume,src=$data,dst=/var/lib/mysql,volume-nocopy"
helper(){
  docker run --rm -i "${isolated[@]}" --user 0 --label "$label=$id" --entrypoint /bin/bash "$@"
}
clean='check(){ local bad; bad=$(find "$1" -mindepth 1 \( ! -type d ! -type f -o -type f -links +1 \) -print -quit) || exit 1; test -z "$bad" || exit 1; }'
metadata='
cd /stage
test -s ibdata1 && test -s mysql.ibd && test -d matjari_shared || exit 1
test -s backup-my.cnf
test -s xtrabackup_info
test "$(awk -F " = " "/^backup_type = / {print \$2}" xtrabackup_checkpoints)" = "$1"
read -r log position set extra < xtrabackup_binlog_info
[[ $log =~ ^primary[.][0-9]{6}$ && $position =~ ^[0-9]+$ && $set == "$2" && -z $extra ]]
grep -Eq "^server_version = 8[.]0[.]46([^-0-9]|-|$)" xtrabackup_info
grep -Eq "^tool_version = 8[.]0[.]35-36" xtrabackup_info
grep -Eq "^incremental = N" xtrabackup_info
grep -Eq "^partial = N" xtrabackup_info
grep -Eq "^innodb_page_size[ =]+16384$" backup-my.cnf
if grep -Eiq "password|keyring_file|[=][[:space:]]*/" backup-my.cnf; then exit 1; fi
cat xtrabackup_checkpoints xtrabackup_binlog_info backup-my.cnf
'
case $1 in
 --approved-extract)
  helper --mount "$S" --mount "$D" "$pxb_image" -ec '
    for d in /stage /var/lib/mysql; do test -z "$(ls -A "$d")"; done
    test "$(df -Pk /stage | awk "END{print \$4}")" -gt 83886080' </dev/null
  cat physical.age.00{0..7} | age -d -i "$key" | zstd -dc |
    python3 -I "$here/physical-stream.py" |
    helper --mount "$S" "$pxb_image" -ec 'exec xbstream -x -C /stage'
  helper --mount "$S,readonly" "$pxb_image" -ec "$clean; check /stage; $metadata" _ full-backuped "$gtid" </dev/null
  touch "$state/extracted" ;;
 --approved-prepare)
  [[ -f $state/extracted && ! -e $state/preparing ]]
  touch "$state/preparing"
  helper --mount "$S" "$pxb_image" -ec '
    xtrabackup --no-defaults --prepare --use-memory=512M --target-dir=/stage' </dev/null
  helper --mount "$S,readonly" "$pxb_image" -ec "$clean; check /stage; $metadata" _ full-prepared "$gtid" </dev/null
  touch "$state/prepared" ;;
 --approved-copy)
  [[ -f $state/prepared && ! -e $state/copying ]]
  touch "$state/copying"
  helper --mount "$S,readonly" --mount "$D" "$pxb_image" -ec "$clean;"'
    check /stage
    test -z "$(ls -A /var/lib/mysql)"
    xtrabackup --no-defaults --copy-back --target-dir=/stage --datadir=/var/lib/mysql
    check /var/lib/mysql' </dev/null
  helper --cap-add CHOWN --mount "$S" --mount "$D" "$pxb_image" -ec '
    cd /var/lib/mysql
    mkdir -m700 /stage/quarantine
    for f in auto.cnf mysqld-auto.cnf *.pem; do
      if test -f "$f"; then mv "$f" /stage/quarantine/; fi
    done
    test -s ibdata1 && test -s mysql.ibd && test -d matjari_shared || exit 1
    for index in *.index; do
      if test -f "$index"; then
        grep -Evq "^([.]/)?primary[.][0-9]{6}$" "$index" && exit 1
      fi
    done
    ls -A
    chown -R 999:999 .' </dev/null
  touch "$state/copied" ;;
 --approved-boot)
  [[ -f $state/copied && ! -e $state/container ]]
  docker create "${server[@]}" --name "$node" --label "$label=$id" --mount "$D" \
    "$mysql_image" "${options[@]}" > "$state/container"
  python3 -I "$here/physical-validate.py" "$state" "$node" "$data" "$mysql_image" created
  docker start "$(cat "$state/container")" ;;
 --approved-validate)
  python3 -I "$here/physical-validate.py" "$state" "$node" "$data" "$mysql_image" running ;;
esac
