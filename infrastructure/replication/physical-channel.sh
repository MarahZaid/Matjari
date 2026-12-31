#!/usr/bin/env bash
# Only the T08 restored candidate. No import, source mutation, GTID change or application route.
set +x
set -euo pipefail
umask 077
source "$(dirname "$0")/hiba-c.sh"
source physical-options.bash
source g2.bash
# hiba-c helpers refer to the Batch C relay name. The physical route is separately pinned.
relay=matjari-t08-hiba-physical-relay
soc=alpine/socat@sha256:c20bdf9720e300a0bf4995b28f795e45ff76ad1ad154a659e8e5f4e8e91e9ef6
ip=100.86.41.43
state=$private/physical-7ac0b0ea6eb00cccf03406b3ee001fea0d4fc26a31aee79244dafd3ee650402e
uuid=9446c4a2-0482-11f2-bda9-8c5d2bc14825
boundary=$source_uuid:1-10972
post_cleanup=no
if [[ $# == 1 && ( $1 == check-g2 || $1 == status-g2 || $1 == start-g2 || $1 == boot-g2 ) ]]; then
  [[ $source_uuid == "$g2_alaa" && $uuid == "$g2_hiba" ]]
  boundary=$g2_set
  post_cleanup=yes
  set -- "${1%-g2}"
elif [[ $# == 1 && ( $1 == start-g1 || $1 == start-g0 ) ]]; then
  boundary=$source_uuid:1-11040
  if [[ $1 == start-g1 ]]; then boundary+=,$uuid:1; fi
  set -- start
elif [[ $# == 1 && ( $1 == check-f || $1 == start-f || $1 == status-f ) ]]; then
  boundary=$source_uuid:1-11037
  set -- "${1%-f}"
else
  [[ ${1:-} != check ]] || exit 1
fi
id=$(cat "$state/id")
label=matjari.t08.physical
cid=$(cat "$state/container")
socket=/var/run/mysqld/hiba.sock
die(){ echo "$*" >&2; exit 1; }
[[ $# == 1 && ( $1 == check || ( $1 == boot && $post_cleanup == yes ) || $1 == configure || $1 == start || $1 == status ) ]] || die 'For the final checkpoint use boot-g2, check-g2, status-g2 or start-g2'
require_private
[[ $cid =~ ^[0-9a-f]{64}$ && $id =~ ^[0-9a-f-]{36}$ ]]
[[ -z ${DOCKER_HOST:-} && $(docker context show) == default &&
   $(docker context inspect default -f '{{.Endpoints.docker.Host}}') == unix:///var/run/docker.sock ]]
check_tls 87493ce3c5fa474352f3d3c791224ae646c76e056a5a3c5090d573850d29fe16
[[ $(docker volume inspect -f '{{index .Labels "matjari.t08.physical"}}' "$data") == "$id" ]]
route(){
  docker inspect "$relay" | python3 -I -c '
import json,sys
d,=json.load(sys.stdin)
soc,ip,a,b,host=sys.argv[1:]
nets=d["NetworkSettings"]["Networks"]
if not (d["Config"]["Image"]==soc and d["State"]["Running"] and d["Path"]=="socat"
 and d["Args"]==["TCP4-LISTEN:13381,reuseaddr,fork","TCP4:"+ip+":13381,connect-timeout=10"]
 and not d["HostConfig"]["PortBindings"] and set(nets)=={a,b} and host in nets[a]["Aliases"]):
 sys.exit("Relay pin mismatch")' "$soc" "$ip" "$network" "$egress" "$dns"
  [[ $(docker network inspect -f '{{.Internal}} {{index .Labels "org.matjari.t08.role"}}' "$network") == 'true hiba' ]]
  local peers
  peers=$(docker network inspect -f '{{range .Containers}}{{println .Name}}{{end}}' "$network" | sed '/^$/d' |sort)
  [[ $peers == "$relay" || $peers == "$(printf '%s\n' "$node" "$relay" |sort)" ]]
}
inspect(){
  docker inspect "$node" | python3 -I -c '
import sys,json
d,=json.load(sys.stdin)
cid,image,vol,run,network=sys.argv[1:]
c,h=d["Config"],d["HostConfig"]
if not (d["Id"]==cid and d["State"]["Running"] and c["Image"]==image and c["User"]=="999:999"
 and c["Labels"]["matjari.t08.physical"]==run and d["Path"]=="mysqld"
 and h["ReadonlyRootfs"] and not h["PortBindings"] and not h["Privileged"]
 and h["RestartPolicy"]["Name"]=="no" and set(d["NetworkSettings"]["Networks"])=={network}
 and "/var/run/mysqld" in h["Tmpfs"] and "--skip-replica-start" in d["Args"]
 and [(m["Type"],m.get("Name"),m["Destination"]) for m in d["Mounts"] if m["Type"]!="tmpfs"]==[("volume",vol,"/var/lib/mysql")]):
 sys.exit("Candidate pin mismatch")' "$cid" "$mysql_image" "$data" "$id" "$1"
  [[ $(docker ps --no-trunc -q --filter "volume=$data") == "$cid" ]]
}
sql(){ docker exec -i -u 0:0 "$cid" mysql --no-defaults --protocol=SOCKET --socket="$socket" -uroot --skip-reconnect --binary-mode -BNr; }
seal(){
  if [[ $post_cleanup == yes ]]; then
    [[ $(sql <<<"SELECT $g2_seal AND @@log_replica_updates
      AND EXISTS(SELECT 1 FROM mysql.user WHERE user='t08_stream' AND host='localhost' AND account_locked='Y')
      AND EXISTS(SELECT 1 FROM mysql.user WHERE user='t08_reverse' AND host='localhost' AND ssl_type='SPECIFIED'
      AND x509_issuer='/CN=t08-ca' AND x509_subject='/CN=t08-alaa-reverse')
      AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_applier_status_by_worker WHERE LAST_ERROR_NUMBER<>0)") == 1 ]] || die 'G2 seal, account or worker mismatch'
  fi
  # No TCP or X Protocol listener. SPECIFIED demands a certificate which local socket logins cannot present.
  [[ $(sql <<<"SELECT @@server_uuid='$uuid' AND @@server_id=8203 AND @@version LIKE '8.0.46%'
    AND GTID_SUBSET(@@global.gtid_executed,'$boundary') AND GTID_SUBSET('$boundary',@@global.gtid_executed) AND @@read_only AND @@super_read_only AND @@skip_networking
    AND @@gtid_mode='ON' AND @@log_bin AND @@event_scheduler='DISABLED' AND @@skip_replica_start
    AND @@have_ssl='DISABLED' AND CURRENT_USER()='root@localhost'
    AND NOT EXISTS(SELECT 1 FROM information_schema.plugins WHERE plugin_name='mysqlx' AND plugin_status='ACTIVE')
    AND (SELECT COUNT(*) FROM mysql.user WHERE User='t08_stream')=1
    AND EXISTS(SELECT 1 FROM mysql.user WHERE User='t08_stream' AND Host='localhost' AND
      (account_locked='Y' OR (ssl_type='SPECIFIED' AND x509_issuer='/CN=t08-ca' AND x509_subject='/CN=t08-hiba')))") == 1 ]] || die 'Candidate seal mismatch'
  sql <<<'SELECT @@server_uuid,@@server_id,@@global.gtid_executed,@@read_only,@@super_read_only,@@skip_networking,@@have_ssl'
}
ready(){
  for i in {1..90}; do
    if [[ $(sql <<<'SELECT 1' 2>/dev/null) == 1 ]]; then return 0; fi
    [[ $(docker inspect -f '{{.State.Running}}' "$cid") == true ]] || return 1
    sleep 2
  done
  return 1
}
certs(){
  docker exec "$cid" mkdir -p -m700 "$tls"
  for f in ca.pem client-cert.pem client-key.pem; do
    if ! docker exec "$cid" test -f "$tls/$f"; then put_secret "$cid" "$tls/$f" < "$private/$f"; fi
    [[ $(docker exec "$cid" stat -c %a:%u "$tls/$f") == 600:999 ]]
    [[ $(docker exec "$cid" sha256sum "$tls/$f"|cut -d' ' -f1) == "$(sha256sum "$private/$f"|cut -d' ' -f1)" ]]
  done
}
channel(){
  [[ $(sql <<<"SELECT COUNT(*)=1 AND SUM(CHANNEL_NAME='t08' AND HOST='$dns' AND PORT=13381
    AND USER='t08_stream' AND AUTO_POSITION=1 AND SSL_ALLOWED='YES'
    AND SSL_VERIFY_SERVER_CERTIFICATE='YES' AND SSL_CA_FILE='$tls/ca.pem'
    AND SSL_CERTIFICATE='$tls/client-cert.pem' AND SSL_KEY='$tls/client-key.pem'
    AND TLS_VERSION='TLSv1.2,TLSv1.3')=1 FROM performance_schema.replication_connection_configuration") == 1 ]] || die 'Channel pin mismatch'
  sql <<<'SELECT CHANNEL_NAME,HOST,PORT,USER,AUTO_POSITION,SSL_ALLOWED,SSL_VERIFY_SERVER_CERTIFICATE,TLS_VERSION FROM performance_schema.replication_connection_configuration'
}
if [[ $1 == boot ]]; then
  # Reopen the original container only. Refuse any other consumer or peer.
  users=$(docker ps -q --filter "volume=$data")
  [[ -z $users && $(docker network inspect -f '{{.Internal}} {{index .Labels "org.matjari.t08.role"}}' "$network") == 'true hiba' ]]
  peers=$(docker network inspect -f '{{range .Containers}}{{println .Name}}{{end}}' "$network")
  if [[ -n $peers ]]; then [[ $peers == "$relay" ]]; route; fi
  docker inspect "$node" | python3 -I -c '
import json, sys
d, = json.load(sys.stdin)
cid, image, vol, run, network, *args = sys.argv[1:]
c,h=d["Config"],d["HostConfig"]
if not (d["Id"]==cid and d["State"]["Status"]=="exited" and c["Image"]==image
 and c["User"]=="999:999" and c["Labels"]["matjari.t08.physical"]==run
 and d["Path"]=="mysqld" and d["Args"]==args and not h["Privileged"] and h["ReadonlyRootfs"]
 and not h["PortBindings"] and h["RestartPolicy"]["Name"]=="no"
 and "/var/run/mysqld" in h["Tmpfs"] and set(d["NetworkSettings"]["Networks"])=={network}
 and [(m["Type"],m.get("Name"),m["Destination"]) for m in d["Mounts"] if m["Type"]!="tmpfs"]==[("volume",vol,"/var/lib/mysql")]):
 sys.exit("Stopped candidate mismatch")' "$cid" "$mysql_image" "$data" "$id" "$network" "${options[@]}"
  [[ -t 0 ]] || die 'Interactive boot approval required'
  read -rp 'After resource and ownership checks type BOOT-8203-G2: ' confirmation
  [[ $confirmation == BOOT-8203-G2 ]] || die 'Cancelled'
  users=$(docker ps -q --filter "volume=$data")
  [[ -z $users ]]
  docker start "$cid"
  ready
  set -- check
fi
if [[ $1 == check ]]; then
  # Recovery inspection before rebuilding the temporary forward relay.
  inspect "$network"
  seal
  channel
  if [[ $post_cleanup == yes ]]; then
    [[ $(sql <<<"SELECT COUNT(*)=1 FROM performance_schema.replication_connection_status
      WHERE CHANNEL_NAME='t08' AND SERVICE_STATE='OFF'
      AND EXISTS(SELECT 1 FROM performance_schema.replication_applier_status WHERE CHANNEL_NAME='t08' AND SERVICE_STATE='OFF')") == 1 ]] ||
      echo 'Channel is not fully stopped. Use status-g2 for inspection only.' >&2
  fi
  sql <<<'SELECT @@global.gtid_purged,@@log_replica_updates,@@sync_binlog,@@innodb_flush_log_at_trx_commit;
    SHOW BINARY LOGS; SHOW MASTER STATUS;
    SELECT CHANNEL_NAME,SERVICE_STATE,LAST_ERROR_NUMBER FROM performance_schema.replication_connection_status;
    SELECT CHANNEL_NAME,SERVICE_STATE FROM performance_schema.replication_applier_status;
    SELECT CHANNEL_NAME,WORKER_ID,LAST_ERROR_NUMBER FROM performance_schema.replication_applier_status_by_worker'
  exit 0
fi
route
date -u
if [[ $1 == configure ]]; then
  if [[ ! -f $state/offline-container ]]; then
    inspect none
    seal
    [[ $(sql <<<'SELECT COUNT(*) FROM performance_schema.replication_connection_configuration') == 0 ]]
    old=$node-offline
    names=$(docker ps -a --format '{{.Names}}')
    if grep -Fxq "$old" <<<"$names"; then die 'Reserved name occupied'; fi
    [[ ! -e $state/new-container ]]
    docker stop --timeout=-1 "$cid"
    [[ $(docker inspect -f '{{.State.Status}} {{.State.ExitCode}}' "$cid") == 'exited 0' ]]
    docker rename "$cid" "$old"
    cp -n "$state/container" "$state/offline-container"
    [[ -z $(docker ps -q --filter "volume=$data") ]]
    netserver=()
    for item in "${server[@]}"; do
      if [[ $item == none ]]; then item=$network; fi
      netserver+=("$item")
    done
    docker create "${netserver[@]}" --name "$node" --label "$label=$id" \
      --mount "type=volume,src=$data,dst=/var/lib/mysql,volume-nocopy" \
      "$mysql_image" "${options[@]}" > "$state/new-container"
    cid=$(cat "$state/new-container")
    [[ $cid =~ ^[0-9a-f]{64}$ ]]
    mv "$state/new-container" "$state/container"
    docker start "$cid"
    ready
  fi
  inspect "$network"
  seal
  route
  certs
  if [[ $(sql <<<'SELECT COUNT(*) FROM performance_schema.replication_connection_configuration') == 0 ]]; then
    sql <<SQL
CHANGE REPLICATION SOURCE TO SOURCE_HOST='$dns',SOURCE_PORT=13381,
 SOURCE_USER='t08_stream',SOURCE_AUTO_POSITION=1,SOURCE_SSL=1,
 SOURCE_SSL_CA='$tls/ca.pem',SOURCE_SSL_CERT='$tls/client-cert.pem',
 SOURCE_SSL_KEY='$tls/client-key.pem',SOURCE_SSL_VERIFY_SERVER_CERT=1,
 SOURCE_TLS_VERSION='TLSv1.2,TLSv1.3',SOURCE_CONNECT_RETRY=10 FOR CHANNEL 't08';
SQL
  fi
else
  inspect "$network"
  seal
fi
channel

status(){
  docker exec -u 0:0 "$cid" mysql --no-defaults --protocol=SOCKET --socket="$socket" -uroot -E \
    -e "SHOW REPLICA STATUS FOR CHANNEL 't08'" |
    awk '/^[[:space:]]*(Executed_Gtid_Set|Retrieved_Gtid_Set):/ {while (sub(/,$/,"")) {if ((getline more)<=0) exit 1; $0=$0 "," more}} {print}' |
    grep -E '^[ ]*(Source_(Host|Port|UUID|Server_Id|SSL_Allowed|SSL_Verify_Server_Cert|TLS_Version|Log_File)|Read_Source_Log_Pos|Exec_Source_Log_Pos|Relay_Source_Log_File|Replica_(IO|SQL)_Running|Auto_Position|Last_(IO|SQL)_Errno|Seconds_Behind_Source|Executed_Gtid_Set|Retrieved_Gtid_Set):'
}
if [[ $1 != start ]]; then
  status
  if [[ $post_cleanup == yes ]]; then
    sql <<<'SELECT CHANNEL_NAME,SERVICE_STATE,COUNT_RECEIVED_HEARTBEATS,LAST_HEARTBEAT_TIMESTAMP FROM performance_schema.replication_connection_status'
  fi
  exit 0
fi
[[ $(sql <<<"SELECT COUNT(*) FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='t08' AND SERVICE_STATE='OFF'") == 1 &&
   $(sql <<<"SELECT COUNT(*) FROM performance_schema.replication_applier_status WHERE CHANNEL_NAME='t08' AND SERVICE_STATE='OFF'") == 1 ]] || die 'Channel already active'
if [[ $post_cleanup == yes ]]; then
  [[ -t 0 ]] || die 'G2 start requires a private interactive terminal'
  /mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -NonInteractive -Command '
    $ErrorActionPreference="Stop"
    if (@(Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq 13383).Count) { exit 1 }'
  [[ $(docker inspect -f '{{.Id}} {{.State.Status}}' "$prefix-f") == "$(cat "$private/batch-f/candidate") exited" ]] || die 'Reverse owner not confirmed stopped'
  read -rp 'After source G2 and reverse OFF checks and TCP 13383 closure, type G2-FORWARD: ' confirmation
  [[ $confirmation == G2-FORWARD ]] || die 'Missing source coordination'
fi
certs
stream=''
if [[ -t 0 ]]; then
  read -rsp 'Enter the existing Batch C t08_stream password privately: ' stream
  echo
else
  pipe=$private/physical-stream-once
  [[ -p $pipe && ! -L $pipe && $(stat -c %a:%u "$pipe") == "600:$UID" ]] || die 'Waiting for private password handoff'
  stream=$(timeout 120 cat "$pipe")
fi
[[ $stream =~ ^[0-9a-f]{32}$ ]] || die 'Invalid credential format'
# Password goes through stdin into the client process, never docker argv or a persistent channel repository.
probe=$(printf '[client]\npassword=%s\n' "$stream" | docker exec -i "$cid" sh -ec '
  umask 077
  p=$(mktemp "$1/probe.XXXXXX")
  trap "rm -f -- \"$p\"" EXIT
  cat >"$p"
  mysql --defaults-file="$p" --protocol=TCP --connect-timeout=10 --skip-reconnect \
    --ssl-ca="$1/ca.pem" --ssl-cert="$1/client-cert.pem" --ssl-key="$1/client-key.pem" \
    --ssl-mode=VERIFY_IDENTITY -h "$2" -P 13381 -u t08_stream -BNr -e "$3"
' sh "$tls" "$dns" "SELECT @@server_uuid='$source_uuid' AND @@server_id=8201 AND @@gtid_mode='ON'
 AND @@enforce_gtid_consistency='ON' AND @@global.log_bin AND @@global.binlog_format='ROW'
 AND @@read_only AND @@super_read_only AND GTID_SUBSET(@@global.gtid_executed,'$boundary') AND GTID_SUBSET('$boundary',@@global.gtid_executed)
 AND GTID_SUBSET(@@global.gtid_purged,'$boundary') AND CURRENT_USER()='t08_stream@localhost';
 SELECT @@server_uuid,@@server_id,REPLACE(@@global.gtid_executed,CHAR(10),''),REPLACE(@@global.gtid_purged,CHAR(10),''),@@global.log_bin;
 SHOW SESSION STATUS LIKE 'Ssl_cipher'; SHOW GRANTS")
mapfile -t rows <<< "$probe"
[[ ${#rows[@]} == 4 && ${rows[0]} == 1 && ${rows[2]} == $'Ssl_cipher\t'?* &&
   ${rows[3]} == 'GRANT REPLICATION SLAVE ON *.* TO `t08_stream`@`localhost`' ]] || die 'Source identity, log coverage, sealed watermark, cipher or grant mismatch'
printf 'Authenticated source %s\n%s\n' "${rows[1]}" "${rows[2]}"
stop_failed(){
  unset stream
  sql <<<"STOP REPLICA FOR CHANNEL 't08';" || :
}
trap stop_failed EXIT
printf "START REPLICA USER='t08_stream' PASSWORD='%s' FOR CHANNEL 't08';\n" "$stream" | sql 2>/dev/null
unset stream
for i in {1..45}; do
  values=$(status)
  if awk -v uuid="$source_uuid" '
    {v[$1]=$2}
    END {exit !(v["Replica_IO_Running:"]=="Yes" && v["Replica_SQL_Running:"]=="Yes" &&
      v["Source_UUID:"]==uuid && v["Source_Server_Id:"]=="8201" && v["Auto_Position:"]=="1" &&
      v["Source_SSL_Allowed:"]=="Yes" && v["Source_SSL_Verify_Server_Cert:"]=="Yes" &&
      v["Last_IO_Errno:"]=="0" && v["Last_SQL_Errno:"]=="0" && v["Seconds_Behind_Source:"]=="0" &&
      v["Source_Log_File:"] ~ /^primary[.][0-9]+$/ && v["Read_Source_Log_Pos:"]+0>=4)}' <<< "$values"; then
    [[ $(sql <<<"SELECT WAIT_FOR_EXECUTED_GTID_SET('$boundary',10)") == 0 ]]
    seal
    [[ $(sql <<<"SELECT COUNT(*) FROM performance_schema.replication_applier_status_by_worker WHERE CHANNEL_NAME='t08' AND LAST_ERROR_NUMBER<>0") == 0 ]]
    if [[ $post_cleanup == yes ]]; then
      initial=$(sql <<<"SELECT COUNT_RECEIVED_HEARTBEATS FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='t08'")
      [[ $initial =~ ^[0-9]+$ ]]
      for tick in {1..65}; do
        if [[ $(sql <<<"SELECT COUNT_RECEIVED_HEARTBEATS>$initial AND SERVICE_STATE='ON' AND LAST_ERROR_NUMBER=0 FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='t08'") == 1 ]]; then break; fi
        sleep 1
      done
      [[ $(sql <<<"SELECT COUNT_RECEIVED_HEARTBEATS>$initial AND SERVICE_STATE='ON' AND LAST_ERROR_NUMBER=0
        AND EXISTS(SELECT 1 FROM performance_schema.replication_applier_status WHERE CHANNEL_NAME='t08' AND SERVICE_STATE='ON')
        FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='t08'") == 1 ]] || die 'Fresh forward heartbeat missing'
      seal
      values=$(status)
      grep -Eq 'Seconds_Behind_Source: 0$' <<< "$values" || die 'Lag after heartbeat'
      sql <<<'SELECT COUNT_RECEIVED_HEARTBEATS,LAST_HEARTBEAT_TIMESTAMP FROM performance_schema.replication_connection_status'
    fi
    printf '%s\n' "$values"
    date -u
    trap - EXIT
    exit 0
  fi
  if grep -Eq 'Last_(IO|SQL)_Errno: [1-9]' <<< "$values"; then break; fi
  sleep 2
done
printf '%s\n' "$values"
die 'Verification failed. Stopping only t08.'
