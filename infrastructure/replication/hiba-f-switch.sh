#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
source "$(dirname "$0")/hiba-c.sh"
source physical-options.bash
require_private
[[ -z ${DOCKER_HOST:-} && $(docker context show) == default && $(docker context inspect default -f '{{.Endpoints.docker.Host}}') == unix:///var/run/docker.sock ]]
state=$private/physical-7ac0b0ea6eb00cccf03406b3ee001fea0d4fc26a31aee79244dafd3ee650402e
dir=$private/batch-f
f=$prefix-f
id=$(cat "$state/id")
orig=$(cat "$state/container")
uuid=9446c4a2-0482-11f2-bda9-8c5d2bc14825
boundary=$source_uuid:1-11037
if [[ $1 == relay-g1 || $1 == return-g1 ]]; then boundary=$source_uuid:1-11040,$uuid:1; fi
[[ $(docker volume inspect -f '{{index .Labels "matjari.t08.physical"}}' "$data") == "$id" ]]
[[ $(docker inspect -f '{{.Id}}' "$node") == "$orig" && -p $private/physical-stream-once ]]
cid=$orig
sql(){ docker exec -i -u 0:0 "$cid" mysql --no-defaults --protocol=SOCKET --socket=/var/run/mysqld/hiba.sock -uroot --skip-reconnect -BNr; }
alone(){ local runs; runs=$(docker ps -q --no-trunc --filter "volume=$data"); [[ $runs == "$1" ]]; }
waitsql(){ for i in {1..90}; do
  if [[ $(sql <<<'SELECT 1' 2>/dev/null) == 1 ]]; then return; fi
  [[ $(docker inspect -f '{{.State.Running}}' "$cid") == true ]]
  sleep 2
done; return 1; }
stop(){
  alone "$cid"
  docker stop --timeout=-1 "$cid"
  [[ $(docker inspect -f '{{.State.Status}} {{.State.ExitCode}}' "$cid") == 'exited 0' ]]
  alone ''
}
base="@@server_id=8203 AND @@server_uuid='$uuid' AND @@read_only AND @@super_read_only AND @@skip_replica_start
 AND GTID_SUBSET(@@global.gtid_executed,'$boundary') AND GTID_SUBSET('$boundary',@@global.gtid_executed) AND @@log_bin AND @@gtid_mode='ON' AND @@event_scheduler='DISABLED'"
idle="NOT EXISTS(SELECT 1 FROM performance_schema.replication_connection_status WHERE service_state<>'OFF')
 AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_applier_status WHERE service_state<>'OFF')"
locked="EXISTS(SELECT 1 FROM mysql.user WHERE user='t08_stream' AND host='localhost' AND account_locked='Y')
 AND EXISTS(SELECT 1 FROM mysql.user WHERE user='t08_reverse' AND host='localhost' AND account_locked='N' AND ssl_type='SPECIFIED' AND x509_subject='/CN=t08-alaa-reverse' AND x509_issuer='/CN=t08-ca')"
proof(){
  [[ $(sql <<<"SELECT $base AND $idle AND $locked AND $1") == 1 ]]
  sql <<<"SELECT @@server_uuid,@@global.gtid_executed,@@read_only,@@super_read_only,@@skip_networking,@@have_ssl;
   SELECT channel_name,service_state FROM performance_schema.replication_connection_status;
   SELECT channel_name,service_state FROM performance_schema.replication_applier_status;
   SHOW GRANTS FOR 't08_reverse'@'localhost';"
}
case $1 in
stage)
  alone "$orig"
  [[ ! -e $dir/candidate && ! -e $dir/reverse-secret && $(stat -c %a:%u "$dir") == "700:$UID" ]]
  echo "a346a71b89f31da4308aa4796a2f4de364cb52dd45b9ea1f3f3dd6eaf18736bb  $dir/hiba-f.pem" | sha256sum -c -
  openssl verify -purpose sslserver -CAfile "$private/ca.pem" -verify_hostname desktop-feqilqq.tail6c7067.ts.net "$dir/hiba-f.pem"
  cmp <(openssl pkey -in "$dir/server-key.pem" -pubout) <(openssl x509 -in "$dir/hiba-f.pem" -pubkey -noout)
  opts=()
  for x in "${options[@]}"; do case $x in --skip-ssl|--skip-networking) continue;; esac; opts+=("$x"); done
  opts+=(--bind-address=127.0.0.1 --port=13383 --require-secure-transport=ON --ssl-ca="$tls/ca.pem" --ssl-key="$tls/server-key.pem" --ssl-cert="$tls/hiba-f.pem" --tls-version=TLSv1.2,TLSv1.3)
  docker create "${isolated[@]}" --user 999:999 --entrypoint sh --name "$f" --label "matjari.t08.physical=$id"     --tmpfs /var/run/mysqld:rw,noexec,nosuid,size=8m,mode=0710,uid=999,gid=0     --mount "type=volume,src=$data,dst=/var/lib/mysql,volume-nocopy" "$mysql_image" -ec     'for i in $(seq 1 180); do if test -f /var/run/mysqld/t08/ready; then exec mysqld "$@"; fi; sleep 1; done; exit 1' sh "${opts[@]}" > "$dir/candidate"
  cat "$dir/candidate"
  (set -C; openssl rand -hex 16 > "$dir/reverse-secret")
  ;;
