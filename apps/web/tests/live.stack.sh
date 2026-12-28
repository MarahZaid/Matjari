#!/usr/bin/env bash
# Starts a private MySQL, Redis, API and website, fills them with invented data and runs live.browser.mjs.
# It never reads an .env file and never uses an existing database or Redis. Everything it starts, it stops.
# Needs mysqld, mysql, redis-server, node, Chrome and Playwright (PLAYWRIGHT_MODULE). KEEP=1 leaves the site running.
# WITH_PROPOSALS=1 also applies the proposed migrations 016-019 and their read rights, to test the API with them.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
ROOT="$PWD"; WEB_PORT="${WEB_PORT:-5180}"; API_PORT="${API_PORT:-5998}"
for cmd in mysqld mysql redis-server redis-cli node curl; do command -v "$cmd" >/dev/null || { echo "Missing: $cmd" >&2; exit 1; }; done
for port in "$WEB_PORT" "$API_PORT"; do ! (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null || { echo "Port $port is in use" >&2; exit 1; }; done
LAB="$(mktemp -d /tmp/matjari-live.XXXXXX)"; chmod 700 "$LAB"; mkdir "$LAB/data" "$LAB/empty"
PIDS=()
cleanup() { for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null || true; done; wait 2>/dev/null || true; echo "Logs kept in $LAB"; }
trap cleanup EXIT
secret() { node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"; }
APP_PASSWORD="$(secret)"; MONITOR_PASSWORD="$(secret)"; JWT="$(secret)"; export LIVE_PASSWORD="live-$(secret)"
mysqld --no-defaults --initialize-insecure --datadir="$LAB/data" --log-error="$LAB/mysql.log"
mysqld --no-defaults --datadir="$LAB/data" --socket="$LAB/mysql.sock" --pid-file="$LAB/mysql.pid" --skip-networking --mysqlx=OFF \
  --innodb-buffer-pool-size=256M --log-error="$LAB/mysql.log" & PIDS+=($!)
redis-server --port 0 --unixsocket "$LAB/redis.sock" --unixsocketperm 700 --dir "$LAB" --save "" --appendonly no >"$LAB/redis.log" & PIDS+=($!)
SQL=(mysql --no-defaults --protocol=SOCKET --socket="$LAB/mysql.sock" --user=root)
for _ in $(seq 120); do "${SQL[@]}" -e 'SELECT 1' >/dev/null 2>&1 && break; sleep .5; done
[[ "$("${SQL[@]}" -Ne 'SELECT CONCAT(@@skip_networking, @@datadir)')" = "1$LAB/data/" ]] || { echo 'Unexpected database, refusing to write' >&2; exit 1; }
sed 's/matjari_shared/matjari_live_test/g' database/migrations/001_create_matjari.sql | "${SQL[@]}" >"$LAB/schema.log"
for file in database/migrations/0{02,03,04,05,06,07,08,09,10,11}_*.sql; do "${SQL[@]}" matjari_live_test <"$file" >>"$LAB/schema.log"; done
"${SQL[@]}" -e "CREATE USER 'matjari_app'@'localhost' IDENTIFIED BY '$APP_PASSWORD'; CREATE USER 'matjari_monitor'@'localhost' IDENTIFIED BY '$MONITOR_PASSWORD';
  GRANT PROCESS ON *.* TO 'matjari_monitor'@'localhost'; GRANT SELECT ON performance_schema.data_lock_waits TO 'matjari_monitor'@'localhost';"
"${SQL[@]}" matjari_live_test <apps/api/docs/runtime-grants.sql
if [[ "${WITH_PROPOSALS:-}" = 1 ]]; then for file in database/migrations/01[6-9]_proposed_*.sql apps/api/docs/derived-data-grants.sql; do "${SQL[@]}" matjari_live_test <"$file" >>"$LAB/schema.log"; done; fi
start_api() { # an empty working folder, so the API finds no .env
  (cd "$LAB/empty" && exec env -i PATH="$PATH" HOME="$HOME" PORT="$API_PORT" CORS_ORIGIN="http://127.0.0.1:$WEB_PORT" JWT_SECRET="$JWT" DB_SOCKET_PATH="$LAB/mysql.sock" \
    DB_NAME=matjari_live_test DB_USER=matjari_app DB_PASSWORD="$APP_PASSWORD" DB_MONITOR_USER=matjari_monitor DB_MONITOR_PASSWORD="$MONITOR_PASSWORD" \
    REDIS_URL="$LAB/redis.sock" node "$ROOT/apps/api/src/server.js" >>"$LAB/api.log" 2>&1) & API=$!; PIDS+=("$API")
  for _ in $(seq 60); do curl -sf -o /dev/null "http://127.0.0.1:$API_PORT/api/health" && return; sleep .25; done; echo 'The API did not start' >&2; exit 1
}
start_api
export API_URL="http://127.0.0.1:$API_PORT" WEB_URL="http://127.0.0.1:$WEB_PORT"
cd apps/web
(export VITE_API_URL="$API_URL" VITE_PRODUCT_SEARCH_ENABLED=0 VITE_MERCHANT_SIGNUP=1; exec node node_modules/vite/bin/vite.js build --outDir "$LAB/site" --emptyOutDir >"$LAB/build.log" 2>&1) & BUILD=$!
DB_SOCKET_PATH="$LAB/mysql.sock" DB_NAME=matjari_live_test node tests/live.fixture.mjs
wait "$BUILD"
kill "$API"; wait "$API" 2>/dev/null || true; start_api # sign-in attempts are limited per process
node node_modules/vite/bin/vite.js preview --outDir "$LAB/site" --host 127.0.0.1 --port "$WEB_PORT" --strictPort >"$LAB/web.log" 2>&1 & PIDS+=($!)
for _ in $(seq 40); do curl -sf -o /dev/null "$WEB_URL/" && break; sleep .25; done
status=0; LIVE_DISPOSABLE=yes node tests/live.browser.mjs || status=$?
grep -c 'command denied' "$LAB/api.log" >"$LAB/denied" || true; echo "Refused database statements: $(cat "$LAB/denied")"
if [[ "${KEEP:-}" = 1 ]]; then echo "Site: $WEB_URL (admin@, merchant@, customer@example.test, password $LIVE_PASSWORD). Ctrl+C stops it."; wait "${PIDS[0]}" || true; fi
exit "$status"
