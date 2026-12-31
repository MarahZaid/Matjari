#!/usr/bin/env bash
# Single handoff. No changes to MySQL, systemd, ports or account grants.
set +x
set -euo pipefail
umask 077
export LC_ALL=C
die(){ echo "$*" >&2; exit 1; }
[[ $HOME == /home/alaa && $(id -un) == alaa && $# == 1 ]] || die 'Use Ubuntu WSL as alaa: prepare or probe'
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
  --protocol=SOCKET --socket="$sock" -uroot --skip-reconnect --local-infile=0 -BNr)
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
   AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_connection_configuration)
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
case $1 in
prepare)
  check
  [[ ! -L ca-key.pem && $(stat -c %a:%u ca-key.pem) == "600:$UID" ]] || die 'Missing protected Batch C signing key'
  cmp <(openssl pkey -in ca-key.pem -pubout) <(openssl x509 -in ca.pem -pubkey -noout)
  [[ ! -L "$HOME/hiba-f.csr" && -f "$HOME/hiba-f.csr" ]] || die 'Missing server CSR'
  mkdir -m700 "$dir"
  cd "$dir"
  cp "$HOME/hiba-f.csr" hiba-f.csr
  echo "$csr  hiba-f.csr" | sha256sum -c -
  openssl req -in hiba-f.csr -verify -noout
  [[ $(openssl req -in hiba-f.csr -noout -subject -nameopt RFC2253) == "subject=CN=$peer" ]]
  sign(){
    openssl x509 -req -in "$1.csr" -CA ../ca.pem -CAkey ../ca-key.pem -sha256 \
      -set_serial "0x01$(openssl rand -hex 15)" -days 30 -out "$1.pem" \
      -extfile <(printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=%s\n%s\n' "$2" "$3")
  }
  sign hiba-f serverAuth "subjectAltName=DNS:$peer"
  openssl req -new -newkey rsa:3072 -nodes -sha256 -subj /CN=t08-alaa-reverse \
    -keyout client-key.pem -out client.csr 2>keygen.log
  sign client clientAuth ''
  openssl verify -CAfile ../ca.pem -purpose sslserver -verify_hostname "$peer" hiba-f.pem
  openssl verify -CAfile ../ca.pem -purpose sslclient client.pem
  sha256sum hiba-f.pem
  echo 'Return only ~/t08-private/batch-f/hiba-f.pem plus its digest and the status output. Keep all keys private.'
  ;;
probe)
  # Only after the restricted reverse listener and account have been approved and installed.
  check
  cd "$dir"
  [[ -t 0 && $(stat -c %a:%u client-key.pem) == "600:$UID" ]]
  read -rsp 'Reverse account secret: ' pw; echo
  [[ $pw =~ ^[0-9a-f]{32}$ ]]
  tmp=$(mktemp /dev/shm/t08-f.XXXXXXXX)
  trap 'unlink "$tmp"' EXIT
  printf '[client]\npassword=%s\n' "$pw" >"$tmp"
  unset pw
  result=$(mysql --defaults-file="$tmp" --protocol=TCP --connect-timeout=8 --skip-reconnect \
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
  ;;
*) die 'Expected prepare or probe' ;;
esac
