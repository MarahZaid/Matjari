#!/usr/bin/env bash
# Only after explicit seed transfer + D authorization. Never source a supplied manifest.
set -euo pipefail
source "$(dirname "$0")/hiba-c.sh"
set -E
trap 'echo "Batch D stopped at ${BASH_SOURCE[0]}:$LINENO (exit $?)" >&2' ERR
manifest=$private/seed.manifest
archive=$private/seed.sql.gz
envelope=/mnt/d/Downloads/t08-seed.tar
admin=$private/hiba-admin.cnf
socket=/var/run/mysqld/hiba.sock
args=(--protocol=SOCKET --socket="$socket" -uroot -BN --skip-reconnect --binary-mode --max-allowed-packet=128M)
offline=("${safe[@]}" "${tmp[@]}" --network none --memory 2560m --cpus 2
  --mount "type=volume,src=$volume,dst=/var/lib/mysql,volume-nocopy"
  --mount "type=bind,src=$PWD/hiba-replica.cnf.example,dst=/etc/hiba.cnf,readonly")

read_manifest() {
  [[ $1 =~ ^[0-9a-f]{64}$ && ! -L $manifest ]]
  echo "$1  $manifest" | sha256sum -c -
  [[ $(grep -c '^' "$manifest") == 6 ]]
  grep -Fxq "uuid=$source_uuid" "$manifest"
  grep -Eq '^file=primary\.[0-9]+$' "$manifest"
  grep -Eq '^position=[1-9][0-9]*$' "$manifest"
  seed_gtid=$(sed -n 's/^gtid=//p' "$manifest")
  bytes=$(sed -n 's/^bytes=//p' "$manifest")
  digest=$(sed -n 's/^sha256=//p' "$manifest")
  [[ $seed_gtid =~ ^${source_uuid}:1-[1-9][0-9]*$ && $bytes =~ ^[1-9][0-9]*$ && $digest =~ ^[a-f0-9]{64}$ ]]
}

sql() {
  docker exec -i "$node" mysql --defaults-file="$tls-admin.cnf" "${args[@]}"
}

ready() {
  for _ in {1..120}; do
    if docker exec "$node" mysqladmin --no-defaults --socket="$socket" -uroot ping >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  echo 'MySQL failed to become ready' >&2
  return 1
}

