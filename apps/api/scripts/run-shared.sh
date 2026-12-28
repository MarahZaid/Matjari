#!/usr/bin/env bash
# Starts the website and API on the shared database from this computer: http://127.0.0.1:15000
#   run-shared.sh read     sign-in and reading only (nothing is written to MySQL)
#   SHARED_SITE_WRITES_APPROVED=1 run-shared.sh site     every customer, merchant and admin action
#   MATJARI_SEARCH=1 before either one also starts Elasticsearch and Kibana and answers searches with them.
#   The index is filled with SELECT statements only, in both modes.
# The database address and account come from apps/api/.env. Secrets stay in private files and are never printed.
# Optional: ~/.config/matjari-shared/monitor-password (mode 600) switches to the matjari_monitor account.
set -Eeuo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
MODE="${1:-}"
[[ "$MODE" = read || "$MODE" = site ]] || { sed -n '2,8p' "${BASH_SOURCE[0]}"; exit 1; }
[[ "$MODE" = read || "${SHARED_SITE_WRITES_APPROVED:-}" = 1 ]] || { echo 'Writing to the shared database needs SHARED_SITE_WRITES_APPROVED=1' >&2; exit 1; }
PRIVATE="${MATJARI_SHARED_DIR:-$HOME/.config/matjari-shared}"; mkdir -p "$PRIVATE"
# Read with the API's own parser, so quoted values mean the same here.
setting() { (cd apps/api && node -e 'process.stdout.write(require("dotenv").parse(require("fs").readFileSync(".env"))[process.argv[1]] ?? "")' "$1"); }
[[ "$(setting DB_NAME)" = matjari_shared && "$(setting DB_USER)" = marah ]] || { echo 'apps/api/.env does not name matjari_shared and marah' >&2; exit 1; }
[[ -s "$PRIVATE/jwt-secret" ]] || od -An -N48 -tx1 /dev/urandom | tr -d ' \n' >"$PRIVATE/jwt-secret"
setting DB_PASSWORD >"$PRIVATE/db-password"
IP="$(setting DB_HOST)"
# This records the server's present Tailscale identity. Each new connection must match it and use tailscale0.
read -r PEER_DNS PEER_ID < <(tailscale status --json | node -e '
  const peer = Object.values(JSON.parse(require("fs").readFileSync(0)).Peer).find(p => p.TailscaleIPs?.includes(process.argv[1]));
  if (peer) console.log(peer.DNSName.replace(/\.$/, ""), peer.ID)' "$IP") || { echo 'The database server is not in your Tailscale network' >&2; exit 1; }
infrastructure/redis/start.sh
SEARCH=0; WEB=mysql
if [[ "${MATJARI_SEARCH:-0}" = 1 ]]; then
  infrastructure/search/stack.sh up
  SEARCH=1; WEB=relevance; SETTINGS="$(infrastructure/search/stack.sh env)"; eval "$SETTINGS"
fi
RELEASE="$(mktemp -d "$PRIVATE/site.XXXXXX")"
node apps/web/scripts/build-shared.mjs "$RELEASE/dist-shared" "$WEB" >"$RELEASE/build.log" 2>&1 || { echo "Website build failed: $RELEASE/build.log" >&2; exit 1; }
MONITOR=(SHARED_DB_MONITOR_ACCOUNT=marah@% SHARED_DB_MONITOR_PASSWORD_FILE="$PRIVATE/db-password")
[[ ! -s "$PRIVATE/monitor-password" ]] || MONITOR=(SHARED_DB_MONITOR_ACCOUNT=matjari_monitor@localhost SHARED_DB_MONITOR_PASSWORD_FILE="$PRIVATE/monitor-password")
SHARED_JWT_SECRET="$(<"$PRIVATE/jwt-secret")"; SHARED_REDIS_URL="$(infrastructure/redis/start.sh url)"
export SHARED_JWT_SECRET SHARED_REDIS_URL
export MATJARI_SHARED_APPROVED=1 SHARED_DB_ROUTE_VERIFIED=1 SHARED_DB_INTERIM_MARAH_APPROVED=1 SHARED_DB_TAILSCALE_ONLY_APPROVED=1 \
  SHARED_DB_NAME=matjari_shared SHARED_DB_VERSION=8.0.46 SHARED_DB_IP="$IP" SHARED_DB_PORT="$(setting DB_PORT)" SHARED_DB_TRANSPORT=tailscale \
  SHARED_DB_PEER_DNS="$PEER_DNS" SHARED_DB_PEER_ID="$PEER_ID" SHARED_DB_RSA_FILE="$(setting DB_SERVER_PUBLIC_KEY_PATH)" \
  SHARED_DB_ACCOUNT='marah@%' SHARED_DB_PASSWORD_FILE="$PRIVATE/db-password" \
  SHARED_DB_TIMEZONE="${SHARED_DB_TIMEZONE:-$(TZ=EET date +%:z)}" \
  SHARED_PRODUCT_SEARCH_ENABLED="$SEARCH" SHARED_CATALOGUE_WRITES_APPROVED=0 SHARED_STORE_WRITES_APPROVED=0 \
  SHARED_SITE_WRITES_APPROVED="$([[ "$MODE" = site ]] && echo 1 || echo 0)" SHARED_WEB_ROOT="$RELEASE/dist-shared"
exec env "${MONITOR[@]}" node apps/api/scripts/shared-api.mjs
