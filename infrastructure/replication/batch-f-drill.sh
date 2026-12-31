#!/usr/bin/env bash
# One approved planned exercise. No application connection. Never source this file.
set +x
trap 'echo "STOP: failed at line $LINENO" >&2' ERR
set -E
set -euo pipefail
umask 077
export LC_ALL=C
die(){ echo "$*" >&2; exit 1; }
[[ $# == 2 && $1 == --approved-drill && -t 0 ]] || die 'Requires approved drill and interactive terminal'
phase=$2
a=2dd61afe-0391-11f2-b226-00155d801291
h=9446c4a2-0482-11f2-bda9-8c5d2bc14825
before=$a:1-11037
g0=$a:1-11040
g1=$g0,$h:1
g2=$a:1-11042,$h:1
root=$HOME/t08-private
dir=$root/batch-f
[[ $(stat -c %u:%a "$dir") == "$UID:700" && ! -L $dir ]]
base=/var/lib/matjari-t08
sock=$base/run/server.sock
unit=matjari-t08.service
cfg=/etc/matjari-t08.cnf
peer=desktop-feqilqq.tail6c7067.ts.net
tls=$base/tls
case $phase in
  marker|fence|recover|reverse|cleanup|recover-g0|alaa-status)
    [[ $HOME == /home/alaa && $(id -un) == alaa ]]
    sudo -v
    db=(sudo -n /usr/bin/env -i HOME=/nonexistent /usr/bin/mysql --no-defaults --protocol=SOCKET --socket="$sock" -uroot --skip-reconnect --local-infile=0)
    who="@@server_id=8201 AND @@server_uuid='$a' AND @@datadir='$base/data/' AND @@socket='$sock' AND @@port=13381 AND @@bind_address='127.0.0.1' AND @@require_secure_transport AND @@log_bin_basename='$base/bin/primary'"
    ;;
  ready|promote|relay|failback|final|hiba-status)
    [[ $HOME == /home/hiba && -z ${DOCKER_HOST:-} && $(docker context show) == default ]]
    cd "$(dirname "$0")"
    source physical-options.bash
    state=$root/physical-7ac0b0ea6eb00cccf03406b3ee001fea0d4fc26a31aee79244dafd3ee650402e
    cid=$(cat "$state/container")
    if [[ $phase == failback ]]; then cid=$(cat "$dir/candidate"); node=$prefix-f; fi
    [[ $(docker inspect -f '{{.Id}} {{.Config.Image}} {{.State.Running}}' "$node") == "$cid $mysql_image true" ]]
    [[ $(docker ps --no-trunc -q --filter "volume=$data") == "$cid" ]]
    db=(docker exec -i -u 0:0 "$cid" mysql --no-defaults --protocol=SOCKET --socket=/var/run/mysqld/hiba.sock -uroot --skip-reconnect)
    who="@@server_id=8203 AND @@server_uuid='$h' AND @@datadir='/var/lib/mysql/' AND @@log_replica_updates"
    if [[ $phase != failback ]]; then who+=" AND @@skip_networking"; fi
    ;;
  *) die 'Unknown phase';;
