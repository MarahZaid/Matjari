#!/usr/bin/env bash
# Runs every T01, T02, T04 and T05 experiment on the private lab and rewrites docs/db102/final/evidence.
# usage: database/experiments/t01-t05/run-all.sh [load options, for example --orders=1000000 --events=6000000]
# BEFORE is the API code before the T02/T05 changes. Nothing here connects to a shared database.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
BEFORE="${BEFORE:-5e379d2}"
NEW=016_proposed_t02_workload_indexes.sql,017_proposed_users_role_lock_index.sql,018_proposed_event_daily_counts.sql,019_proposed_product_search_words.sql
LAB="${MATJARI_DB102_LAB:-/tmp/matjari-db102-lab}"
# Exit code 75 means that the CPU overheated and the result was thrown away: wait, then measure again.
timed() {
  local code try
  for try in 1 2 3 4 5; do
    code=0; echo "== $(date +%T) $* (attempt $try)"; node "$@" || code=$?
    [[ $code = 75 ]] || return "$code"
    sleep 60
  done
  echo "The CPU stayed too hot for: $*" >&2; return 75
}
if [[ $# -gt 0 || ! -f "$LAB/golden/READY" ]]; then echo "== $(date +%T) load"; node load.mjs "$@"; fi
# Timed experiments run one after another, so that they do not disturb each other.
timed indexes.mjs --commit="$BEFORE"
timed concurrent.mjs --commit="$BEFORE"
timed tradeoffs.mjs --commit="$BEFORE"
timed checkout-cost.mjs --commit="$BEFORE"
timed rank.mjs before --commit="$BEFORE"
timed rank.mjs before-repeat --commit="$BEFORE"
timed rank.mjs after --migrations="$NEW" --derived=yes
timed rehearse-final.mjs
timed t05.mjs mixed --commit="$BEFORE"
timed t05.mjs mixed
timed t05.mjs deadlocks
# Pass/fail experiments do not depend on timing.
echo "== $(date +%T) pass/fail experiments"
status=0; pids=()
for job in "t05.mjs races" "t04.mjs acid" "t04.mjs crash"; do node $job & pids+=($!); done
# The earlier code is expected to fail one race (suspending a store during a checkout), so its exit code is not counted.
node t05.mjs races --commit="$BEFORE" || true
for pid in "${pids[@]}"; do wait "$pid" || status=1; done
pids=(); for job in rollup.mjs search.mjs; do node $job & pids+=($!); done
for pid in "${pids[@]}"; do wait "$pid" || status=1; done
echo "== $(date +%T) finished, exit code $status"
exit "$status"
