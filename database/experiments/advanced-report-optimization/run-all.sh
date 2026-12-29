#!/usr/bin/env bash
# Repeats every experiment. Needs podman, node, python3, about 8 GB of disk and 4 GB of memory. Never run two timed parts at once.
#   MATJARI_DB102_LAB=<new directory on a disk with space> database/experiments/advanced-report-optimization/run-all.sh [part ...]
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
parts=("$@"); [[ $# -gt 0 ]] || parts=(load correctness safety guard-cost alternatives endpoints strategies refresh statements api mixed indexes)
for part in "${parts[@]}"; do
  case "$part" in
    statements|api|mixed) command=(node writes.mjs --part="$part") ;;
    indexes) command=(node writes.mjs --part=statements --arms=B,noplaced,nostore,triggers) ;;
    *) command=(node "$part.mjs") ;;
  esac
  echo "=== $part $(date +%T)"; "${command[@]}" || echo "FAILED: $part"
done
echo "=== finished $(date +%T)"
