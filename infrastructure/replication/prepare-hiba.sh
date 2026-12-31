#!/usr/bin/env bash
# Prepare an EMPTY volume and stopped service only. Never start/import/connect.
set -euo pipefail
cd "$(dirname "$0")"
project=matjari-t08-hiba
volume=$project-data
network=$project-quarantine
image=mysql@sha256:7dcddc01f13bab2f15cde676d44d01f61fc9f99fe7785e86196dfc07d358ae2b
owner=org.matjari.t08.role
compose=(docker compose -p "$project" -f compose.hiba.yaml)
[[ "$(docker context show)" =~ ^(default|desktop-linux)$ && -z "${DOCKER_HOST:-}" ]]
[[ "$(docker context inspect --format '{{.Endpoints.docker.Host}}')" == unix://* ]]
[[ "$(docker info --format '{{.OperatingSystem}}')" == 'Docker Desktop'* ]]
"${compose[@]}" config -q
[[ "$("${compose[@]}" config --images)" == "$image" ]]
docker image inspect "$image" --format 'Local image {{.Id}}'
# Validate in memory only, without launching a database or using the real volume.
common=(docker run --pull=never --rm --network none --read-only --cap-drop ALL
  --security-opt no-new-privileges --memory 512m --cpus 1 --user mysql
  --tmpfs /tmp:mode=1777 --tmpfs /var/run/mysqld:mode=1777)
"${common[@]}" --tmpfs /var/lib/mysql:mode=1777 \
  --mount "type=bind,src=$PWD/hiba-replica.cnf.example,dst=/etc/hiba.cnf,readonly" \
  --entrypoint mysqld "$image" --defaults-file=/etc/hiba.cnf --validate-config
echo 'Server options validated on pinned image'
# Fail closed on name collisions. Treat even a stopped prior project as owned.
existing=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
volumes=$(docker volume ls --format '{{.Name}}')
networks=$(docker network ls --format '{{.Name}}')
if [[ -n "$existing" ]] || grep -Fxq "$volume" <<<"$volumes" || grep -Fxq "$network" <<<"$networks"; then
  echo 'Existing project, volume or network. No reuse or replacement.' >&2
  exit 1
fi
docker volume create --driver local --label "$owner=hiba" "$volume"
docker network create --internal --driver bridge --label "$owner=hiba" "$network"
[[ "$(docker volume inspect -f '{{index .Labels "org.matjari.t08.role"}}' "$volume")" == hiba ]]
[[ "$(docker network inspect -f '{{.Internal}} {{index .Labels "org.matjari.t08.role"}}' "$network")" == 'true hiba' ]]
"${common[@]}" --mount "type=volume,src=$volume,dst=/var/lib/mysql,readonly,volume-nocopy" \
  --entrypoint sh "$image" -ec 'test -z "$(ls -A /var/lib/mysql)"; df -Pk /var/lib/mysql'
"${compose[@]}" create --no-recreate --pull never replica
id=$("${compose[@]}" ps -aq replica)
docker inspect --format '{{.State.Status}} network={{.HostConfig.NetworkMode}} memory={{.HostConfig.Memory}} cpu={{.HostConfig.NanoCpus}} ports={{json .HostConfig.PortBindings}}' "$id"
[[ "$(docker inspect -f '{{.State.Status}} {{.HostConfig.NetworkMode}}' "$id")" == "created $network" ]]
