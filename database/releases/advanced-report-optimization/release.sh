#!/usr/bin/env bash
# Checks, applies or rolls back proposal 020 (daily order totals). See DEPLOYMENT.md in this folder.
#   release.sh preflight              read only: server, prerequisites, rights, open transactions
#   release.sh status                 read only: which parts exist, whether the totals are in use, pending changes
#   release.sh apply --approved       runs every preflight check itself and stops at a blocking one, then applies 020
#   release.sh rollback --approved    removes 020, also after an interrupted apply or rollback; reports read orders again
# An object counts as part of 020 only by its name and its mark. If another object has one of the names, nothing is removed.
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
  [020_order_report_totals.sql]=7c7b3a8ac51144d88a55a97a5aa8db945c6067b9c0a0fe378274f02be8090e4e
  [020_rollback.sql]=cd7d17cf6faeea5d50b4a7ab9485aa320694d66203e69c84628455db4ae9ac0d
)
reviewed() { [[ "$(sha256sum <"$here/$1" | cut -d' ' -f1)" = "${sha[$1]}" ]]; }

mark='Matjari proposal 020'
expected="function order_totals_guard
table order_daily_totals
table order_total_changes
table order_totals_state
table product_daily_sales
trigger order_items_totals_delete
trigger order_items_totals_update
trigger orders_totals_delete
trigger orders_totals_insert
trigger orders_totals_update"
# Everything with a name of 020, and whether it is ours: tables and the function by their comment, triggers by their table and
# by writing to the tables of 020.
inspect() {
  local found; found="$(value "SELECT * FROM (
    SELECT IF(table_type='BASE TABLE' AND table_comment='$mark','ours','other') AS owner, 'table' AS kind, table_name AS name FROM information_schema.tables
      WHERE table_schema=DATABASE() AND table_name IN ('order_daily_totals','product_daily_sales','order_total_changes','order_totals_state')
    UNION ALL SELECT IF(event_object_table=IF(trigger_name LIKE 'order\\_items%','order_items','orders')
        AND action_statement REGEXP '^(INSERT INTO order_total_changes|UPDATE order_totals_state) ','ours','other'), 'trigger', trigger_name FROM information_schema.triggers
      WHERE trigger_schema=DATABASE() AND trigger_name IN ('orders_totals_insert','orders_totals_update','orders_totals_delete','order_items_totals_update','order_items_totals_delete')
    UNION ALL SELECT IF(routine_comment='$mark','ours','other'), 'function', routine_name FROM information_schema.routines
      WHERE routine_schema=DATABASE() AND routine_type='FUNCTION' AND routine_name='order_totals_guard') x ORDER BY kind, name")"
  ours="$(sed -n 's/^ours\t//p' <<<"$found" | tr '\t' ' ')"; other="$(sed -n 's/^other\t//p' <<<"$found" | tr '\t' ' ')"
  state=partial; [[ -n "$ours$other" ]] || state=absent
  [[ "$ours" != "$expected" || -n "$other" ]] || state=applied
}
line() { echo "${1//$'\n'/, }"; }
status() {
  echo "020: $state"; [[ -z "$ours" ]] || echo "parts of 020: $(line "$ours")"; [[ -z "$other" ]] || echo "NOT part of 020, but with one of its names: $(line "$other")"
  [[ "$state" != applied ]] || value "SELECT IF(COUNT(fingerprint)=0,'totals NOT in use: run derived-data.mjs rebuild --approved orders',
      IF(MAX(fingerprint)=order_totals_guard(),CONCAT('totals in use, last refresh ',MAX(refreshed_at)),'totals NOT in use: a trigger was dropped or created again. Run derived-data.mjs rebuild --approved orders')) FROM order_totals_state;
    SELECT CONCAT('pending changes: ',COUNT(*)) FROM order_total_changes"
}