esac
sql(){ "${db[@]}" -BNr -e "$1" </dev/null; }
must(){ [[ $(sql "SELECT ($1)") == 1 ]] || die "Guard failed: $2"; }
identity="$who AND CURRENT_USER()='root@localhost' AND @@version LIKE '8.0.46%' AND @@log_bin AND @@gtid_mode='ON' AND @@enforce_gtid_consistency='ON' AND @@binlog_format='ROW' AND @@skip_replica_start AND @@sync_binlog=1 AND @@innodb_flush_log_at_trx_commit=1 AND @@event_scheduler='DISABLED'"
seal="$identity AND @@read_only AND @@super_read_only"
idle="NOT EXISTS(SELECT 1 FROM performance_schema.replication_connection_status WHERE SERVICE_STATE<>'OFF') AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_applier_status WHERE SERVICE_STATE<>'OFF')"
exact(){
  must "$seal AND GTID_SUBSET('$1',@@global.gtid_executed) AND GTID_SUBSET(@@global.gtid_executed,'$1')" 'identity, protections or GTID'
  date -u
  sql "SELECT @@server_uuid,@@read_only,@@super_read_only,GTID_SUBTRACT('$1',@@global.gtid_executed) AS missing,GTID_SUBTRACT(@@global.gtid_executed,'$1') AS extra,@@global.gtid_executed; SHOW MASTER STATUS"
}
quiet(){ must "$idle AND NOT EXISTS(SELECT 1 FROM information_schema.innodb_trx) AND NOT EXISTS(SELECT 1 FROM information_schema.processlist WHERE ID<>CONNECTION_ID() AND USER='root')" 'other admin, transaction or active replication'; }
confirm(){ local reply; read -rp "Enter $1 after operator confirmation: " reply; [[ $reply == "$1" ]] || die 'Stopped at handoff'; }
store(){ (set -C; printf '%s\n' "$2" > "$dir/$1"); }
loadrun(){
  run=$(cat "$dir/drill-id")
  [[ $run =~ ^[0-9a-f]{32}$ ]]
  schema=t08_f_$run
  tab=$schema.proof
}
absent(){ must "NOT EXISTS(SELECT 1 FROM information_schema.schemata WHERE schema_name='$schema')" 'test schema exists'; }
row(){
  must "(SELECT COUNT(*) FROM $tab)=$1 AND EXISTS(SELECT 1 FROM $tab WHERE id=1 AND origin=8201 AND token='$run')" 'Alaa marker'
  sql "SELECT id,origin,token FROM $tab ORDER BY id"
  if [[ $1 == 2 ]]; then
    must "EXISTS(SELECT 1 FROM $tab WHERE id=2 AND origin=8203 AND token='$token')" 'Hiba marker'
  fi
}
reseal(){ sql 'SET GLOBAL super_read_only=ON' || echo 'URGENT: manually seal the dedicated instance' >&2; }
write(){
  quiet
  must "$seal AND @@session.sql_log_bin=1" 'write eligibility'
  trap reseal EXIT
  trap 'exit 1' INT TERM HUP
  sql "SET GLOBAL super_read_only=OFF; $1 SET GLOBAL super_read_only=ON;"
  must "$seal" 'reseal'
  trap - EXIT INT TERM HUP
}
channel(){
  local ch=$1 source=$2 sid=$3 goal=$4 status
  must "WAIT_FOR_EXECUTED_GTID_SET('$goal',60)=0" 'GTID drain'
  for i in {1..45}; do
    status=$("${db[@]}" -BrE -e "SHOW REPLICA STATUS FOR CHANNEL '$ch'" </dev/null | grep -E '^[ ]*(Source_(UUID|Server_Id|SSL_Allowed|SSL_Verify_Server_Cert)|Replica_(IO|SQL)_Running|Auto_Position|Last_(IO|SQL)_Errno|Seconds_Behind_Source):')
    if awk -v uuid="$source" -v sid="$sid" '{v[$1]=$2} END {exit !(v["Source_UUID:"]==uuid && v["Source_Server_Id:"]==sid && v["Replica_IO_Running:"]=="Yes" && v["Replica_SQL_Running:"]=="Yes" && v["Auto_Position:"]=="1" && v["Source_SSL_Allowed:"]=="Yes" && v["Source_SSL_Verify_Server_Cert:"]=="Yes" && v["Last_IO_Errno:"]=="0" && v["Last_SQL_Errno:"]=="0" && v["Seconds_Behind_Source:"]=="0")}' <<<"$status"; then
      echo "$status"
      must "(SELECT COUNT(*) FROM performance_schema.replication_connection_configuration)=1 AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_applier_status_by_worker WHERE LAST_ERROR_NUMBER<>0)" 'channels or workers'
      sql "SELECT CHANNEL_NAME,COUNT_RECEIVED_HEARTBEATS,LAST_HEARTBEAT_TIMESTAMP FROM performance_schema.replication_connection_status"
      exact "$goal"
      return
    fi
    sleep 1
  done
  echo "$status"; die 'Failed to verify channel'
}
launch_options(){
  props=(-p User=mysql -p Group=mysql -p UMask=0077 -p CPUQuota=150% -p MemoryHigh=4G -p MemoryMax=5G
    -p MemorySwapMax=0 -p Nice=10 -p IOWeight=25 -p Restart=no -p TimeoutStopSec=infinity
    -p 'InaccessiblePaths=-/var/lib/mysql -/run/mysqld -/var/log/mysql')
  if [[ -e /sys/module/apparmor/parameters/enabled ]] && [[ $(sudo -n cat /sys/module/apparmor/parameters/enabled) == Y ]]; then
    sudo -n test -f /etc/apparmor.d/matjari-t08
    props+=(-p AppArmorProfile=matjari-t08)
  fi
  daemon=(/usr/sbin/mysqld --defaults-file="$cfg" --skip-networking=OFF --require-secure-transport=ON
    --read-only=ON --super-read-only=ON --ssl-ca="$tls/ca.pem" --ssl-cert="$tls/server-cert.pem"
    --ssl-key="$tls/server-key.pem" --tls-version=TLSv1.2,TLSv1.3)
}
unitpin(){
  [[ $(systemctl show "$unit" -p Restart --value) == no && $(systemctl show "$unit" -p Transient --value) == yes ]]
  [[ $(systemctl show "$unit" -p ExecStart --value) == *"argv[]=${daemon[*]} ;"* ]]
  sudo -n grep -Eq "^server-uuid[[:space:]]*=[[:space:]]*$a$" "$base/data/auto.cnf"
}
stopped(){
  local info ports
  info=$(systemctl show "$unit" -p LoadState -p ActiveState -p MainPID 2>&1 || true)
  echo "$info"
  grep -qx 'ActiveState=inactive' <<<"$info"
  grep -qx 'LoadState=not-found' <<<"$info"
  sudo -n test ! -S "$sock"
  sudo -n test ! -e "$base/run/server.pid"
  ports=$(ss -Hltn 'sport = :13381')
  [[ -z $ports ]]
  sudo -n grep -Eq "^server-uuid[[:space:]]*=[[:space:]]*$a$" "$base/data/auto.cnf"
}
pinreverse(){
  must "$idle AND (SELECT COUNT(*) FROM performance_schema.replication_connection_configuration)=1 AND EXISTS(
    SELECT 1 FROM performance_schema.replication_connection_configuration WHERE CHANNEL_NAME='t08_reverse'
    AND HOST='$peer' AND PORT=13383 AND USER='t08_reverse' AND AUTO_POSITION=1 AND SSL_ALLOWED='YES'
    AND SSL_VERIFY_SERVER_CERTIFICATE='YES' AND SSL_CA_FILE='$tls/ca.pem' AND SSL_CERTIFICATE='$tls/f-client.pem'
    AND SSL_KEY='$tls/f-client-key.pem' AND TLS_VERSION='TLSv1.2,TLSv1.3')" 'reverse channel'
  for x in ca.pem f-client.pem f-client-key.pem; do sudo -n test -s "$tls/$x"; done
}
mono(){ python3 -I -c 'import time; print(time.monotonic_ns())'; }
clockstop(){ local end; end=$(mono); echo "$1 ms: $(((end-start)/1000000))"; date -u; }
stopreverse(){
  sql "STOP REPLICA FOR CHANNEL 't08_reverse'" || return 1
  must "$seal AND $idle" 'reverse stop'
  sql 'SELECT CHANNEL_NAME,SERVICE_STATE FROM performance_schema.replication_connection_status; SELECT CHANNEL_NAME,SERVICE_STATE FROM performance_schema.replication_applier_status'
}
if [[ $phase == promote && ! -e $dir/drill-id ]]; then
  read -rp 'G0 RUN from Alaa: ' run
  [[ $run =~ ^[0-9a-f]{32}$ ]]
  store drill-id "$run"
