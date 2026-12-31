#!/usr/bin/env bash
# One-time approved T08 reverse connectivity check. No application writes.
set +x
set -euo pipefail
umask 077
export LC_ALL=C
die(){ echo "$*" >&2; exit 1; }
[[ $HOME == /home/alaa && $(id -un) == alaa && $# == 0 ]] || die 'Use Ubuntu WSL as alaa'
root=$HOME/t08-private
dir=$root/batch-f
base=/var/lib/matjari-t08
sock=$base/run/server.sock
peer=desktop-feqilqq.tail6c7067.ts.net
uuid=2dd61afe-0391-11f2-b226-00155d801291
target=9446c4a2-0482-11f2-bda9-8c5d2bc14825
ca=87493ce3c5fa474352f3d3c791224ae646c76e056a5a3c5090d573850d29fe16
csr=117eedfabf8a31a463baae145cf2f6e88ec52df56100ef223e66ed08594a6d47
[[ ! -L $root && $(stat -c %a:%u "$root") == "700:$UID" ]] || die 'Check private directory'
cd "$root"
echo "$ca  ca.pem" | sha256sum -c -
admin=(sudo -n /usr/bin/env -i HOME=/nonexistent /usr/bin/mysql --no-defaults
  --protocol=SOCKET --socket="$sock" -uroot --skip-reconnect --local-infile=0)
vertical=("${admin[@]}" -BrE)
admin+=(-BNr)
check(){
  systemctl is-active --quiet matjari-t08.service || die 'Dedicated unit inactive. Report to Hiba. Do not initialize or start it.'
  sudo -v
  local verdict
  verdict=$("${admin[@]}" -e "SELECT @@server_id=8201 AND @@server_uuid='$uuid'
   AND @@version LIKE '8.0.46%' AND @@socket='$sock' AND @@datadir='$base/data/'
   AND CURRENT_USER()='root@localhost' AND @@read_only AND @@super_read_only
   AND @@skip_replica_start AND @@gtid_mode='ON' AND @@enforce_gtid_consistency='ON'
   AND @@event_scheduler='DISABLED' AND @@log_bin AND @@log_bin_basename='$base/bin/primary'
   AND @@binlog_format='ROW' AND @@global.gtid_executed='$uuid:1-11037'
   AND GTID_SUBSET(@@global.gtid_purged,'$uuid:1-10972') AND @@port=13381
   AND NOT @@skip_networking AND @@require_secure_transport AND @@bind_address='127.0.0.1'
   AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_connection_configuration
   WHERE CHANNEL_NAME<>'t08_reverse' OR HOST<>'$peer' OR PORT<>13383 OR USER<>'t08_reverse' OR AUTO_POSITION<>1
   OR SSL_ALLOWED<>'YES' OR SSL_VERIFY_SERVER_CERTIFICATE<>'YES')
 AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_connection_status WHERE SERVICE_STATE<>'OFF')
 AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_applier_status WHERE SERVICE_STATE<>'OFF')
   AND NOT EXISTS(SELECT 1 FROM information_schema.schemata
      WHERE schema_name NOT IN ('sys','information_schema','performance_schema','mysql','matjari_shared'))")
  [[ $verdict == 1 ]] || die 'Dedicated identity, retained GTIDs, seal or channel state differs. Stop.'
  local logs
  logs=$("${admin[@]}" -e 'SHOW BINARY LOGS')
  awk '$1=="primary.000012" && $2>=197 {found=1} END{exit !found}' <<<"$logs" || die 'Backup coordinate unavailable'
  date -u
  "${admin[@]}" -e 'SELECT @@server_uuid,@@server_id,@@read_only,@@super_read_only,@@global.gtid_executed,@@global.gtid_purged; SHOW MASTER STATUS'
  awk '$1>="primary.000012"' <<<"$logs"
}
check
cd "$dir"
[[ -t 0 && $(stat -c %a:%u client-key.pem) == "600:$UID" ]]
openssl verify -purpose sslclient -CAfile ../ca.pem client.pem
cmp <(openssl pkey -in client-key.pem -pubout) <(openssl x509 -in client.pem -pubkey -noout)
read -rsp 'Reverse account secret: ' pw; echo
[[ $pw =~ ^[0-9a-f]{32}$ ]] || die 'Expected 32 lowercase hex digits'
tmp=$(mktemp /dev/shm/t08-f.XXXXXXXX)
channel=t08_reverse
armed=no
sql(){ "${admin[@]}" -e "$1"; }
finish(){
  rc=$?
  if (( rc != 0 )); then echo "REVERSE NOT VERIFIED (exit $rc)" >&2; fi
  trap - EXIT
  unset pw
  unlink "$tmp"
  if [[ $armed == yes ]]; then
    sql "STOP REPLICA FOR CHANNEL '$channel'" || die 'STOP failed. Keep Hiba isolated.'
    [[ $(sql "SELECT @@server_uuid='$uuid' AND @@read_only AND @@super_read_only
      AND @@global.gtid_executed='$uuid:1-11037'
      AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_connection_status WHERE service_state<>'OFF')
      AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_applier_status WHERE service_state<>'OFF')") == 1 ]] || die 'Stop or seal unconfirmed'
    sql "SELECT @@server_uuid,@@global.gtid_executed,@@read_only,@@super_read_only;
      SELECT CHANNEL_NAME,SERVICE_STATE FROM performance_schema.replication_connection_status;
      SELECT CHANNEL_NAME,SERVICE_STATE FROM performance_schema.replication_applier_status"
    date -u
    echo 'REVERSE STOPPED AND SEALED'
  fi
  exit "$rc"
}
trap finish EXIT
trap 'exit 1' INT TERM HUP
printf '[client]\npassword=%s\n' "$pw" >"$tmp"
  result=$(mysql --defaults-file="$tmp" --protocol=TCP --connect-timeout=20 --skip-reconnect \
    --ssl-mode=VERIFY_IDENTITY --ssl-ca="$root/ca.pem" --ssl-cert="$dir/client.pem" \
    --ssl-key="$dir/client-key.pem" -h "$peer" -P 13383 -u t08_reverse -BNr \
    -e "SELECT @@server_uuid='$target' AND @@server_id=8203 AND @@read_only AND @@super_read_only
    AND @@gtid_mode='ON' AND @@log_bin AND @@global.gtid_executed='$uuid:1-11037'
    AND GTID_SUBSET(@@global.gtid_purged,'$uuid:1-11037') AND CURRENT_USER()='t08_reverse@localhost';
    SHOW SESSION STATUS LIKE 'Ssl_cipher'; SHOW GRANTS")
  mapfile -t rows <<<"$result"
  [[ ${#rows[@]} == 3 && ${rows[0]} == 1 && ${rows[1]} == $'Ssl_cipher\t'?* &&
     ${rows[2]} == 'GRANT REPLICATION SLAVE ON *.* TO `t08_reverse`@`localhost`' ]] || die 'Reverse peer check failed'
  echo "Reverse login verified. ${rows[1]}"
sudo -v
tls=$base/tls
sudo -n cmp "$root/ca.pem" "$tls/ca.pem"
for src in client.pem client-key.pem; do
  dst=$tls/f-$src
  if sudo -n test -e "$dst"; then
    sudo -n cmp "$src" "$dst"
  else
    sudo -n test ! -L "$dst"
    sudo -n install -o root -g mysql -m640 "$src" "$dst"
  fi
  [[ $(sudo -n stat -c %U:%G:%a "$dst") == root:mysql:640 ]]
done
[[ $(sql "SELECT @@server_uuid='$uuid' AND @@read_only AND @@super_read_only AND @@global.gtid_executed='$uuid:1-11037'
 AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_connection_configuration
   WHERE CHANNEL_NAME<>'t08_reverse' OR HOST<>'$peer' OR PORT<>13383 OR USER<>'t08_reverse' OR AUTO_POSITION<>1
   OR SSL_ALLOWED<>'YES' OR SSL_VERIFY_SERVER_CERTIFICATE<>'YES')
 AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_connection_status WHERE SERVICE_STATE<>'OFF')
 AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_applier_status WHERE SERVICE_STATE<>'OFF')") == 1 ]]
if [[ $(sql 'SELECT COUNT(*) FROM performance_schema.replication_connection_configuration') == 0 ]]; then
sql "CHANGE REPLICATION SOURCE TO SOURCE_HOST='$peer', SOURCE_PORT=13383,
 SOURCE_USER='t08_reverse',SOURCE_AUTO_POSITION=1,SOURCE_SSL=1,SOURCE_SSL_VERIFY_SERVER_CERT=1,
 SOURCE_SSL_CA='$tls/ca.pem',SOURCE_SSL_CERT='$tls/f-client.pem',SOURCE_SSL_KEY='$tls/f-client-key.pem',
 SOURCE_TLS_VERSION='TLSv1.2,TLSv1.3',SOURCE_CONNECT_RETRY=10,SOURCE_RETRY_COUNT=2,
 SOURCE_HEARTBEAT_PERIOD=2 FOR CHANNEL '$channel'"
fi
[[ $(sql "SELECT COUNT(*) FROM performance_schema.replication_connection_configuration WHERE CHANNEL_NAME='$channel'
 AND SSL_CA_FILE='$tls/ca.pem' AND SSL_CERTIFICATE='$tls/f-client.pem' AND SSL_KEY='$tls/f-client-key.pem'
 AND TLS_VERSION='TLSv1.2,TLSv1.3'") == 1 ]] || die 'Channel paths differ'
armed=yes
printf "START REPLICA USER='t08_reverse' PASSWORD='%s' FOR CHANNEL '$channel';\n" "$pw" | "${admin[@]}" 2>/dev/null
unset pw
for i in {1..40}; do
  status=$("${vertical[@]}" -e "SHOW REPLICA STATUS FOR CHANNEL '$channel'" | grep -E '^[ ]*(Source_(Host|Port|UUID|Server_Id|SSL_Allowed|SSL_Verify_Server_Cert|Log_File)|Replica_(IO|SQL)_Running|Auto_Position|Last_(IO|SQL)_Errno|Seconds_Behind_Source):')
  if awk '{v[$1]=$2} END{exit !(v["Replica_IO_Running:"]=="Yes" && v["Replica_SQL_Running:"]=="Yes" && v["Source_Server_Id:"]==8203 && v["Source_SSL_Allowed:"]=="Yes" && v["Source_SSL_Verify_Server_Cert:"]=="Yes" && v["Auto_Position:"]==1 && v["Last_IO_Errno:"]=="0" && v["Last_SQL_Errno:"]=="0" && v["Seconds_Behind_Source:"]=="0")}' <<<"$status" &&
    [[ $(sql "SELECT @@read_only AND @@super_read_only AND @@global.gtid_executed='$uuid:1-11037'
    AND EXISTS(SELECT 1 FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='$channel' AND SOURCE_UUID='$target' AND COUNT_RECEIVED_HEARTBEATS>0)
    AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_applier_status_by_worker WHERE LAST_ERROR_NUMBER<>0)") == 1 ]]; then
      echo "$status"
      sql "SELECT SOURCE_UUID, COUNT_RECEIVED_HEARTBEATS FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='$channel'"
      echo 'REVERSE VERIFIED'
      exit 0
  fi
  if grep -Eq 'Last_(IO|SQL)_Errno: [1-9]' <<<"$status"; then break; fi
  sleep 1
done
echo "$status"
die 'Reverse verification failed'