guard() {
  [[ $(sql <<<"SELECT @@server_id=8202 AND @@server_uuid NOT IN ('$source_uuid','3126e6b2-d46b-11f1-a74e-00155df7b1f1')
    AND @@version LIKE '8.0.46%' AND @@gtid_mode='ON' AND @@enforce_gtid_consistency='ON'
    AND @@skip_networking AND @@read_only AND @@super_read_only AND @@log_bin
    AND @@gtid_executed='$seed_gtid' AND @@gtid_purged='$seed_gtid'
    AND (SELECT COUNT(*) FROM performance_schema.replication_connection_configuration)=0") == 1 ]]
  sql <<<'SELECT @@server_uuid,@@server_id,@@gtid_executed,@@gtid_purged,@@super_read_only'
}

import_seed() {
  [[ ! -e $admin && ! -L $admin && ! -e $private/import.ok ]]
  [[ $(docker inspect -f '{{.State.Status}}' "$replica") == created ]]
  if [[ -f $private/receipt.sha256 ]]; then
    read -r package_hash bound_manifest < "$private/receipt.sha256"
    [[ $bound_manifest == "$1" && $package_hash =~ ^[a-f0-9]{64}$ ]]
    echo "$package_hash  $envelope" | sha256sum -c -
    input=(python3 seed-envelope.py stream "$envelope" "$package_hash")
  else
    python3 check-seed.py "$archive" "$digest" --bytes "$bytes"
    gzip -t "$archive"
    input=(cat "$archive")
  fi
  # D: hosts Docker Desktop storage on Hiba. Check virtual and physical space.
  free=$(powershell.exe -NoProfile -NonInteractive -Command '(Get-PSDrive D).Free' | tr -d '\r')
  [[ $free =~ ^[0-9]+$ && $free -ge 64424509440 ]]
  echo 'Checking empty volume and capacity before initialization'
  docker run --rm "${offline[@]}" --user root --cap-add FOWNER --cap-add CHOWN --cap-add DAC_OVERRIDE \
    --entrypoint sh "$image" -ec '
      cd /var/lib/mysql
      test -z "$(ls -A)"
      test "$(df -Pk . | tail -1 | tr -s " " | cut -d" " -f4)" -ge 62914560
      chmod 700 .
      chown mysql:mysql .'
  echo 'Initializing isolated replica volume'
  daemon=("${offline[@]}" --user mysql --entrypoint mysqld "$image" --defaults-file=/etc/hiba.cnf
    --super-read-only=OFF --read-only=OFF)
  docker run --rm "${offline[@]}" --user mysql --entrypoint mysqld "$image" --no-defaults \
    --datadir=/var/lib/mysql --skip-networking --mysqlx=OFF --skip-log-bin --secure-file-priv=NULL --initialize-insecure
  node=$(docker run -d --name "$project-import" "${daemon[@]}")
  trap 'docker stop -t -1 "$node" >/dev/null' EXIT
  ready
  secret=$(openssl rand -hex 24)
  printf '[client]\npassword=%s\n' "$secret" > "$admin"
  printf "SET SESSION sql_log_bin=0; ALTER USER 'root'@'localhost' IDENTIFIED BY '%s';\n" "$secret" |
    docker exec -i "$node" mysql --no-defaults "${args[@]}"
  unset secret
  put_secret "$node" "$tls-admin.cnf" < "$admin"
  [[ $(sql <<<"SELECT @@server_id=8202 AND @@skip_networking AND @@gtid_mode='ON'
    AND @@gtid_executed='' AND @@gtid_purged='' AND @@server_uuid <> '$source_uuid'
    AND (SELECT COUNT(*) FROM performance_schema.replication_connection_configuration)=0") == 1 ]]
  echo 'Streaming authorized encrypted seed into isolated MySQL'
  { printf 'SET SESSION sql_log_bin=0;\n'; "${input[@]}" | gzip -dc; } | sql
  echo 'Import stream complete. Sealing and validating.'
  sql <<<'SET GLOBAL super_read_only=ON'
  guard
  [[ $(sql <<<"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='matjari_shared'
    AND table_type='BASE TABLE' AND engine='InnoDB'") == 24 ]]
  [[ $(sql <<<"SELECT COUNT(*) FROM matjari_shared.db102_shared_seed_runs WHERE run_id='final2026'
    AND next_order=10000001 AND items_loaded=14001325 AND verified_through=10000000
    AND ABS(load_seconds-16320.082191228908)<0.001") == 1 ]]
  sql <<<'SELECT run_id,next_order,items_loaded,verified_through,load_seconds FROM matjari_shared.db102_shared_seed_runs'
  awk -F '\t' 'NF!=2 || $1!~/^[a-z_][a-z_0-9]*$/ || $2!~/^[0-9]+$/ {exit 1}
    {printf "SELECT \047%s\047,COUNT(*) FROM matjari_shared.%s;\n",$1,$1}
    END {if (NR!=24) exit 1}' expected-counts.tsv | sql | tee /dev/stderr | diff -u expected-counts.tsv -
  docker stop -t -1 "$node"
  trap - EXIT
  docker rm "$node" # Only this disposable, stopped importer. Retain the named volume.
  echo "$1" > "$private/import.ok"
  echo 'Offline import, GTIDs, loader and all 24 counts verified'
}

start_channel() {
  [[ $(cat "$private/import.ok") == "$1" && $(stat -c %a:%u "$admin") == "600:$UID" ]]
  [[ $(docker inspect -f '{{.State.Status}}' "$replica") == created ]]
  node=$(docker inspect -f '{{.Id}}' "$replica")
  docker start "$node"
  trap 'docker stop -t -1 "$node" >/dev/null' EXIT
  ready
  docker exec "$node" cat /etc/hiba.cnf | cmp - hiba-replica.cnf.example
  put_secret "$node" "$tls-admin.cnf" < "$admin"
  guard
  probe "$node"
  [[ $watermark == "$seed_gtid" ]]
  sql <<SQL
CHANGE REPLICATION SOURCE TO SOURCE_HOST='$dns',SOURCE_PORT=13381,
 SOURCE_USER='t08_stream',SOURCE_AUTO_POSITION=1,SOURCE_SSL=1,
 SOURCE_SSL_CA='$tls/ca.pem',SOURCE_SSL_CERT='$tls/client-cert.pem',
 SOURCE_SSL_KEY='$tls/client-key.pem',SOURCE_SSL_VERIFY_SERVER_CERT=1,
 SOURCE_TLS_VERSION='TLSv1.2,TLSv1.3',SOURCE_CONNECT_RETRY=10 FOR CHANNEL 't08';
SQL
  # Avoid credential exposure via client error output and process arguments.
  printf "START REPLICA USER='t08_stream' PASSWORD='%s' FOR CHANNEL 't08';\n" "$stream" | sql 2>/dev/null
  unset stream
  for _ in {1..60}; do
    status=$(docker exec "$node" mysql --defaults-file="$tls-admin.cnf" --socket="$socket" -uroot -E -e "SHOW REPLICA STATUS FOR CHANNEL 't08'")
    if awk -v uuid="$source_uuid" '
      {v[$1]=$2}
      END {exit !(v["Replica_IO_Running:"]=="Yes" && v["Replica_SQL_Running:"]=="Yes" &&
        v["Source_UUID:"]==uuid && v["Source_Server_Id:"]==8201 && v["Auto_Position:"]==1 &&
        v["Source_SSL_Allowed:"]=="Yes" && v["Source_SSL_Verify_Server_Cert:"]=="Yes" &&
        v["Last_IO_Errno:"]=="0" && v["Last_SQL_Errno:"]=="0" && v["Seconds_Behind_Source:"]=="0")}' <<< "$status"; then
      [[ $(sql <<<"SELECT WAIT_FOR_EXECUTED_GTID_SET('$watermark',120)") == 0 ]]
      [[ $(sql <<<"SELECT @@gtid_executed='$watermark' AND @@super_read_only AND @@read_only") == 1 ]]
      grep -E '^[ ]*(Source_(Host|Port|UUID|Server_Id|SSL_Allowed|SSL_Verify_Server_Cert)|Replica_(IO|SQL)_Running|Auto_Position|Last_(IO|SQL)_Errno|Seconds_Behind_Source|Executed_Gtid_Set):' <<< "$status"
      trap - EXIT
      return 0
    fi
    sleep 2
  done
  echo 'Channel verification failed. Replica stopped for review.' >&2
  return 1
}

if [[ $# == 2 && $1 == receipt ]]; then
  require_private
  [[ $2 =~ ^[a-f0-9]{64}$ && ! -e $private/receipt.sha256 ]]
  python3 seed-envelope.py check "$envelope" "$2"
  hash=$(sha256sum "$manifest" | cut -d' ' -f1)
  read_manifest "$hash"
  printf '%s %s\n' "$2" "$hash" > "$private/receipt.sha256"
  echo "Receipt verified. No import. GTID $seed_gtid, bytes $bytes, seed SHA-256 $digest"
  exit 0
fi
[[ $# == 2 && $1 =~ ^(import|start)$ ]] || { echo 'Usage: bash hiba-d.sh import|start MANIFEST_SHA256' >&2; exit 2; }
require_private
read_manifest "$2"
check_target
read -r ca relay_id < "$private/route"
check_tls "$ca"
[[ $(docker inspect -f '{{.Id}} {{.State.Running}}' "$relay") == "$relay_id true" ]]
[[ $(docker network inspect -f '{{range .Containers}}{{.Name}}{{end}}' "$network") == "$relay" ]]
if [[ $1 == import ]]; then import_seed "$2"; else start_channel "$2"; fi