retry|switch|relay-g1)
  if [[ $1 != relay-g1 ]]; then bash physical-channel.sh status-f; fi
  alone "$orig"
  if [[ $1 == relay-g1 ]]; then
    [[ $(docker inspect -f '{{.Id}} {{.State.Status}} {{.State.ExitCode}}' "$f") == "$(cat "$dir/candidate") exited 0" ]]
    proof '@@skip_networking'
  elif [[ $1 == retry ]]; then
    [[ $(docker inspect -f '{{.Id}} {{.State.Status}} {{.State.ExitCode}}' "$f") == "$(cat "$dir/candidate") exited 0" ]]
    [[ $(sql <<<"SELECT $base AND $locked AND @@skip_networking AND EXISTS(
        SELECT 1 FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='t08'
        AND SERVICE_STATE='ON' AND SOURCE_UUID='$source_uuid' AND LAST_ERROR_NUMBER=0)
        AND EXISTS(SELECT 1 FROM performance_schema.replication_applier_status WHERE CHANNEL_NAME='t08' AND SERVICE_STATE='ON')") == 1 ]]
    sql <<<"STOP REPLICA FOR CHANNEL 't08'"
  else
  [[ $(docker inspect -f '{{.Id}} {{.State.Status}}' "$f") == "$(cat "$dir/candidate") created" ]]
  secret=$(cat "$dir/reverse-secret")
  [[ $secret =~ ^[a-f0-9]{32}$ && $(sql <<<"SELECT $base AND @@skip_networking AND NOT EXISTS(SELECT 1 FROM mysql.user WHERE user='t08_reverse')
  AND EXISTS(SELECT 1 FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='t08' AND SERVICE_STATE='ON' AND SOURCE_UUID='$source_uuid' AND LAST_ERROR_NUMBER=0)
  AND EXISTS(SELECT 1 FROM performance_schema.replication_applier_status WHERE CHANNEL_NAME='t08' AND SERVICE_STATE='ON')") == 1 ]]
  sql <<<"STOP REPLICA FOR CHANNEL 't08'"
  [[ $(sql <<<"SELECT $base AND $idle AND @@skip_networking") == 1 ]]
  trap 'sql <<<"SET GLOBAL super_read_only=ON"' EXIT
  sql <<SQL
SET SESSION sql_log_bin=0;
SET GLOBAL super_read_only=OFF;
ALTER USER 't08_stream'@'localhost' ACCOUNT LOCK;
CREATE USER 't08_reverse'@'localhost' IDENTIFIED WITH caching_sha2_password BY '$secret' REQUIRE ISSUER '/CN=t08-ca' AND SUBJECT '/CN=t08-alaa-reverse';
GRANT REPLICATION SLAVE ON *.* TO 't08_reverse'@'localhost';
SET GLOBAL super_read_only=ON;
SQL
  unset secret
  trap - EXIT
  fi
  proof '@@skip_networking'
  stop
  cid=$(cat "$dir/candidate")
  docker start "$cid"
  alone "$cid"
  docker exec "$cid" mkdir -m700 "$tls"
  for file in ca.pem hiba-f.pem server-key.pem; do
    path=$dir/$file
    if [[ $file == ca.pem ]]; then path=$private/ca.pem; fi
    put_secret "$cid" "$tls/$file" < "$path"
    [[ $(docker exec "$cid" sha256sum "$tls/$file" | cut -d' ' -f1) == "$(sha256sum "$path"|cut -d' ' -f1)" ]]
  done
  docker exec "$cid" touch "$tls/ready"
  waitsql
  proof "@@require_secure_transport AND @@have_ssl='YES' AND @@port=13383 AND @@bind_address='127.0.0.1'"
  ;;
return|return-g1)
  [[ $2 == REVERSE-STOPPED ]]
  cid=$(cat "$dir/candidate")
  [[ $(docker inspect -f '{{.Id}}' "$f") == "$cid" ]]
  proof "@@require_secure_transport AND @@port=13383"
  stop
  cid=$orig
  docker start "$cid"
  waitsql
  proof '@@skip_networking'
  if [[ $1 == return-g1 ]]; then
    bash physical-channel.sh start-g1 </dev/null
  else
    bash physical-channel.sh start-f </dev/null
  fi
  ;;
*) exit 2;;
esac
