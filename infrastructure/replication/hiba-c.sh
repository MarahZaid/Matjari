#!/usr/bin/env bash
# Run only after C approval. D sources the same identity and TLS checks.
set +x
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")"
private=$HOME/t08-private
source_uuid=2dd61afe-0391-11f2-b226-00155d801291
dns=alaa-dere.tail6c7067.ts.net
project=matjari-t08-hiba
replica=$project-replica-1
volume=$project-data
network=$project-quarantine
relay=$project-relay
egress=$project-egress
image=mysql@sha256:7dcddc01f13bab2f15cde676d44d01f61fc9f99fe7785e86196dfc07d358ae2b
safe=(--pull=never --read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 256)
tmp=(--tmpfs /tmp:mode=1777,size=256m,noexec,nosuid --tmpfs /var/run/mysqld:mode=1777,size=8m,noexec,nosuid)
tls=/var/run/mysqld/t08

require_private() {
  [[ ! -L $private && $(stat -c %a:%u "$private") == "700:$UID" ]]
}

check_target() {
  require_private
  [[ -z ${DOCKER_HOST:-} && $(docker context show) =~ ^(default|desktop-linux)$ ]]
  [[ $(docker context inspect --format '{{.Endpoints.docker.Host}}') == unix://* ]]
  [[ $(docker info --format '{{.OperatingSystem}}') == 'Docker Desktop'* ]]
  [[ $(docker network inspect -f '{{.Internal}} {{index .Labels "org.matjari.t08.role"}}' "$network") == 'true hiba' ]]
  [[ $(docker volume inspect -f '{{.Driver}} {{index .Labels "org.matjari.t08.role"}}' "$volume") == 'local hiba' ]]
  [[ $(docker ps -aq --no-trunc --filter "volume=$volume") == "$(docker inspect -f '{{.Id}}' "$replica")" ]]
  echo 'b576a0d25676252b738d653aa173ed2b2e310c1248316c156311fbc0d1ac6d8b  hiba-replica.cnf.example' | sha256sum -c -
  docker inspect "$replica" | python3 -c '
import json,sys
c,=json.load(sys.stdin)
image,network,volume,project=sys.argv[1:]
m={i["Destination"]:i for i in c["Mounts"]}
h=c["HostConfig"]
if not (c["State"]["Status"] in ("created","exited")
    and c["Config"]["Labels"]["com.docker.compose.project"]==project
    and c["Config"]["Image"]==image and c["Config"]["User"]=="mysql"
    and c["Path"]=="mysqld" and c["Args"]==["--defaults-file=/etc/hiba.cnf"]
    and h["ReadonlyRootfs"] and not h["PortBindings"] and not h["Privileged"]
    and list(c["NetworkSettings"]["Networks"])==[network]
    and m["/var/lib/mysql"]["Name"]==volume
    and m["/etc/hiba.cnf"]["Type"]=="bind" and not m["/etc/hiba.cnf"]["RW"]):
    sys.exit("Unexpected prepared replica")' "$image" "$network" "$volume" "$project"
  # Docker Desktop remaps WSL bind paths. Compare the actual read-only mount.
  docker run --rm "${safe[@]}" --network none --user mysql --volumes-from "$replica:ro" \
    --entrypoint cat "$image" /etc/hiba.cnf | cmp - hiba-replica.cnf.example
}

check_tls() {
  [[ $1 =~ ^[0-9a-f]{64}$ ]]
  (cd "$private"
   [[ ! -L client-key.pem && $(stat -c %a:%u client-key.pem) == "600:$UID" ]]
   echo "$1  ca.pem" | sha256sum -c -
   openssl verify -purpose sslclient -CAfile ca.pem client-cert.pem
   cmp <(openssl pkey -in client-key.pem -pubout) <(openssl x509 -in client-cert.pem -pubkey -noout))
}

# Use protected tmpfs instead of Docker environment variables or image layers.
put_secret() {
  docker exec -i "$1" sh -ec 'umask 077; cat > "$1"' sh "$2"
}

probe() {
  local target=$1 result
  docker exec "$target" mkdir -m 700 "$tls"
  for f in ca.pem client-cert.pem client-key.pem; do
    put_secret "$target" "$tls/$f" < "$private/$f"
  done
  if [[ ${2:-} == peer ]]; then
    if result=$(docker exec "$target" mysql --no-defaults --protocol=TCP --connect-timeout=10 \
        -h "$dns" -P 13381 -u t08_peer_probe --ssl-mode=VERIFY_IDENTITY \
        --ssl-ca="$tls/ca.pem" --ssl-cert="$tls/client-cert.pem" --ssl-key="$tls/client-key.pem" \
        -e 'SELECT 1' 2>&1); then
      echo 'Unexpected access via probe user' >&2
      return 1
    fi
    printf '%s\n' "$result"
    [[ $result == *'ERROR 1045 '* && $result == *"t08_peer_probe'@"* ]]
    return
  fi
  read -rsp 'Stream password from approved manager: ' stream </dev/tty
  echo
  [[ $stream =~ ^[a-f0-9]{32}$ ]]
  printf '[client]\npassword=%s\n' "$stream" | put_secret "$target" "$tls/probe.cnf"
  local client=(docker exec "$target" mysql --defaults-file="$tls/probe.cnf" --protocol=TCP
    --connect-timeout=10 -h "$dns" -P 13381 -u t08_stream --ssl-mode=VERIFY_IDENTITY
    --ssl-ca="$tls/ca.pem" -BN)
  local cert=(--ssl-cert="$tls/client-cert.pem" --ssl-key="$tls/client-key.pem")
  result=$("${client[@]}" "${cert[@]}" \
    -e "SELECT @@server_uuid,@@server_id,@@super_read_only,@@gtid_mode,@@gtid_executed,@@gtid_purged=''; SHOW SESSION STATUS LIKE 'Ssl_cipher'; SELECT CURRENT_USER(); SHOW GRANTS")
  printf '%s\n' "$result"
  IFS=$'\t' read -r uuid sid sealed mode watermark unpurged <<< "$result"
  [[ $uuid == "$source_uuid" && $sid == 8201 && $sealed == 1 && $mode == ON && $unpurged == 1 ]]
  local -a rows
  mapfile -t rows <<< "$result"
  [[ $watermark == "$source_uuid:1-10972" && ${#rows[@]} == 4 &&
      ${rows[1]} == $'Ssl_cipher\t'?* && ${rows[2]} == t08_stream@localhost &&
      ${rows[3]} == 'GRANT REPLICATION SLAVE ON *.* TO `t08_stream`@`localhost`' ]]
  if [[ ${2:-} == verify ]]; then
    if result=$("${client[@]}" -e 'SELECT 1' 2>&1); then
      echo 'Missing client certificate accepted!' >&2
      return 1
    fi
    [[ $result == *'ERROR 1045 '* && $result == *"t08_stream'@'localhost'"* ]]
    echo 'Correct password without client certificate rejected (1045)'
    # This deliberately invalid value cannot match the generated 32 hex characters.
    printf '[client]\npassword=invalid-t08-test\n' | put_secret "$target" "$tls/probe.cnf"
    if result=$("${client[@]}" "${cert[@]}" -e 'SELECT 1' 2>&1); then
      echo 'Invalid password accepted!' >&2
      return 1
    fi
    [[ $result == *'ERROR 1045 '* && $result == *"t08_stream'@'localhost'"* ]]
    echo 'Valid client certificate with incorrect password rejected (1045)'
  fi
  docker exec "$target" rm "$tls/probe.cnf"
  echo 'TLS identity, source UUID, authenticated account and replication grant verified'
}

verify_route() (
  check_target
  check_tls "$1"
  python3 -c 'import ipaddress,sys; sys.exit(ipaddress.ip_address(sys.argv[1]) not in ipaddress.ip_network("100.64.0.0/10"))' "$2"
  [[ $3 =~ ^[a-z0-9./:_-]+@sha256:[a-f0-9]{64}$ ]]
  docker image inspect "$3" --format '{{.Id}}'
  [[ $(docker network inspect -f '{{len .Containers}}' "$network") == 0 ]]
  [[ ! -e $private/route ]]
  # Only the fixed TCP forwarder has a second network. No host port mappings.
  out=$(docker network create --driver bridge --label org.matjari.t08.role=hiba "$egress")
  trap 'if [[ -n ${test_id:-} ]]; then docker stop "$test_id" >/dev/null; fi
        if [[ ! -e $private/route ]]; then
          if [[ -n ${relay_id:-} ]]; then docker stop "$relay_id" >/dev/null; fi
          docker network rm "$out" >/dev/null
        fi' EXIT
  relay_id=$(docker run -d --rm "${safe[@]}" --user 65534:65534 --memory 64m --cpus 0.5 \
    --name "$relay" --network "$egress" --entrypoint socat "$3" \
    TCP4-LISTEN:13381,reuseaddr,fork "TCP4:$2:13381,connect-timeout=10")
  docker network connect --alias "$dns" "$network" "$relay_id"
  test_id=$(docker run -d --rm "${safe[@]}" "${tmp[@]}" --network "$network" --user mysql \
    --tmpfs /var/lib/mysql:mode=1777 --entrypoint sleep "$image" 300)
  probe "$test_id" "$4"
  if [[ $4 == peer ]]; then exit 0; fi
  printf '%s %s\n' "$1" "$relay_id" > "$private/route"
)

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  case "${1:-}" in
    csr)
      mkdir -p -m 700 "$private"
      require_private
      cd "$private"
      [[ ! -e client-key.pem && ! -e client.csr ]]
      openssl req -new -newkey rsa:3072 -nodes -subj /CN=t08-hiba \
        -keyout client-key.pem -out client.csr
      sha256sum client.csr ;;
    peer|verify)
      [[ $# == 4 ]]
      verify_route "$2" "$3" "$4" "$1" ;;
    *) echo 'Usage: bash hiba-c.sh csr | peer|verify CA_SHA256 ALAA_TAILNET_IPV4 SOCAT_IMAGE@sha256:...' >&2; exit 2 ;;
  esac
fi
