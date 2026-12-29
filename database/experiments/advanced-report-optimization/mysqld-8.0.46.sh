#!/usr/bin/env bash
# Runs mysqld 8.0.46 (the shared server's version) from the official image, on a data directory of the lab.
# Takes the arguments of mysqld. The container has no network and is removed when the server stops.
# Root inside this rootless container is the calling user outside, so every file stays owned by that user.
set -euo pipefail
: "${MATJARI_DB102_LAB:?}"
[[ -f "$MATJARI_DB102_LAB/LAB" ]] || { echo "Not a lab directory: $MATJARI_DB102_LAB" >&2; exit 1; }
exec podman run --rm --name "matjari-aro-$$" --network none --security-opt label=disable --pids-limit=-1 --stop-timeout 300 \
  --volume "$MATJARI_DB102_LAB:$MATJARI_DB102_LAB" --workdir "$MATJARI_DB102_LAB" \
  --entrypoint mysqld docker.io/library/mysql:8.0.46 "$@" --user=root "--tmpdir=$MATJARI_DB102_LAB/tmp"
