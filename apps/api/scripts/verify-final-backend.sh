#!/usr/bin/env bash
# Disposable MySQL + Redis lab. No existing MySQL instance, .env, TCP endpoints or shared credentials are used.
# WITH_PROPOSALS=1 also applies the proposed migrations 016-019 and their read rights, to test the API with them.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
for cmd in mysqld mysql mysqladmin redis-server redis-cli node; do
  command -v "$cmd" >/dev/null || { echo "Missing required local command: $cmd" >&2; exit 1; }
done
[[ "$(id -u)" != 0 ]] || { echo "Run this lab as your normal Ubuntu user, not root." >&2; exit 1; }
LAB="$(mktemp -d /tmp/matjari-final.XXXXXX)"
chmod 700 "$LAB"
DATA="$LAB/data"; mkdir "$DATA"
MYSQL_SOCKET="$LAB/mysql.sock"; REDIS_SOCKET="$LAB/redis.sock"
MYSQL_PID=""; REDIS_PID=""
cleanup() {
  if [[ -n "$REDIS_PID" ]] && kill -0 "$REDIS_PID" 2>/dev/null; then kill -TERM "$REDIS_PID"; wait "$REDIS_PID" || true; fi
  if [[ -n "$MYSQL_PID" ]] && kill -0 "$MYSQL_PID" 2>/dev/null; then kill -TERM "$MYSQL_PID"; wait "$MYSQL_PID" || true; fi
  echo "Disposable lab retained for examination: $LAB"
}
trap cleanup EXIT
echo "Initializing private local lab: $LAB"
mysqld --no-defaults --initialize-insecure --datadir="$DATA" --log-error="$LAB/mysql.log"
mysqld --no-defaults --datadir="$DATA" --socket="$MYSQL_SOCKET" --pid-file="$LAB/mysql.pid" \
  --skip-networking --mysqlx=OFF --innodb-buffer-pool-size=64M --log-error="$LAB/mysql.log" --innodb-flush-log-at-trx-commit=1 &
MYSQL_PID=$!
redis-server --port 0 --unixsocket "$REDIS_SOCKET" --unixsocketperm 700 --dir "$LAB" --save "" --appendonly no > "$LAB/redis.log" 2>&1 &
REDIS_PID=$!
CLIENT=(mysql --no-defaults --protocol=SOCKET --socket="$MYSQL_SOCKET" --user=root --skip-password --batch)
for _ in $(seq 1 120); do
  kill -0 "$MYSQL_PID" 2>/dev/null || { echo "Private MySQL exited; inspect $LAB/mysql.log" >&2; exit 1; }
  if mysqladmin --no-defaults --protocol=SOCKET --socket="$MYSQL_SOCKET" --user=root --skip-password ping --silent >/dev/null 2>&1; then break; fi
  sleep 1
done
TARGET="$("${CLIENT[@]}" --skip-column-names -e "SELECT CONCAT(@@skip_networking, '|', @@datadir)")"
[[ "$TARGET" = "1|$DATA/" ]] || { echo "Unexpected MySQL identity, refusing writes." >&2; exit 1; }
[[ "$(redis-cli -s "$REDIS_SOCKET" ping)" = PONG ]] || { echo "Private Redis not ready" >&2; exit 1; }
SCHEMA=matjari_final_backend_test
sed 's/matjari_shared/matjari_final_backend_test/g' database/migrations/001_create_matjari.sql | "${CLIENT[@]}" > "$LAB/schema.log"
for migration in database/migrations/0{02,03,04,05,06,07,08,09,10,11}_*.sql; do
  "${CLIENT[@]}" "$SCHEMA" < "$migration" >> "$LAB/schema.log"
done
if [[ "${WITH_PROPOSALS:-}" = 1 ]]; then for migration in database/migrations/01[6-9]_proposed_*.sql; do "${CLIENT[@]}" "$SCHEMA" < "$migration" >> "$LAB/schema.log"; done; fi
# Ignore any existing shared DB/Redis environment variables.
env -i PATH="$PATH" HOME="$HOME" MATJARI_FINAL_LAB="$LAB" node apps/api/scripts/verify-final-backend.mjs
