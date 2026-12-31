#!/usr/bin/env bash
# Only after Alaa confirms the sealed source and retained logs. No channel start.
set -euo pipefail
source "$(dirname "$0")/hiba-c.sh"
source physical-options.bash
[[ $# == 1 ]]
case "$1" in
  --g2) phase=g2 ;;
  "$source_uuid:1-11037") phase=f ;; # archived pre-drill checkpoint only
  *) exit 2 ;;
esac
bash physical-channel.sh "check-$phase"
if [[ $phase == g2 ]]; then
  off=$(docker exec -u 0:0 "$node" mysql --no-defaults --protocol=SOCKET --socket=/var/run/mysqld/hiba.sock -uroot -BNr -e "
    SELECT EXISTS(SELECT 1 FROM performance_schema.replication_connection_status WHERE CHANNEL_NAME='t08' AND SERVICE_STATE='OFF')
    AND EXISTS(SELECT 1 FROM performance_schema.replication_applier_status WHERE CHANNEL_NAME='t08' AND SERVICE_STATE='OFF')")
  [[ $off == 1 ]] || { echo 'Both t08 threads must be stopped before relay creation' >&2; exit 1; }
fi
[[ $(docker network inspect -f '{{.Internal}} {{index .Labels "org.matjari.t08.role"}} {{len .Containers}}' "$egress") == 'false hiba 0' ]]
[[ $(docker network inspect -f '{{.Internal}} {{index .Labels "org.matjari.t08.role"}} {{range .Containers}}{{.Name}}{{end}}' "$network") == "true hiba $node" ]]
relay=$prefix-relay
soc=alpine/socat@sha256:c20bdf9720e300a0bf4995b28f795e45ff76ad1ad154a659e8e5f4e8e91e9ef6
rid=$(docker run -d --rm "${safe[@]}" --user 65534:65534 --memory 64m --cpus 0.5 \
  --name "$relay" --network "$egress" --entrypoint socat "$soc" \
  TCP4-LISTEN:13381,reuseaddr,fork TCP4:100.86.41.43:13381,connect-timeout=10)
trap 'docker stop "$rid" >/dev/null' EXIT
docker network connect --alias "$dns" "$network" "$rid"
bash physical-channel.sh "status-$phase"
trap - EXIT