fi
if [[ $phase != marker && $phase != ready && $phase != *-status ]]; then loadrun; fi
case $phase in
ready)
  [[ ! -e $dir/drill-id && -p $root/physical-stream-once ]]
  bash physical-channel.sh status-f
  channel t08 "$a" 8201 "$before"
  [[ $(docker inspect -f '{{.Id}} {{.State.Status}}' "$prefix-f") == "$(cat "$dir/candidate") exited" ]]
  openssl verify -CAfile "$root/ca.pem" -purpose sslserver -verify_hostname "$peer" "$dir/hiba-f.pem"
  sql 'SHOW BINARY LOGS; SELECT @@global.gtid_purged'
  ;;
marker)
  exact "$before"; launch_options; unitpin; pinreverse
  must "GTID_SUBSET(@@global.gtid_purged,'$a:1-10972')" 'retention'
  sql 'SHOW BINARY LOGS' | awk '$1=="primary.000012" && $2>=197 {ok=1} END{exit !ok}'
  sudo -n openssl verify -purpose sslclient -CAfile "$tls/ca.pem" "$tls/f-client.pem"
  sudo -n openssl verify -purpose sslserver -verify_hostname alaa-dere.tail6c7067.ts.net -CAfile "$tls/ca.pem" "$tls/server-cert.pem"
  sudo -n systemd-run "${props[@]}" --wait --collect "${daemon[@]}" --validate-config
  confirm HIBA-READY
  sudo -v
  store drill-id "$(openssl rand -hex 16)"
  loadrun; absent; exact "$before"
  write "CREATE DATABASE $schema; CREATE TABLE $tab (id TINYINT PRIMARY KEY,origin INT NOT NULL,token CHAR(32) NOT NULL) ENGINE=InnoDB; INSERT INTO $tab VALUES(1,8201,'$run');"
  exact "$g0"; row 1
  echo "G0 RUN $run"
  ;;