bad=0; blocked() { echo "BLOCKING: $*"; bad=1; }
# Rights count only when they are given for every database or for this one.
rights() {
  local grants here_only right; grants="$(value 'SHOW GRANTS' | tr -d '\\')"
  here_only="$(grep -F -e ' ON *.* TO ' -e " ON \`$FINAL_DB_NAME\`.* TO " <<<"$grants" || true)"
  for right in "$@"; do grep -Eq "(GRANT|,) ?(ALL PRIVILEGES|$right)(,| ON)" <<<"$here_only" || blocked "this account has no $right right on $FINAL_DB_NAME"; done
  ! grep -q '^REVOKE' <<<"$grants" || blocked "this account has partial revokes, which this script does not evaluate"
}
writable() { [[ "$(value 'SELECT @@read_only OR @@super_read_only')" = 0 ]] || blocked "the server is read only. On a replica, 020 arrives by replication"; }
apply_checks() {
  local open
  [[ "$(value 'SELECT VERSION()')" = 8.0.46* ]] || blocked "tested on MySQL 8.0.46 only"
  writable
  [[ "$state" = absent ]] || blocked "020 is $state"
  [[ -z "$other" ]] || blocked "not part of 020, but with one of its names: $(line "$other")"
  local others; others="$(value "SELECT trigger_name FROM information_schema.triggers WHERE trigger_schema=DATABASE() AND event_object_table IN ('orders','order_items') AND trigger_name NOT IN ('orders_totals_insert','orders_totals_update','orders_totals_delete','order_items_totals_update','order_items_totals_delete')")"
  [[ -z "$others" ]] || blocked "other triggers on orders or order_items, not tested together with 020: $(line "$others")"
  [[ "$(value "SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='orders' AND index_name='ix_orders_store_report'")" = 7 ]] || blocked "ix_orders_store_report of the reduced 016 is missing: the first fill would be slow"
  [[ "$(value "SELECT COUNT(DISTINCT collation_name)=1 AND MAX(collation_name)=(SELECT default_collation_name FROM information_schema.schemata WHERE schema_name=DATABASE()) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name IN ('orders','order_items') AND column_name='currency'")" = 1 ]] || blocked "currency does not use the default collation, so 020 would group differently"
  [[ "$(value "SELECT @@binlog_format")" = ROW ]] || blocked "binlog_format is not ROW"
  if [[ "$(value 'SELECT @@log_bin AND NOT @@log_bin_trust_function_creators')" = 1 ]] && ! value 'SHOW GRANTS' | grep -q 'SUPER'; then blocked "with binary logging this account cannot create triggers (SUPER is missing)"; fi
  rights SELECT INSERT UPDATE DELETE CREATE DROP TRIGGER 'CREATE ROUTINE' 'ALTER ROUTINE' EXECUTE
  reviewed 020_order_report_totals.sql || blocked "020_order_report_totals.sql differs from the reviewed file"
  reviewed 020_rollback.sql || blocked "020_rollback.sql differs from the reviewed file"
  open="$(value 'SELECT COUNT(*) FROM information_schema.innodb_trx WHERE trx_mysql_thread_id<>CONNECTION_ID()' 2>/dev/null || echo unknown)"; [[ "$open" = 0 ]] || echo "NOTE: open transactions of others: $open. End them first, or CREATE TRIGGER gives up after 10 s."
}
run_file() {
  local t=$SECONDS
  # Creating or dropping a trigger waits for open transactions on its table, and new orders wait behind it. The timeout ends that wait.
  # The first statement fails if another apply or rollback is running.
  { echo "SET SESSION lock_wait_timeout = 10; DO IF(GET_LOCK('matjari_020_release',0)=1,0,(SELECT 1 UNION SELECT 2));"; cat "$here/$1"; } | db || { echo "FAILED after $((SECONDS - t)) s. The state now:" >&2; inspect; status >&2
    echo "Orders can be written in every such state. If it is partial, 'rollback --approved' removes the parts of 020." >&2; exit 1; }
  echo "done $1, $((SECONDS - t)) s"; inspect
}

inspect
case "$command" in
status) status ;;
preflight)
  value "SELECT CONCAT('server ',@@hostname,', MySQL ',VERSION(),', database ',DATABASE(),', account ',CURRENT_USER(),', server time ',NOW())"; status
  apply_checks; echo "NOT VISIBLE HERE: a tested backup and free disk space."
  [[ $bad = 0 ]] && echo "No blocking finding." || exit 1 ;;
apply)
  apply_checks; [[ $bad = 0 ]] || stop "see the blocking findings above"
  run_file 020_order_report_totals.sql; status; [[ "$state" = applied ]] ;;
rollback)
  # Without the TRIGGER right the triggers would be invisible, and dropping only their tables would stop every new order.
  writable; rights SELECT DROP TRIGGER 'ALTER ROUTINE'; reviewed 020_rollback.sql || blocked "020_rollback.sql differs from the reviewed file"
  [[ -z "$other" ]] || blocked "not part of 020, but with one of its names: $(line "$other"). Rename or examine it first"
  [[ $bad = 0 ]] || stop "see the blocking findings above"
  [[ "$state" != absent ]] || stop "020 is absent"
  run_file 020_rollback.sql; status; [[ "$state" = absent ]] ;;
esac
