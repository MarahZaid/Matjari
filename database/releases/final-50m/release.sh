#!/usr/bin/env bash
# Applies the selected migrations (reduced 016, 017, 018) one at a time. See docs/db102/final/RELEASE-50M.md.
#   release.sh preflight                        read only: state, rights, space needed, blocking findings
#   release.sh status                           read only: which parts exist
#   release.sh apply 016|017|018 --approved     refuses anything unexpected, then runs exactly one file
#   release.sh rollback 016|017|018 --approved  018: only switches the totals off; dropping the tables needs Alaa
# Connection: FINAL_DB_HOST, _PORT, _USER, _PASSWORD, _NAME, _SERVER_PUBLIC_KEY_PATH (or FINAL_DB_SOCKET). Reads no .env.
# This script never applies the original 016 or 019, and never runs a file whose SHA-256 differs from the reviewed one.
set -Eeuo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; migrations="$here/../../migrations"
command="${1:-}"; part="${2:-}"; approval="${3:-}"
usage() { sed -n '2,6p' "${BASH_SOURCE[0]}" >&2; exit 2; }
stop() { echo "STOPPED, nothing was changed: $*" >&2; exit 1; }
case "$command" in preflight|status) [[ $# = 1 ]] || usage ;; apply|rollback) [[ $# = 3 && "$part" =~ ^01[678]$ ]] || usage; [[ "$approval" = --approved ]] || { echo "Alaa must approve this step. Add --approved afterwards." >&2; exit 2; } ;; *) usage ;; esac

: "${FINAL_DB_USER:?Set FINAL_DB_USER}" "${FINAL_DB_NAME:?Set FINAL_DB_NAME}"
client=(mysql --no-defaults --default-character-set=utf8mb4 --batch --user="$FINAL_DB_USER")
if [[ -n "${FINAL_DB_SOCKET:-}" ]]; then client+=(--protocol=SOCKET --socket="$FINAL_DB_SOCKET")
else
  : "${FINAL_DB_HOST:?Set FINAL_DB_HOST}"; client+=(--protocol=TCP --host="$FINAL_DB_HOST" --port="${FINAL_DB_PORT:-3306}")
  [[ -z "${FINAL_DB_SERVER_PUBLIC_KEY_PATH:-}" ]] || client+=(--server-public-key-path="$FINAL_DB_SERVER_PUBLIC_KEY_PATH")
fi
db() { MYSQL_PWD="${FINAL_DB_PASSWORD:-}" "${client[@]}" "$FINAL_DB_NAME" "$@"; }
value() { db --skip-column-names -e "$1"; }

declare -A sha=(
  [016_reduced_orders_report_indexes.sql]=a0ea45496bb3eb6d8419134b6516a29c747a4c28ef5d8af4c5178fdc68209e8a
  [016_reduced_rollback.sql]=1f426c7ea7d4c8de64b48f991efcf60ab6dbf249ae95fcff8437f52552482ec7
  [017_rollback.sql]=e832cc38362110ec31c9ed2d3bbe29a4ebeb073a80393ca5c7bd3160dac806eb
  [017_proposed_users_role_lock_index.sql]=3f0fd9e5af366b3a46aa48a4e06da17e869c9dfd7fba5787e0988d0d37c96420
  [018_proposed_event_daily_counts.sql]=9135a83c96c81a609d9653681f777dd3ea6eb872d3a57f5942f669907989e116
)
run_file() {
  local file="$1" name; name="$(basename "$1")"
  [[ "$(sha256sum <"$file" | cut -d' ' -f1)" = "${sha[$name]}" ]] || stop "$name differs from the reviewed file"
  echo "$(date '+%F %T') start $name"; local t=$SECONDS
  # The timeout keeps a waiting ALTER from blocking everybody behind it. It applies again when the build ends.
  if { echo 'SET SESSION lock_wait_timeout = 10;'; cat "$file"; } | db; then echo "$(date '+%F %T') done $name, $((SECONDS - t)) s on this computer"
  else echo "FAILED after $((SECONDS - t)) s. Run 'release.sh status' before anything else: if the connection was lost, the server may still be building." >&2; exit 1; fi
}

indexes="$(value "SELECT CONCAT(table_name,'.',index_name,'(',GROUP_CONCAT(column_name ORDER BY seq_in_index),')') FROM information_schema.statistics WHERE table_schema=DATABASE() GROUP BY table_name,index_name")"
tables="$(value "SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE()")"
has() { grep -qxF -- "$1" <<<"$indexes"; }
named() { grep -qF -- ".$1(" <<<"$indexes"; }
table() { grep -qx -- "$1" <<<"$tables"; }
old='orders.ix_orders_store_time(tenant_id,store_id,placed_at)'
placed='orders.ix_orders_placed_report(placed_at,status,currency,total_amount)'
report='orders.ix_orders_store_report(tenant_id,store_id,placed_at,status,payment_status,currency,total_amount)'
role='users.ix_users_platform_role(platform_role,id)'
original=(); for i in ix_products_active_newest ix_products_active_price ix_orders_store_status ix_events_time_type; do if named "$i"; then original+=("$i"); fi; done
s016=partial; if has "$placed" && has "$report" && ! named ix_orders_store_time; then s016=applied; elif has "$old" && ! named ix_orders_placed_report && ! named ix_orders_store_report; then s016=absent; fi
s017=partial; if has "$role"; then s017=applied; elif ! named ix_users_platform_role; then s017=absent; fi
s018=partial; if table event_daily_counts && table event_rollup_state; then s018=applied; elif ! table event_daily_counts && ! table event_rollup_state; then s018=absent; fi
s019=absent; if table search_words || table search_word_products || table search_word_state || named ix_products_updated; then s019=present; fi
status() { echo "reduced 016: $s016"; echo "017: $s017"; echo "018: $s018"; echo "019 (deferred): $s019"; echo "indexes that only the ORIGINAL 016 creates: ${original[*]:-none}"; }

case "$command" in
status) status ;;
preflight)
  bad=0; blocked() { echo "BLOCKING: $*"; bad=1; }
  value "SELECT CONCAT('server ',@@hostname,', MySQL ',VERSION(),', database ',DATABASE(),', account ',CURRENT_USER(),', server time ',NOW())"
  status
  [[ "$FINAL_DB_NAME" = matjari_shared ]] || blocked "the database is not matjari_shared"
  [[ "$(value 'SELECT VERSION()')" = 8.0.46* ]] || blocked "tested on MySQL 8.0.46 only"
  [[ ${#original[@]} = 0 ]] || blocked "the original 016 was applied, completely or partly"
  [[ "$s016$s017$s018" != *partial* ]] || blocked "a part exists only in part or with another definition"
  has 'orders.uq_orders_scope_id(tenant_id,store_id,id)' || blocked "uq_orders_scope_id is missing"
  [[ "$(value "SELECT COUNT(DISTINCT collation_name)=1 AND MAX(collation_name)=(SELECT default_collation_name FROM information_schema.schemata WHERE schema_name=DATABASE()) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='events' AND column_name='event_type'")" = 1 ]] || blocked "events.event_type does not use the default collation of the database, so 018 would group differently"
  grants="$(value 'SHOW GRANTS')"; for right in SELECT INSERT UPDATE DELETE CREATE ALTER INDEX; do grep -Eq "(GRANT|,) ?(ALL PRIVILEGES|$right)(,| ON)" <<<"$grants" || blocked "this account has no $right right"; done
  value 'SELECT COUNT(*) FROM performance_schema.prepared_statements_instances WHERE OWNER_THREAD_ID = PS_CURRENT_THREAD_ID()' >/dev/null 2>&1 || echo "NOTE: T01 cannot be repeated: no SELECT on performance_schema.prepared_statements_instances"
  db --table -e "SELECT @@tmpdir, @@innodb_tmpdir, @@innodb_ddl_buffer_size, @@innodb_online_alter_log_max_size, @@innodb_buffer_pool_size;
    SELECT table_name, table_rows, ROUND(data_length/1e9,2) AS data_gb, ROUND(index_length/1e9,2) AS index_gb FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('orders','events','users');
    SELECT NOW() AS server_time, MAX(event_time) AS newest_event, DATE(NOW(3) - INTERVAL 25 HOUR) AS refresh_would_store_through FROM events;
    SELECT id, command, time, state, LEFT(info,60) AS statement FROM information_schema.processlist WHERE id<>CONNECTION_ID();" 2>/dev/null
  echo "NOT VISIBLE HERE, Alaa must confirm: a tested backup, free space on the data and tmpdir drives, no long open transaction, no bulk loader."
  [[ $bad = 0 ]] && echo "No blocking finding." || exit 1 ;;
apply)
  [[ ${#original[@]} = 0 ]] || stop "indexes of the original 016 exist: ${original[*]}"
  state="s$part"; [[ "${!state}" = absent ]] || stop "$part is ${!state}"
  case "$part" in 016) run_file "$here/016_reduced_orders_report_indexes.sql" ;; 017) run_file "$migrations/017_proposed_users_role_lock_index.sql" ;; 018) run_file "$migrations/018_proposed_event_daily_counts.sql" ;; esac
  exec "${BASH_SOURCE[0]}" status ;;
rollback)
  state="s$part"; [[ "${!state}" = applied ]] || stop "$part is ${!state}"
  case "$part" in 016) run_file "$here/016_reduced_rollback.sql" ;; 017) run_file "$here/017_rollback.sql" ;;
    018) db -e 'DELETE FROM event_rollup_state'; echo "The daily totals are switched off; the API counts from events. 'derived-data.mjs refresh' switches them on again. To remove the tables, Alaa runs 018_rollback_dba.sql." ;; esac
  exec "${BASH_SOURCE[0]}" status ;;
esac