fence)
  launch_options; unitpin; exact "$g0"; quiet; row 1
  echo "Waiting for timed GO from Hiba for $run"
  read -rp 'Paste timed GO receipt: ' receipt
  [[ $receipt == "GO-$run" ]] || die 'Missing GO receipt'
  sudo -v
  unitpin; exact "$g0"; quiet
  pid=$(systemctl show "$unit" -p MainPID --value)
  [[ $pid =~ ^[1-9][0-9]*$ ]]
  sudo -n systemctl stop "$unit"
  sudo -n test ! -d "/proc/$pid"
  echo "Dedicated PID $pid gone"
  stopped
  store fenced "$run"
  date -u; echo "Dedicated socket, pidfile and 13381 listener absent"; echo "FENCED-$run"
  ;;
promote)
  channel t08 "$a" 8201 "$g0"; row 1
  [[ ! -e $dir/drill-token ]]
  [[ -p $root/physical-stream-once ]]
  confirm ALAA-WAITING
  confirm START-TIMER
  start=$(mono)
  date -u; echo "Send GO-$run now. Wait for exact fence receipt."
  read -rp 'Paste the FENCED receipt from the other operator: ' receipt
  [[ $receipt == "FENCED-$run" ]] || die 'Missing or incorrect receipt'
  sql "STOP REPLICA FOR CHANNEL 't08'"
  exact "$g0"; quiet; row 1
  echo 'G0 fully present before promotion'
  token=$(openssl rand -hex 16)
  store drill-token "$token"
  write "INSERT INTO $tab VALUES(2,8203,'$token');"
  exact "$g1"; row 2
  clockstop RTO
  must "GTID_SUBSET(@@global.gtid_purged,'$g0')" 'Hiba transaction retained'
  echo "G1 PROOF $token"
  ;;
relay)
  token=$(cat "$dir/drill-token"); [[ $token =~ ^[0-9a-f]{32}$ ]]
  exact "$g1"; quiet; row 2
  must "GTID_SUBSET(@@global.gtid_purged,'$g0')" retention
  bash hiba-f-switch.sh relay-g1
  ;;
recover|recover-g0)
  [[ $(cat "$dir/fenced") == "$run" ]]
  if [[ $phase == recover ]]; then confirm HIBA-SEALED-G1; else confirm HIBA-SEALED-UNCHANGED-G0; fi
  sudo -v
  launch_options; stopped
  start=$(mono)
  sudo -n systemd-run "${props[@]}" --unit="$unit" --collect "${daemon[@]}"
  for i in {1..90}; do if sql 'SELECT 1' >/dev/null 2>&1; then break; fi; sleep 1; done
  exact "$g0"; unitpin; pinreverse; row 1
  clockstop recovery
  echo 'Recovered sealed G0. No channel started.'
  ;;
