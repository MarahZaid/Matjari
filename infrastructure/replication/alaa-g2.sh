#!/usr/bin/env bash
# Only the dedicated, already provisioned service. No bootstrap, grants or channel changes.
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")"
source g2.bash
die(){ echo "$*" >&2; exit 1; }
[[ $# == 1 && ( $1 == check || $1 == boot ) && $HOME == /home/alaa && $(id -un) == alaa &&
   $WSL_DISTRO_NAME == Ubuntu-24.04 && ${HOSTNAME,,} == alaadere ]] || die 'Expected dedicated Alaa WSL host and check or boot'
base=/var/lib/matjari-t08
tls=$base/tls
sock=$base/run/server.sock
cfg=/etc/matjari-t08.cnf
unit=matjari-t08.service
sudo -v
sudo -n cmp alaa.cnf "$cfg"
[[ $(sudo -n stat -c %U:%G:%a "$cfg") == root:mysql:640 ]]
[[ $(sudo -n realpath -e "$base/data") == "$base/data" ]]
sudo -n grep -Eq "^server-uuid[[:space:]]*=[[:space:]]*$g2_alaa$" "$base/data/auto.cnf"
sudo -n test -s "$base/data/ibdata1"
sudo -n test -s "$base/data/mysql.ibd"
sudo -n test -s "$base/bin/primary.index"
sudo -n cmp "$HOME/t08-private/ca.pem" "$tls/ca.pem"
echo "87493ce3c5fa474352f3d3c791224ae646c76e056a5a3c5090d573850d29fe16  $HOME/t08-private/ca.pem" | sha256sum -c -
sudo -n openssl verify -purpose sslserver -verify_hostname alaa-dere.tail6c7067.ts.net -CAfile "$tls/ca.pem" "$tls/server-cert.pem"
sql(){ sudo -n /usr/bin/env -i HOME=/nonexistent /usr/bin/mysql --no-defaults --protocol=SOCKET --socket="$sock" -uroot --skip-reconnect --local-infile=0 -BNr -e "$1"; }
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
  sudo -n grep -Eq "^server-uuid[[:space:]]*=[[:space:]]*$g2_alaa$" "$base/data/auto.cnf"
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
  sudo -n grep -Eq "^server-uuid[[:space:]]*=[[:space:]]*$g2_alaa$" "$base/data/auto.cnf"
}
launch_options
if [[ $1 == boot ]]; then
  [[ -t 0 ]] || die 'Interactive approval required'
  stopped
  sudo -n systemd-run "${props[@]}" --wait --collect "${daemon[@]}" --validate-config
  read -rp 'After isolation, space and G2 recovery approval, enter BOOT-8201-G2: ' reply
  [[ $reply == BOOT-8201-G2 ]] || die 'Cancelled'
  sudo -v
  stopped
  sudo -n systemd-run "${props[@]}" --unit="$unit" --collect "${daemon[@]}"
  for i in {1..90}; do
    if sql 'SELECT 1' >/dev/null 2>&1; then break; fi
    sleep 1
  done
fi
systemctl is-active --quiet "$unit"
unitpin
[[ $(ss -Hltn 'sport = :13381' | awk '{print $4}') == 127.0.0.1:13381 ]]
[[ $(sql "SELECT $g2_seal AND @@server_uuid='$g2_alaa' AND @@server_id=8201
  AND @@socket='$sock' AND @@datadir='$base/data/' AND @@log_bin_basename='$base/bin/primary'
  AND @@port=13381 AND @@bind_address='127.0.0.1' AND @@require_secure_transport AND @@have_ssl='YES'
  AND CURRENT_USER()='root@localhost' AND @@ssl_ca='$tls/ca.pem' AND @@ssl_cert='$tls/server-cert.pem'
  AND @@ssl_key='$tls/server-key.pem'
  AND (SELECT COUNT(*) FROM performance_schema.replication_connection_configuration)=1
  AND EXISTS(SELECT 1 FROM performance_schema.replication_connection_configuration
   WHERE CHANNEL_NAME='t08_reverse' AND HOST='desktop-feqilqq.tail6c7067.ts.net'
   AND PORT=13383 AND USER='t08_reverse' AND AUTO_POSITION=1 AND SSL_ALLOWED='YES'
   AND SSL_VERIFY_SERVER_CERTIFICATE='YES' AND SSL_CA_FILE='$tls/ca.pem'
   AND SSL_CERTIFICATE='$tls/f-client.pem' AND SSL_KEY='$tls/f-client-key.pem')
  AND EXISTS(SELECT 1 FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='t08_reverse' AND SERVICE_STATE='OFF')
  AND EXISTS(SELECT 1 FROM performance_schema.replication_applier_status WHERE CHANNEL_NAME='t08_reverse' AND SERVICE_STATE='OFF')
  AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_connection_status WHERE SERVICE_STATE<>'OFF')
  AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_applier_status WHERE SERVICE_STATE<>'OFF')
  AND EXISTS(SELECT 1 FROM mysql.user WHERE User='t08_stream' AND Host='localhost'
   AND account_locked='N' AND ssl_type='SPECIFIED' AND x509_subject='/CN=t08-hiba' AND x509_issuer='/CN=t08-ca')") == 1 ]] ||
  die 'Source G2, service, account or reverse state mismatch. Keep isolated.'
date -u
sql 'SELECT @@server_uuid,@@server_id,@@read_only,@@super_read_only,@@global.gtid_executed,@@global.gtid_purged; SHOW MASTER STATUS; SHOW BINARY LOGS'
echo '8201 sealed at G2. Reverse OFF. Verify the existing Tailscale route separately.'
