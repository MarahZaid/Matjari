#!/usr/bin/env bash
# Runs the shared entry point (shared-api.mjs) against a private MySQL 8.0.46, the shared server's version, and
# the Redis from infrastructure/redis. Reads no .env and connects to nothing shared. Needs podman. About a minute.
# WITH_PROPOSALS=1 also applies the proposed migrations 016-019 and their read rights, to test the API with them.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
LAB="$(mktemp -d /tmp/matjari-shared-lab.XXXXXX)"; chmod 700 "$LAB"; mkdir "$LAB/data" "$LAB/run" "$LAB/redis" "$LAB/dist-shared"
echo '<!doctype html><title>Matjari</title>' >"$LAB/dist-shared/index.html"
TAG="${LAB##*.}"; MYSQL="matjari-lab-mysql-$TAG"
export MATJARI_REDIS_NAME="matjari-lab-redis-$TAG" MATJARI_REDIS_DIR="$LAB/redis" MATJARI_REDIS_PORT="${LAB_REDIS_PORT:-16379}"
cleanup() {
  podman rm -f -t 5 "$MYSQL" "$MATJARI_REDIS_NAME" >/dev/null 2>&1 || true
  podman volume rm "$MATJARI_REDIS_NAME-data" >/dev/null 2>&1 || true
  echo "Private lab kept in $LAB"
}
trap cleanup EXIT
podman run -d --name "$MYSQL" --network none --userns keep-id --user "$(id -u):$(id -g)" -e MYSQL_ALLOW_EMPTY_PASSWORD=1 \
  -v "$LAB/data:/var/lib/mysql:Z" -v "$LAB/run:/var/run/mysqld:Z" docker.io/library/mysql:8.0.46 \
  --skip-networking --mysqlx=OFF --innodb-buffer-pool-size=128M >/dev/null
infrastructure/redis/start.sh
SQL=(podman exec -i "$MYSQL" mysql -uroot --default-character-set=utf8mb4)
# The image starts a temporary server first; its final server is process 1.
for _ in $(seq 90); do
  podman exec "$MYSQL" sh -c 'grep -q "^mysqld" /proc/1/comm' 2>/dev/null && "${SQL[@]}" -e 'SELECT 1' >/dev/null 2>&1 && break; sleep 1
done
"${SQL[@]}" <database/migrations/001_create_matjari.sql >"$LAB/schema.log"
# 004 is left out on purpose: the shared database does not have it.
for file in database/migrations/0{02,03,05,06,07,08,09,10,11}_*.sql; do "${SQL[@]}" matjari_shared <"$file" >>"$LAB/schema.log"; done
APP_PASSWORD="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
"${SQL[@]}" -e "CREATE USER matjari_app@localhost IDENTIFIED WITH mysql_native_password BY '$APP_PASSWORD';
  CREATE USER matjari_basic@localhost IDENTIFIED WITH mysql_native_password BY '$APP_PASSWORD';"
"${SQL[@]}" <apps/api/docs/monitoring-grants.sql >/dev/null # Alaa's file, then a password this lab knows
"${SQL[@]}" -e "ALTER USER matjari_monitor@localhost IDENTIFIED WITH mysql_native_password BY '$APP_PASSWORD'"
if [[ "${WITH_PROPOSALS:-}" = 1 ]]; then for file in database/migrations/01[6-9]_proposed_*.sql apps/api/docs/derived-data-grants.sql; do "${SQL[@]}" matjari_shared <"$file" >>"$LAB/schema.log"; done; fi
{ cat apps/api/docs/runtime-grants.sql; echo "GRANT SELECT, INSERT ON product_search_outbox TO matjari_app@localhost;"; } | "${SQL[@]}" matjari_shared
env -i PATH="$PATH" HOME="$HOME" XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-}" LAB="$LAB" LAB_MYSQL="$MYSQL" LAB_REDIS="$MATJARI_REDIS_NAME" \
  LAB_PASSWORD="$APP_PASSWORD" LAB_REDIS_URL="$(infrastructure/redis/start.sh url)" node apps/api/scripts/verify-shared-deployment.mjs
