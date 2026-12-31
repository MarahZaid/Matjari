#!/usr/bin/env bash
# Run in ~/t08-alaa-cd with the original reviewed helpers. No network changes.
set +x
set -euo pipefail
cd "$HOME/t08-alaa-cd"
sha256sum -c - <<'HASH'
d23e54fbfd2ef86ac32fd9fffe2cf1add8898338bbc18ce071b3becbc597de96  alaa-c.sh
67b2494fda38216b4c62e9ffee39dad90d89cab9ebbf274bec3e5d4c5ce7ecc7  alaa.cnf
HASH
source ./alaa-c.sh
[[ -t 0 && -t 1 ]] || die 'Private interactive terminal required'
private_dir
check_source "$online"
sudo sha256sum "$base/tls/ca.pem" | grep -q '^87493ce3c5fa474352f3d3c791224ae646c76e056a5a3c5090d573850d29fe16 '
# Serve collapses the TCP peer to localhost. Never trust host alone.
root_only="(User='root' AND Host='localhost' AND plugin='auth_socket')"
stream_only="(User='t08_stream' AND Host='localhost' AND plugin='caching_sha2_password'
 AND ssl_type='SPECIFIED' AND x509_issuer='/CN=t08-ca' AND x509_subject='/CN=t08-hiba'
 AND authentication_string<>'' AND Repl_slave_priv='Y' AND Grant_priv='N')"
pre="COALESCE(@@global.mandatory_roles,'')='' AND NOT EXISTS(SELECT 1 FROM mysql.user
 WHERE User='t08_stream' OR (account_locked='N' AND NOT $root_only))"
[[ $(sql "SELECT $pre") == 1 ]] || die 'Unexpected login, existing stream account or mandatory role. Stop for local review.'
echo 'Preflight passed. Only socket-authenticated root is unlocked.'
approve 'Alaa accepts tailnet-wide TCP 13381 reachability, client certificate + password enforcement and authorized binlog access for Hiba. No dataset transfer' 'ACCEPT OPTION B'
secret=$(openssl rand -hex 16)
trap seal EXIT
"${admin[@]}" 2>/dev/null <<SQL || die 'Setup failed. Inspect account state privately before any retry.'
SET @s=IF($identity AND $online AND @@super_read_only AND ($pre),'SET GLOBAL super_read_only=OFF','ABORT');
PREPARE q FROM @s; EXECUTE q;
SET SESSION sql_log_bin=0;
CREATE USER 't08_stream'@'localhost' IDENTIFIED WITH caching_sha2_password BY '$secret'
 REQUIRE ISSUER '/CN=t08-ca' AND SUBJECT '/CN=t08-hiba' ACCOUNT LOCK;
GRANT REPLICATION SLAVE ON *.* TO 't08_stream'@'localhost';
SET GLOBAL super_read_only=ON;
SQL
check_source "$online"
grants=$(sql "SHOW GRANTS FOR 't08_stream'@'localhost'")
[[ $grants == 'GRANT REPLICATION SLAVE ON *.* TO `t08_stream`@`localhost`' ]] ||
  die 'Unexpected grants. Leave account locked for review.'
post="COALESCE(@@global.mandatory_roles,'')='' AND
 (SELECT COUNT(*) FROM mysql.user WHERE User='t08_stream')=1 AND
 NOT EXISTS(SELECT 1 FROM mysql.user WHERE account_locked='N' AND NOT ($root_only OR $stream_only))"
sql "SET @s=IF($identity AND $online AND @@super_read_only AND ($post)
 AND EXISTS(SELECT 1 FROM mysql.user WHERE $stream_only AND account_locked='Y'),
 'SET GLOBAL super_read_only=OFF','ABORT');
 PREPARE q FROM @s; EXECUTE q;
 SET SESSION sql_log_bin=0;
 ALTER USER 't08_stream'@'localhost' ACCOUNT UNLOCK;
 SET GLOBAL super_read_only=ON;"
check_source "$online"
[[ $(sql "SELECT ($post) AND EXISTS(SELECT 1 FROM mysql.user WHERE $stream_only AND account_locked='N')") == 1 ]]
trap - EXIT
date -u
echo 'Option B accepted. Account audit passed. Unlocked logins follow.'
sql "SELECT User,Host,plugin,ssl_type,x509_issuer,x509_subject FROM mysql.user WHERE account_locked='N'"
echo "$grants"
printf 'Private password for approved secret manager only: %s\n' "$secret"
unset secret
