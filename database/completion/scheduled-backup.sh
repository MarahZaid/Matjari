#!/bin/bash

set -euo pipefail
umask 077

BASE="/var/backups/matjari"
SOCKET="/var/run/mysqld/mysqld.sock"

MYSQL=(mysql --no-defaults --protocol=SOCKET --socket="$SOCKET" -u root)

exec 9>"$BASE/.backup.lock"

if ! flock -n 9; then
    echo "Backup already running"
    exit 1
fi

IDENTITY=$("${MYSQL[@]}" -N -e "
SELECT CONCAT(@@hostname,'|',@@port,'|',@@datadir);
")

if [[ "$IDENTITY" != "alaadere|3306|/var/lib/mysql/" ]]; then
    echo "ERROR: Unexpected source database instance"
    exit 1
fi

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
STAGE=$(mktemp -d "$BASE/.partial-XXXXXXXX")
DEST="$BASE/daily-$STAMP"

START=$(date +%s)

cleanup() {
    if [[ -n "$STAGE" && -d "$STAGE" ]]; then
        rm -rf -- "$STAGE"
    fi
}

trap cleanup EXIT

echo "BACKUP STARTED: $(date -Is)"
echo "SOURCE VERIFIED: $IDENTITY"

mysqldump --no-defaults \
    --protocol=SOCKET \
    --socket="$SOCKET" \
    -u root \
    --single-transaction \
    --quick \
    --no-tablespaces \
    --set-gtid-purged=OFF \
    --source-data=2 \
    --routines \
    --events \
    --triggers \
    --databases matjari_shared \
    | gzip -1 > "$STAGE/matjari_shared.sql.gz"

gzip -t "$STAGE/matjari_shared.sql.gz"

(
    cd "$STAGE"
    sha256sum matjari_shared.sql.gz > SHA256SUMS
    sha256sum -c SHA256SUMS
)

mv -T "$STAGE" "$DEST"
STAGE=""

echo "BACKUP VERIFIED"
ls -lh "$DEST"
cat "$DEST/SHA256SUMS"

# Retention: remove only expired scheduled backup directories.
# Existing manual backups are stored separately and are untouched.
find "$BASE" -mindepth 1 -maxdepth 1 \
    -type d \
    -name 'daily-20??????T??????Z' \
    -mmin +10080 \
    -print \
    -exec rm -rf -- {} +

echo "BACKUP DURATION: $(($(date +%s)-START)) seconds"
echo "BACKUP COMPLETED: $(date -Is)"
