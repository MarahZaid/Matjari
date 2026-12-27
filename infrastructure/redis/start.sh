#!/usr/bin/env bash
# Starts (or restarts) the private Redis for the Matjari API. The data survives in a named volume.
# The password is created once in a private file. Nothing secret is printed.
#   infrastructure/redis/start.sh          start, or start again after a reboot
#   infrastructure/redis/start.sh url      print the SHARED_REDIS_URL value (secret: use it in $(...) only)
set -Eeuo pipefail
umask 077
NAME="${MATJARI_REDIS_NAME:-matjari-redis}"
PORT="${MATJARI_REDIS_PORT:-6379}"
PRIVATE="${MATJARI_REDIS_DIR:-$HOME/.config/matjari-redis}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AUTH="$PRIVATE/auth.conf"
if [[ "${1:-}" = url ]]; then
  read -r _ password <"$AUTH"; printf 'redis://:%s@127.0.0.1:%s\n' "$password" "$PORT"; exit
fi
mkdir -p "$PRIVATE"
[[ -s "$AUTH" ]] || printf 'requirepass %s\n' "$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')" >"$AUTH"
if podman container exists "$NAME"; then
  podman start "$NAME" >/dev/null
else
  # The files are copied to a private folder, so the SELinux label is not put on the repository.
  cp "$HERE/redis.conf" "$PRIVATE/redis.conf"
  podman run -d --name "$NAME" --restart unless-stopped --publish "127.0.0.1:$PORT:6379" \
    --userns keep-id:uid=999,gid=999 --user 999:999 --cap-drop all --security-opt no-new-privileges --read-only \
    --volume "$NAME-data:/data:U" --volume "$PRIVATE:/etc/matjari:ro,Z" \
    docker.io/library/redis:7.4 redis-server /etc/matjari/redis.conf >/dev/null
fi
for _ in $(seq 50); do
  # The password goes in through standard input, so it is not visible in the process list.
  if { printf 'AUTH '; sed 's/^requirepass //' "$AUTH"; echo PING; } | podman exec -i "$NAME" redis-cli 2>/dev/null | grep -q PONG; then
    echo "Redis '$NAME' is ready on 127.0.0.1:$PORT"; exit
  fi
  sleep .2
done
echo "Redis '$NAME' did not answer. See: podman logs $NAME" >&2; exit 1
