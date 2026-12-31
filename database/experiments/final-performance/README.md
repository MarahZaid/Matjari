# Final performance validation

Measures the four time targets of the project on a **disposable** copy, through the real application:

| Target | Measured by |
|---|---|
| Store pages below 1 s | `api.mjs` (complete answers), `browser.mjs` (visible content) |
| Checkout below 1 s | `checkout.mjs`, `browser.mjs` (from the press to the confirmation) |
| Search below 2 s | `api.mjs`, `browser.mjs` |
| Dashboards below 2 s | `api.mjs` (three store sizes; 7, 30 and 90 days), `browser.mjs` |

**Status, 31 December 2026: the full-size run is complete.** The deployed configuration passed 94 of 102 cases ([report](../../../docs/db102/final/FULL-SCALE-PERFORMANCE.md)). The dashboards were then compared without and with Migration 020 ([evaluation](../../../docs/db102/final/evidence/full-scale-migration-020/README.md)). An overview of all performance results is in the [performance record](../../../docs/db102/final/PERFORMANCE.md).

## What counts as passed

A case passes only if all of this is true: no request failed, there were at least 20 samples, and the 95th percentile of the **complete answer** is below the target. A case also fails if

- an answer contradicts itself, or reports another number of orders than the original tables hold;
- the API sent a statement that [statements.mjs](statements.mjs) does not know, or did not send one that belongs to the report. Then the report has changed, and the list must be changed with it;
- one checkout differs from its cart in stock, stock movements, lines, amounts (in cents), payment or purchase event, or a repeated or simultaneous request sells twice.

The results keep SQL time, complete answer, database round trips and requests apart. They also name the source of each report: original tables, event totals (018) or order totals (020). The median is always given, the 95th percentile from 20 samples, the 99th from 100. Results are never overwritten. The exit code is 1 if a case did not pass.

## Which databases are accepted

`api.mjs`, `checkout.mjs` and `browser.mjs` write: visits, carts and orders. [target.mjs](target.mjs) therefore refuses everything except a server without network access, reached through its own Unix socket, whose database is called `matjari_…lab` or `matjari_…test`, and which an authorization file names by its `server_uuid`. The shared database and a restored original cannot pass. Do not weaken these checks; prepare the copy as below.

`../t01-t05/measure-readonly.mjs` is the other tool, for approved **read-only** measurements of single statements on the shared server.

## Try it on this computer

Needs `mysqld`; the browser part also needs Chrome and Playwright. Takes a few minutes and about 2 GB, and removes its server afterwards.

```bash
npm ci --prefix apps/api && npm ci --prefix apps/web
export MATJARI_DB102_LAB=/tmp/matjari-performance-lab PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs
OUT=$HOME/matjari-performance LAB="node database/experiments/final-performance/with-lab.mjs" DIR=database/experiments/final-performance
node --test $DIR/measurement.test.mjs                    # no database
node $DIR/check-measure-readonly.mjs                     # measure-readonly.mjs with old and new code, without and with 020
$LAB --instance=small -- node $DIR/api.mjs --label=small --out=$OUT
$LAB --instance=small -- node $DIR/checkout.mjs --label=small --out=$OUT
$LAB --instance=small -- node $DIR/browser.mjs --label=small --out=$OUT
```

`node database/experiments/t01-t05/load.mjs --orders=100000 --events=100000 --products=20000 --customers=10000` makes a larger dataset; use it with `--instance=golden`. `--with=018,020` applies these files to the private server first.

## Full-size run on a disposable copy

Only with the approval of the database owner, on a computer that serves nothing else, and never on the shared server or on the restored original. The computer needs room for a second copy of the data directory, and for its growth.

**1. Make the copy.** Stop the restored server first, or use a storage snapshot. Never copy the files of a running server.

```bash
COPY=/srv/matjari-final-lab                       # a new, empty folder with enough space
mkdir -m 700 "$COPY" && cp -a --reflink=auto /path/to/restored/data "$COPY/data"
rm "$COPY/data/auto.cnf"                          # the copy gets its own server_uuid
mysqld --no-defaults --datadir="$COPY/data" --socket="$COPY/mysql.sock" --pid-file="$COPY/mysql.pid" --log-error="$COPY/mysql.log" \
  --skip-networking --mysqlx=OFF --innodb-buffer-pool-size=1G --innodb-flush-log-at-trx-commit=2 --sync-binlog=1 --skip-replica-start &
SQL="mysql --no-defaults --protocol=SOCKET --socket=$COPY/mysql.sock -u root -p"
```

