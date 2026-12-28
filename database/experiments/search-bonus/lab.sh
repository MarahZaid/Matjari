#!/usr/bin/env bash
# A private MySQL 8.0.46 with a copy of the real catalogue, for tests that write and for a fair comparison on one machine.
#   lab.sh up      start it, create the schema and copy the catalogue (SELECT only on the shared database)
#   lab.sh down    remove the container and its data
# It listens on 127.0.0.1:13306 only. Its index and metrics have their own names in the same Elasticsearch.
set -Eeuo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
NAME=matjari-search-lab-mysql; LAB="${MATJARI_LAB_DIR:-/var/tmp/matjari-search-lab-$UID}"
case "${1:-}" in
  down) podman rm -f -t 5 "$NAME" >/dev/null 2>&1 || true
        [[ ! -e "$LAB/.matjari-lab" ]] || podman unshare rm -rf "$LAB"; echo 'Lab removed'; exit ;;
  up) ;;
  *) sed -n '2,5p' "$0"; exit 1 ;;
esac
! podman container exists "$NAME" || { echo 'The lab is already there. Run: lab.sh down' >&2; exit 1; }
mkdir -p "$LAB/data"; touch "$LAB/.matjari-lab"; od -An -N24 -tx1 /dev/urandom | tr -d ' \n' >"$LAB/password"
podman run -d --name "$NAME" --publish 127.0.0.1:13306:3306 --memory 900m --volume "$LAB/data:/var/lib/mysql:Z,U" \
  --env MYSQL_ROOT_PASSWORD="$(<"$LAB/password")" --env MYSQL_ROOT_HOST=% docker.io/library/mysql:8.0.46 \
  --innodb-buffer-pool-size=256M --innodb-redo-log-capacity=64M --skip-log-bin --mysqlx=OFF >/dev/null
SQL=(podman exec -i -e MYSQL_PWD="$(<"$LAB/password")" "$NAME" mysql --protocol=TCP -h127.0.0.1 -uroot)
for _ in $(seq 120); do "${SQL[@]}" -e 'SELECT 1' >/dev/null 2>&1 && break; sleep .5; done
# The same migrations as on the shared server: 004 and 019 are not applied there.
sed 's/matjari_shared/matjari_search_lab/g' database/migrations/001_create_matjari.sql | "${SQL[@]}" >/dev/null
for file in database/migrations/0{02,03,05,06,07,08,09,10,11}_*.sql database/migrations/01{7,8}_*.sql; do "${SQL[@]}" matjari_search_lab <"$file" >/dev/null; done
# The address and account come from apps/api/.env, as in run-shared.sh. The session is read-only.
setting() { (cd apps/api && node -e 'process.stdout.write(require("dotenv").parse(require("fs").readFileSync(".env"))[process.argv[1]] ?? "")' "$1"); }
IP="$(setting DB_HOST)"; setting DB_PASSWORD >"$LAB/shared-password"; trap 'rm -f "$LAB/shared-password"' EXIT
read -r PEER_DNS PEER_ID < <(tailscale status --json | node -e '
  const peer = Object.values(JSON.parse(require("fs").readFileSync(0)).Peer).find(p => p.TailscaleIPs?.includes(process.argv[1]));
  if (peer) console.log(peer.DNSName.replace(/\.$/, ""), peer.ID)' "$IP") || { echo 'The database server is not in your Tailscale network' >&2; exit 1; }
MATJARI_LAB_DIR="$LAB" MATJARI_SHARED_APPROVED=1 SHARED_DB_ROUTE_VERIFIED=1 SHARED_DB_INTERIM_MARAH_APPROVED=1 SHARED_DB_TAILSCALE_ONLY_APPROVED=1 \
  SHARED_DB_NAME=matjari_shared SHARED_DB_VERSION=8.0.46 SHARED_DB_IP="$IP" SHARED_DB_PORT="$(setting DB_PORT)" SHARED_DB_TRANSPORT=tailscale \
  SHARED_DB_PEER_DNS="$PEER_DNS" SHARED_DB_PEER_ID="$PEER_ID" SHARED_DB_RSA_FILE="$(setting DB_SERVER_PUBLIC_KEY_PATH)" \
  SHARED_DB_ACCOUNT='marah@%' SHARED_DB_PASSWORD_FILE="$LAB/shared-password" node database/experiments/search-bonus/copy-catalogue.mjs