reverse)
  exact "$g0"; row 1; pinreverse
  read -rp 'Verified G1 proof from Hiba: ' token
  [[ $token =~ ^[0-9a-f]{32}$ ]]
  read -rsp 'Existing reverse secret: ' pw; echo
  [[ $pw =~ ^[0-9a-f]{32}$ ]]
  sudo -v
  exact "$g0"; pinreverse
  start=$(mono)
  trap 'unset pw; stopreverse' EXIT
  trap 'exit 1' INT TERM HUP
  printf "START REPLICA USER='t08_reverse' PASSWORD='%s' FOR CHANNEL 't08_reverse';\n" "$pw" | "${db[@]}" -BNr 2>/dev/null
  unset pw
  channel t08_reverse "$h" 8203 "$g1"
  row 2; clockstop reverse-catch-up
  hb=$(sql "SELECT COUNT_RECEIVED_HEARTBEATS FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='t08_reverse' AND SERVICE_STATE='ON'")
  [[ $hb =~ ^[0-9]+$ ]]
  for i in {1..65}; do
    if [[ $(sql "SELECT COUNT_RECEIVED_HEARTBEATS>$hb AND LAST_HEARTBEAT_TIMESTAMP>=NOW()-INTERVAL 70 SECOND AND SERVICE_STATE='ON' AND LAST_ERROR_NUMBER=0 FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='t08_reverse'") == 1 ]]; then
      sql "SELECT CHANNEL_NAME,SOURCE_UUID,$hb AS initial_count,COUNT_RECEIVED_HEARTBEATS,LAST_HEARTBEAT_TIMESTAMP,@@session.time_zone FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='t08_reverse'"
      break
    fi
    sleep 1
  done
  must "EXISTS(SELECT 1 FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='t08_reverse' AND SOURCE_UUID='$h' AND COUNT_RECEIVED_HEARTBEATS>$hb AND SERVICE_STATE='ON' AND LAST_ERROR_NUMBER=0)" 'fresh reverse heartbeat'
  must "EXISTS(SELECT 1 FROM performance_schema.replication_applier_status WHERE CHANNEL_NAME='t08_reverse' AND SERVICE_STATE='ON') AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_applier_status_by_worker WHERE LAST_ERROR_NUMBER<>0)" 'reverse applier'
  stopreverse
  trap - EXIT INT TERM HUP
  exact "$g1"; row 2
  store drill-token "$token"
  echo "DRAINED-$token"
  ;;
failback)
  token=$(cat "$dir/drill-token"); [[ $token =~ ^[0-9a-f]{32}$ ]]
  exact "$g1"; quiet; row 2
  read -rp 'Paste the DRAINED receipt from the other operator: ' receipt
  [[ $receipt == "DRAINED-$token" ]] || die 'Missing or incorrect receipt'
  /mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -NonInteractive -Command '$ErrorActionPreference="Stop"; if (@(Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq 13383).Count) {exit 1}'
  start=$(mono)
  bash hiba-f-switch.sh return-g1 REVERSE-STOPPED
  cid=$(cat "$state/container")
  db=(docker exec -i -u 0:0 "$cid" mysql --no-defaults --protocol=SOCKET --socket=/var/run/mysqld/hiba.sock -uroot --skip-reconnect)
  channel t08 "$a" 8201 "$g1"; row 2
  must '@@skip_networking' isolation
  clockstop failback; echo "FORWARD-$run"
  ;;
cleanup)
  token=$(cat "$dir/drill-token"); [[ $token =~ ^[0-9a-f]{32}$ ]]
  read -rp 'Paste the FORWARD receipt from the other operator: ' receipt
  [[ $receipt == "FORWARD-$run" ]] || die 'Missing or incorrect receipt'
  sudo -v
  exact "$g1"; row 2; pinreverse
  must "(SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$schema')=1
   AND NOT EXISTS(SELECT 1 FROM information_schema.routines WHERE routine_schema='$schema')
   AND NOT EXISTS(SELECT 1 FROM information_schema.events WHERE event_schema='$schema')
   AND NOT EXISTS(SELECT 1 FROM information_schema.triggers WHERE trigger_schema='$schema')" 'extra objects'
  write "DROP TABLE $tab; DROP DATABASE $schema;"
  exact "$g2"; absent; pinreverse
  echo 'G2 sealed and cleaned'
  ;;
final)
  channel t08 "$a" 8201 "$g2"; absent
  for i in {1..60}; do
    if [[ $(sql "SELECT COUNT_RECEIVED_HEARTBEATS>0 AND LAST_HEARTBEAT_TIMESTAMP>=NOW()-INTERVAL 60 SECOND FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='t08'") == 1 ]]; then
      sql "SELECT COUNT_RECEIVED_HEARTBEATS,LAST_HEARTBEAT_TIMESTAMP FROM performance_schema.replication_connection_status"
      echo 'G2 synchronized and cleaned'; exit 0
    fi
    sleep 1
  done
  die 'Fresh heartbeat not verified'
  ;;
*-status)
  must "$identity" 'target'
  sql 'SELECT @@server_uuid,@@global.gtid_executed,@@global.gtid_purged,@@read_only,@@super_read_only; SELECT channel_name,service_state,last_error_number FROM performance_schema.replication_connection_status; SELECT channel_name,service_state FROM performance_schema.replication_applier_status'
  ;;
esac