Use the program version of the original and the recorded settings of the shared server ([server state](../../../docs/db102/final/evidence/final-50m/before/server-state.json)).

**2. Give it a disposable name.** The tables move, their rows are not copied. This must happen before 020, because MySQL does not move tables that have triggers.

```bash
$SQL -e "SELECT @@server_uuid, @@skip_networking, @@datadir"          # a new UUID, 1, and the folder of the copy
$SQL -e "SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema='matjari_shared'"    # must be 0
$SQL -e "CREATE DATABASE matjari_final_lab"
$SQL -Ne "SELECT CONCAT('RENAME TABLE matjari_shared.', table_name, ' TO matjari_final_lab.', table_name, ';')
  FROM information_schema.tables WHERE table_schema='matjari_shared' AND table_type='BASE TABLE'" > "$COPY/rename.sql"
$SQL < "$COPY/rename.sql"
$SQL -e "SHUTDOWN"                                                     # then start it again with the command of step 1
$SQL -e "SELECT COUNT(*) AS foreign_keys, SUM(unique_constraint_schema<>constraint_schema) AS wrong FROM information_schema.referential_constraints WHERE constraint_schema='matjari_final_lab'"
```

Move one table per statement, and restart. A single `RENAME TABLE` for all tables left foreign keys in the memory of the server that still pointed to the old name, and orders then failed. `wrong` must be 0.

**3. The owner writes the authorization.** `originals` holds the `server_uuid` of the shared server and of the restored original. It is valid for at most 14 days.

```bash
cat > "$COPY/authorization.json" <<'JSON'
{ "approvedBy": "<name of the database owner>", "data": "copy", "database": "matjari_final_lab",
  "serverUuid": "<UUID of the copy>", "originals": ["<UUID of the shared server>", "<UUID of the restored original>"],
  "expires": "<date, for example 2027-01-10>" }
JSON
```

**4. Measure the deployed schema.** One line after the other; nothing else may run on the computer.

```bash
export PERF_DB_SOCKET=$COPY/mysql.sock PERF_DB_USER=root PERF_AUTHORIZATION=$COPY/authorization.json
read -rsp 'Password of the copy: ' PERF_DB_PASSWORD && export PERF_DB_PASSWORD
export PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs
DIR=database/experiments/final-performance OUT=docs/db102/final/evidence/final-performance
node $DIR/api.mjs      --label=deployed --out=$OUT --clients=1,4,8 --samples=100 --seconds=10
node $DIR/checkout.mjs --label=deployed --out=$OUT --clients=1,4,8 --samples=200 --seconds=10
node $DIR/browser.mjs  --label=deployed --out=$OUT --samples=30
```

**5. Optional: the same with 020.** Steps and rights: [deployment guide](../../releases/advanced-report-optimization/DEPLOYMENT.md). On the copy only:

```bash
export FINAL_DB_SOCKET=$PERF_DB_SOCKET FINAL_DB_USER=root FINAL_DB_PASSWORD=$PERF_DB_PASSWORD FINAL_DB_NAME=matjari_final_lab
R=database/releases/advanced-report-optimization/release.sh
$R preflight && $R apply --approved
DERIVED_DB_SOCKET=$PERF_DB_SOCKET DERIVED_DB_USER=root DERIVED_DB_PASSWORD=$PERF_DB_PASSWORD DERIVED_DB_NAME=matjari_final_lab \
  node apps/api/scripts/derived-data.mjs rebuild --approved orders
node $DIR/api.mjs      --label=with-020 --out=$OUT --clients=1,4,8 --samples=100 --seconds=10
node $DIR/checkout.mjs --label=with-020 --out=$OUT --clients=1,4,8 --samples=200 --seconds=10
node $DIR/browser.mjs  --label=with-020 --out=$OUT --samples=30
```

The files `api-with-020.json` must name `order totals (020)` in `plans`; otherwise the totals were not in use.

**6. Stop the copy:** `mysqladmin --no-defaults --socket=$COPY/mysql.sock -u root -p shutdown`. Delete the folder only after the results are committed.

## Limits

- API, database and measuring program share one computer, so network time is missing and eight clients compete with the server for the processor.
- There is no Redis and no Elasticsearch: every request checks the user in MySQL, and searches use MySQL.
- Reports are repeated, so the data they read is usually in memory. The first call of each case is not counted.
- `mobile` in the browser is Chrome with a phone screen and a processor slowed down four times, not a real phone.
