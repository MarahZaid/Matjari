#!/usr/bin/env bash
# Checks, applies or rolls back proposal 020 (daily order totals). See DEPLOYMENT.md in this folder.
#   release.sh preflight              read only: server, prerequisites, rights, open transactions
#   release.sh status                 read only: which parts exist, pending changes, age of the last refresh
#   release.sh apply --approved       refuses anything unexpected, then runs 020_order_report_totals.sql
#   release.sh rollback --approved    removes the triggers and tables; reports read orders again
# Connection: FINAL_DB_HOST, _PORT, _USER, _PASSWORD, _NAME, _SERVER_PUBLIC_KEY_PATH (or FINAL_DB_SOCKET). Reads no .env.
# FINAL_DB_USER must be an administrator: the account becomes the DEFINER of the triggers.
set -Eeuo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; command="${1:-}"
case "$command $#" in "preflight 1"|"status 1") ;; "apply 2"|"rollback 2") [[ "$2" = --approved ]] || { echo "The database owner must approve this step. Add --approved afterwards." >&2; exit 2; } ;; *) sed -n '2,8p' "$0" >&2; exit 2 ;; esac
stop() { echo "STOPPED, nothing was changed: $*" >&2; exit 1; }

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
  [020_order_report_totals.sql]=5abeaa2a01277162bd965fce0502f6b8c04703a49a09cea047c31621d981b59c
  [020_rollback.sql]=16d981b61b62cbb3a2ec2839f1b2884f0e8045a46a285446ab3fd6c10b820332
)
run_file() {
  [[ "$(sha256sum <"$here/$1" | cut -d' ' -f1)" = "${sha[$1]}" ]] || stop "$1 differs from the reviewed file"
  local t=$SECONDS
  # CREATE TRIGGER waits for open transactions on orders, and new orders wait behind it. The timeout ends that wait.
  { echo 'SET SESSION lock_wait_timeout = 10;'; cat "$here/$1"; } | db || { echo "FAILED after $((SECONDS - t)) s. Run 'release.sh status': some objects may exist. 'rollback --approved' removes them." >&2; exit 1; }
  echo "done $1, $((SECONDS - t)) s"
}

tables="$(value "SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('order_daily_totals','product_daily_sales','order_total_changes','order_totals_state') ORDER BY 1")"
triggers="$(value "SELECT trigger_name FROM information_schema.triggers WHERE trigger_schema=DATABASE() AND event_object_table='orders' ORDER BY 1")"
count() { grep -c . <<<"$1" || true; }
state=partial
[[ "$(count "$tables")" = 4 && "$triggers" = $'orders_totals_delete\norders_totals_insert\norders_totals_update' ]] && state=applied
[[ -z "$tables" && -z "$triggers" ]] && state=absent
status() {
  echo "020: $state"; echo "tables: ${tables//$'\n'/ }"; echo "triggers on orders: ${triggers//$'\n'/ }"
  [[ "$state" != applied ]] || value "SELECT IF(COUNT(*)=1,CONCAT('totals in use, last refresh ',MAX(refreshed_at)),'totals NOT in use: run derived-data.mjs refresh --approved orders') FROM order_totals_state;
    SELECT CONCAT('pending changes: ',COUNT(*)) FROM order_total_changes"
}

case "$command" in
status) status ;;
preflight)
  bad=0; blocked() { echo "BLOCKING: $*"; bad=1; }
  value "SELECT CONCAT('server ',@@hostname,', MySQL ',VERSION(),', database ',DATABASE(),', account ',CURRENT_USER(),', server time ',NOW())"; status
  [[ "$(value 'SELECT VERSION()')" = 8.0.46* ]] || blocked "tested on MySQL 8.0.46 only"
  [[ "$state" = absent ]] || blocked "020 is $state"
  [[ "$(value "SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='orders' AND index_name='ix_orders_store_report'")" = 7 ]] || blocked "ix_orders_store_report of the reduced 016 is missing: the first fill would be slow"
  [[ "$(value "SELECT COUNT(DISTINCT collation_name)=1 AND MAX(collation_name)=(SELECT default_collation_name FROM information_schema.schemata WHERE schema_name=DATABASE()) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name IN ('orders','order_items') AND column_name='currency'")" = 1 ]] || blocked "currency does not use the default collation, so 020 would group differently"
  [[ "$(value "SELECT @@binlog_format")" = ROW ]] || blocked "binlog_format is not ROW"
  grants="$(value 'SHOW GRANTS')"
  if [[ "$(value 'SELECT @@log_bin AND NOT @@log_bin_trust_function_creators')" = 1 ]] && ! grep -q 'SUPER' <<<"$grants"; then blocked "with binary logging this account cannot create triggers (SUPER is missing)"; fi
  for right in CREATE DROP TRIGGER INSERT DELETE; do grep -Eq "(GRANT|,) ?(ALL PRIVILEGES|$right)(,| ON)" <<<"$grants" || blocked "this account has no $right right"; done
  open="$(value 'SELECT COUNT(*) FROM information_schema.innodb_trx WHERE trx_mysql_thread_id<>CONNECTION_ID()' 2>/dev/null || echo unknown)"; [[ "$open" = 0 ]] || echo "NOTE: open transactions of others: $open. End them first, or CREATE TRIGGER gives up after 10 s."
  echo "NOT VISIBLE HERE: a tested backup and free disk space."
  [[ $bad = 0 ]] && echo "No blocking finding." || exit 1 ;;
apply) [[ "$state" = absent ]] || stop "020 is $state"; run_file 020_order_report_totals.sql; exec "$0" status ;;
rollback)
  [[ "$state" != absent ]] || stop "020 is absent"
  if [[ "$state" = applied ]]; then run_file 020_rollback.sql
  else # An interrupted apply: the triggers must go before the tables they write to.
    for t in orders_totals_insert orders_totals_update orders_totals_delete; do value "DROP TRIGGER IF EXISTS $t"; done
    value 'DROP TABLE IF EXISTS order_totals_state, order_total_changes, order_daily_totals, product_daily_sales'
  fi
  exec "$0" status ;;
esac
