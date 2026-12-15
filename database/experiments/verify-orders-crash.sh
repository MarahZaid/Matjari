#!/usr/bin/env bash

set -Eeuo pipefail

cd "$(git rev-parse --show-toplevel)"

LAB=$(mktemp -d /tmp/matjari-crash.XXXXXX)

DATA="$LAB/data"
SOCKET="$LAB/mysql.sock"
PID_FILE="$LAB/mysqld.pid"
ERROR_LOG="$LAB/mysql-error.log"

MYSQLD=$(command -v mysqld || echo /usr/sbin/mysqld)

SERVER_PID=""

mkdir -p "$DATA"
mkdir -p docs/db102/evidence

echo "Isolated lab directory: $LAB"

# Only terminate the process belonging to this lab.

owns_server() {
    [[ -n "$SERVER_PID" ]] &&
    kill -0 "$SERVER_PID" 2>/dev/null &&
    ps -p "$SERVER_PID" -o args= |
        grep -Fq -- "--datadir=$DATA"
}

cleanup() {
    if owns_server; then
        kill -TERM "$SERVER_PID"
        wait "$SERVER_PID" || true
    fi

    echo "Lab directory retained: $LAB"
}

trap cleanup EXIT

# Verify the source database.
# The existing server is used only to export schema.

SOURCE_PORT=$(sudo mysql \
    --protocol=SOCKET \
    --batch \
    --skip-column-names \
    -e "SELECT @@port")

[[ "$SOURCE_PORT" == "3308" ]]

echo "PASS: Local source server verified"

sudo mysqldump \
    --protocol=SOCKET \
    --no-data \
    --no-tablespaces \
    --set-gtid-purged=OFF \
    matjari_orders_test > "$LAB/schema.sql"

echo "PASS: Matjari schema exported"

# Initialize a separate MySQL data directory.

"$MYSQLD" \
    --no-defaults \
    --initialize-insecure \
    --datadir="$DATA" \
    --log-error="$ERROR_LOG"

CLIENT=(
    mysql
    --no-defaults
    --protocol=SOCKET
    --socket="$SOCKET"
    --user=root
    --skip-password
    --batch
    --raw
    --skip-column-names
    --unbuffered
)

query() {
    "${CLIENT[@]}" -e "$1"
}

start_server() {
    "$MYSQLD" \
        --no-defaults \
        --datadir="$DATA" \
        --socket="$SOCKET" \
        --pid-file="$PID_FILE" \
        --log-error="$ERROR_LOG" \
        --skip-networking \
        --mysqlx=OFF \
        --server-id=99001 \
        --log-bin="$LAB/binlog" \
        --innodb-buffer-pool-size=64M \
        --innodb-flush-log-at-trx-commit=1 \
        --sync-binlog=1 &

    SERVER_PID=$!

    for i in $(seq 1 300); do
        if query "SELECT 1" >/dev/null 2>&1; then

            [[ "$(query 'SELECT @@datadir')" == "$DATA/" ]]
            [[ "$(cat "$PID_FILE")" == "$SERVER_PID" ]]

            echo "PASS: Isolated MySQL server started"
            return
        fi

        if ! kill -0 "$SERVER_PID" 2>/dev/null; then
            tail -n 50 "$ERROR_LOG"
            return 1
        fi

        sleep 0.2
    done

    echo "MySQL startup failed"
    tail -n 50 "$ERROR_LOG"
    return 1
}

start_server

query "CREATE DATABASE matjari_crash_test;"

"${CLIENT[@]}" matjari_crash_test < "$LAB/schema.sql"

echo "PASS: Actual Matjari schema imported"

query "
SELECT
    VERSION(),
    @@datadir,
    @@socket,
    @@innodb_flush_log_at_trx_commit,
    @@sync_binlog,
    @@log_bin;
"

# Create disposable fixtures using Matjari tables.

query "
USE matjari_crash_test;

START TRANSACTION;

INSERT INTO tenants (name, slug)
VALUES ('Crash Test Tenant', 'crash-test-tenant');

SET @tenant = LAST_INSERT_ID();

INSERT INTO stores (
    tenant_id, name, slug, currency
)
VALUES (
    @tenant, 'Crash Test Store',
    'crash-test-store', 'USD'
);

SET @store = LAST_INSERT_ID();

