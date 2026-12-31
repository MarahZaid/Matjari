#!/usr/bin/env bash
# Dedicated source only. Run from an unrecorded Ubuntu-24.04 terminal.
# Also sourced by alaa-d.sh for the same fail-closed target checks.
set +x
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")"
base=/var/lib/matjari-t08
unit=matjari-t08.service
cfg=/etc/matjari-t08.cnf
private=$HOME/t08-private
dns=alaa-dere.tail6c7067.ts.net
uuid=2dd61afe-0391-11f2-b226-00155d801291
boundary=$uuid:1-10972
socket=$base/run/server.sock
admin=(sudo /usr/bin/env -i HOME=/nonexistent /usr/bin/mysql --no-defaults
  --protocol=SOCKET --socket="$socket" -uroot --skip-reconnect --binary-mode --local-infile=0 -BNr)

die() { echo "$*" >&2; exit 1; }
approve() {
  local answer
  read -rp "$1 [$2]: " answer
  [[ $answer == "$2" ]] || die 'Approval required'
}
sql() { "${admin[@]}" -e "$1"; }
private_dir() {
  [[ $HOME == /home/alaa && $WSL_DISTRO_NAME == Ubuntu-24.04 && ${HOSTNAME,,} == alaadere ]]
  [[ -d $private ]] || mkdir -m700 "$private"
  [[ ! -L $private && -O $private && $(stat -c%a "$private") == 700 ]]
}
identity="@@server_uuid='$uuid' AND @@server_id=8201 AND @@version LIKE '8.0.46%'
  AND @@socket='$socket' AND @@datadir='$base/data/' AND @@log_bin_basename='$base/bin/primary'
  AND CURRENT_USER()='root@localhost' AND @@gtid_mode='ON' AND @@log_bin
  AND @@global.gtid_executed='$boundary' AND @@global.gtid_purged=''
  AND @@binlog_format='ROW' AND @@binlog_row_image='FULL'
  AND @@enforce_gtid_consistency='ON' AND @@event_scheduler='DISABLED'"
online="NOT @@skip_networking AND @@port=13381 AND @@bind_address='127.0.0.1'
  AND @@require_secure_transport AND @@ssl_ca='$base/tls/ca.pem'
  AND @@ssl_cert='$base/tls/server-cert.pem' AND @@ssl_key='$base/tls/server-key.pem'"
check_source() {
  systemctl is-active --quiet "$unit"
  sudo cmp alaa.cnf "$cfg"
  [[ $(sql "SELECT $identity AND @@super_read_only AND @@read_only AND ($1)") == 1 ]] ||
    die 'Target, seal or accepted snapshot changed. Stop for review.'
}

issue_certs() {
  [[ $2 =~ ^[0-9a-f]{64}$ && -f $1 && ! -L $1 ]]
  for f in ca.pem ca-key.pem server-key.pem server-cert.pem client-cert.pem verified.csr; do
    [[ ! -e $private/$f && ! -L $private/$f ]] || die "Existing $f"
  done
  cp -- "$1" "$private/verified.csr"
  (
    cd "$private"
    [[ $(sha256sum verified.csr) == "$2  verified.csr" ]]
    openssl req -in verified.csr -noout -verify
    [[ $(openssl req -in verified.csr -noout -subject -nameopt RFC2253) == subject=CN=t08-hiba ]]
    openssl req -x509 -newkey rsa:3072 -nodes -sha256 -days 730 -subj /CN=t08-ca \
      -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' -addext 'keyUsage=critical,keyCertSign,cRLSign' \
      -keyout ca-key.pem -out ca.pem
    openssl req -new -newkey rsa:3072 -nodes -subj "/CN=$dns" -keyout server-key.pem |
      openssl x509 -req -CA ca.pem -CAkey ca-key.pem -days 365 -sha256 -set_serial 1 \
        -extfile <(printf 'basicConstraints=critical,CA:FALSE\nsubjectAltName=DNS:%s\nextendedKeyUsage=serverAuth\n' "$dns") \
        -out server-cert.pem
    openssl x509 -req -in verified.csr -CA ca.pem -CAkey ca-key.pem -days 365 -sha256 -set_serial 2 \
      -extfile <(printf 'basicConstraints=critical,CA:FALSE\nextendedKeyUsage=clientAuth\n') -out client-cert.pem
    openssl verify -CAfile ca.pem -purpose sslserver -verify_hostname "$dns" server-cert.pem
    openssl verify -CAfile ca.pem -purpose sslclient client-cert.pem
    sha256sum ca.pem client-cert.pem
  )
}