INSERT INTO products (
    tenant_id, store_id, sku,
    name, price, currency
)
VALUES (
    @tenant, @store, 'CRASH-001',
    'Crash Test Product', 10.00, 'USD'
);

SET @product = LAST_INSERT_ID();

INSERT INTO inventory (
    product_id, tenant_id, store_id,
    quantity_on_hand, reserved_quantity
)
VALUES (
    @product, @tenant, @store, 100, 0
);

COMMIT;
"

echo "PASS: Initial inventory created (100 units)"

# Transaction A: committed stock deduction.

query "
USE matjari_crash_test;

START TRANSACTION;

UPDATE inventory
SET quantity_on_hand = quantity_on_hand - 3;

INSERT INTO inventory_movements (
    tenant_id,
    store_id,
    product_id,
    movement_type,
    quantity_delta,
    note
)
SELECT
    tenant_id,
    store_id,
    product_id,
    'sale',
    -3,
    'crash-committed'
FROM inventory;

COMMIT;
"

echo "PASS: Transaction A committed"

# Transaction B: modify stock but do not commit.

"${CLIENT[@]}" -e "
USE matjari_crash_test;

START TRANSACTION;

UPDATE inventory
SET quantity_on_hand = quantity_on_hand - 2;

INSERT INTO inventory_movements (
    tenant_id,
    store_id,
    product_id,
    movement_type,
    quantity_delta,
    note
)
SELECT
    tenant_id,
    store_id,
    product_id,
    'sale',
    -2,
    'crash-uncommitted'
FROM inventory;

SELECT 'UNCOMMITTED_READY';

SELECT SLEEP(600);
" > "$LAB/uncommitted.txt" 2>&1 &

CLIENT_PID=$!

for i in $(seq 1 100); do
    if grep -q 'UNCOMMITTED_READY' "$LAB/uncommitted.txt"; then
        break
    fi

    sleep 0.1
done

grep -q 'UNCOMMITTED_READY' "$LAB/uncommitted.txt"

echo "PASS: Transaction B is open and uncommitted"

BEFORE=$(query "
    SELECT quantity_on_hand
    FROM matjari_crash_test.inventory
")

[[ "$BEFORE" == "97" ]]

echo "Committed stock before crash: $BEFORE"

# Verify the exact private process before crashing it.

owns_server
[[ "$(cat "$PID_FILE")" == "$SERVER_PID" ]]
[[ "$(query 'SELECT @@datadir')" == "$DATA/" ]]

echo "Crashing ONLY isolated mysqld PID: $SERVER_PID"

kill -KILL "$SERVER_PID"

wait "$SERVER_PID" || true
SERVER_PID=""

wait "$CLIENT_PID" || true

echo "PASS: Simulated process crash"

# Remove stale runtime files belonging only to this lab.

rm -f "$SOCKET" "$SOCKET.lock" "$PID_FILE"

# Restart using the same data directory.

start_server

echo "Checking recovered database..."

STOCK=$(query "
    SELECT quantity_on_hand
    FROM matjari_crash_test.inventory
")

COMMITTED=$(query "
    SELECT COUNT(*)
    FROM matjari_crash_test.inventory_movements
    WHERE note = 'crash-committed'
")

UNCOMMITTED=$(query "
    SELECT COUNT(*)
    FROM matjari_crash_test.inventory_movements
    WHERE note = 'crash-uncommitted'
")

MOVEMENT_SUM=$(query "
    SELECT COALESCE(SUM(quantity_delta), 0)
    FROM matjari_crash_test.inventory_movements
")

echo "Recovered stock: $STOCK"
echo "Committed movements: $COMMITTED"
echo "Uncommitted movements: $UNCOMMITTED"
echo "Movement quantity sum: $MOVEMENT_SUM"

[[ "$STOCK" == "97" ]]
[[ "$COMMITTED" == "1" ]]
[[ "$UNCOMMITTED" == "0" ]]
[[ "$MOVEMENT_SUM" == "-3" ]]

echo "PASS: Committed transaction survived"
echo "PASS: Uncommitted transaction rolled back"
echo "PASS: Inventory and movement ledger consistent"

cp "$ERROR_LOG" \
    docs/db102/evidence/t04-crash-mysql.log

echo "ALL CRASH RECOVERY CHECKS PASSED"