launch() {
  sudo mkdir -m750 "$base/tls"
  sudo chown root:mysql "$base/tls"
  sudo install -o root -g mysql -m640 "$private"/{ca.pem,server-cert.pem,server-key.pem} "$base/tls/"
  # Same transient sandbox as A. Startup overrides leave the offline cnf intact.
  local props=(-p User=mysql -p Group=mysql -p UMask=0077 -p CPUQuota=150%
    -p MemoryHigh=4G -p MemoryMax=5G -p MemorySwapMax=0 -p Nice=10
    -p IOWeight=25 -p Restart=no -p TimeoutStopSec=infinity
    -p 'InaccessiblePaths=-/var/lib/mysql -/run/mysqld -/var/log/mysql')
  if [[ -e /sys/module/apparmor/parameters/enabled ]] && [[ $(sudo cat /sys/module/apparmor/parameters/enabled) == Y ]]; then
    sudo test -f /etc/apparmor.d/matjari-t08
    props+=(-p AppArmorProfile=matjari-t08)
  fi
  local daemon=(/usr/sbin/mysqld --defaults-file="$cfg" --skip-networking=OFF
    --require-secure-transport=ON --read-only=ON --super-read-only=ON
    --ssl-ca="$base/tls/ca.pem" --ssl-cert="$base/tls/server-cert.pem"
    --ssl-key="$base/tls/server-key.pem" --tls-version=TLSv1.2,TLSv1.3)
  sudo systemd-run "${props[@]}" --wait --collect "${daemon[@]}" --validate-config
  check_source '@@skip_networking'
  [[ $(systemctl show "$unit" -p ExecStart --value) == *"argv[]=/usr/sbin/mysqld --defaults-file=$cfg ;"* ]]
  sudo systemctl stop "$unit"
  sudo systemd-run "${props[@]}" --unit="$unit" --collect "${daemon[@]}"
  for i in {1..90}; do
    sudo test -S "$socket" && sql 'SELECT 1' >/dev/null && break
    sleep 1
  done
  check_source "$online"
  [[ $(ss -Hltn 'sport = :13381' | awk '{print $4}') == 127.0.0.1:13381 ]]
  # Check Windows localhost forwarding without changing portproxy rules.
  powershell.exe -NoProfile -NonInteractive -Command '
    $ErrorActionPreference="Stop"
    $c=[Net.Sockets.TcpClient]::new("127.0.0.1",13381)
    try {
      $c.ReceiveTimeout=5000
      $b=[byte[]]::new(12)
      $s=$c.GetStream()
      for ($i=0;$i -lt 12;$i++) { $b[$i]=$s.ReadByte() }
      if ($b[4] -ne 10 -or [Text.Encoding]::ASCII.GetString($b,5,6) -ne "8.0.46"){exit 1}
    } finally {$c.Dispose()}'
  tailscale.exe serve --bg --tcp=13381 tcp://127.0.0.1:13381
  tailscale.exe serve status
}

seal() {
  if ! sql "SET @s=IF($identity,'SET GLOBAL super_read_only=ON','ABORT');
    PREPARE q FROM @s; EXECUTE q;" || [[ $(sql 'SELECT @@super_read_only') != 1 ]]; then
    die "Seal failed. Isolate port 13381 and stop only $unit immediately."
  fi
}

account() {
  if [[ $1 != localhost ]]; then
    [[ $1 =~ ^[a-fA-F0-9.:]+$ ]] || die 'Expected a literal peer IP or localhost'
    python3 -c 'import ipaddress,sys; ipaddress.ip_address(sys.argv[1])' "$1"
  fi
  check_source "$online"
  [[ $(sql "SELECT COUNT(*) FROM mysql.user WHERE User='t08_stream'") == 0 ]]
  approve "Alaa verifies denied unauthorized access and MySQL peer $1 from Hiba's approved path" 'APPROVE ACCOUNT'
  [[ -t 1 ]] || die 'Use a private terminal'
  local secret
  secret=$(openssl rand -hex 16)
  trap seal EXIT
  "${admin[@]}" 2>/dev/null <<SQL || die 'Account setup failed. Review grants privately before retrying.'
SET @s=IF($identity AND $online AND @@super_read_only,'SET GLOBAL super_read_only=OFF','ABORT');
PREPARE q FROM @s; EXECUTE q;
SET SESSION sql_log_bin=0;
CREATE USER 't08_stream'@'$1' IDENTIFIED BY '$secret'
  REQUIRE ISSUER '/CN=t08-ca' AND SUBJECT '/CN=t08-hiba';
GRANT REPLICATION SLAVE ON *.* TO 't08_stream'@'$1';
SET GLOBAL super_read_only=ON;
SHOW GRANTS FOR 't08_stream'@'$1';
SQL
  trap - EXIT
  check_source "$online"
  printf 'One-time private password for the approved secret manager: %s\n' "$secret"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  private_dir
  case ${1:-} in
    tls)
      [[ $# == 3 ]]
      check_source '@@skip_networking'
      serve=$(tailscale.exe serve status)
      proxy=$(netsh.exe interface portproxy show all)
      printf '%s\n' "$serve" "$proxy"
      [[ $serve$proxy != *13381* ]]
      listeners=$(ss -Hltn 'sport = :13381')
      [[ -z $listeners ]]
      powershell.exe -NoProfile -NonInteractive -Command '
        $ErrorActionPreference="Stop"
        if (Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq 13381) {exit 1}
        $l=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,13381)
        $l.ExclusiveAddressUse=$true
        try {$l.Start()} finally {$l.Stop()}'
      python3 -c 'import runpy; runpy.run_path("alaa-b.py")["capacity"](55)'
      approve 'Alaa accepts snapshot, exclusive Hiba ACL, preserved 3306, verified CSR digest and dedicated restart' 'APPROVE C'
      issue_certs "$2" "$3"
      launch ;;
    account) [[ $# == 2 ]]; account "$2" ;;
    *) die 'Usage: bash alaa-c.sh tls CLIENT_CSR AUTHENTICATED_SHA256 | account VERIFIED_HOST' ;;
  esac
fi
