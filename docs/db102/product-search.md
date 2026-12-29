# P8 product search and transactional outbox

> This page records the local work of 11 December. The current shared setup, with a read-only sync, MySQL fallback and
> dashboards, is described in [bonus/README.md](bonus/README.md). Where the two differ, for example the 503 answer during an
> outage, the newer page applies.

P8.2/P8.3 implement local-only ranked search, an InnoDB outbox and a separate
Elasticsearch worker. P8.4 has verified local Elasticsearch startup and
migration 009 and isolated live integration. P8.5 initialized the normal local
index and verified API and worker integration. P8.6 records operator-performed
browser verification and authenticated local Kibana monitoring. P8 is closed
for this local scope. The existing MySQL catalogue remains available.
No performance gains or live delivery results have been measured.

## Local Elasticsearch and optional Kibana

Elasticsearch, Kibana, and the Node.js client are pinned to 9.6.0. Node
22.21.0 meets the client requirement. Compose V5.3.1 and Docker CLI 29.7.2
were visible, but the execution shell could not access the daemon socket.
The accessible WSL listener view showed 3306, 5000, and 5173 and did not
show 9200/5601. Verify Windows and the Docker engine before publishing.
This WSL shell reported `vm.max_map_count=262144`. Verify the Docker engine
host's effective setting against Elastic's recommendation of 1048576 before
starting. Changing the host kernel configuration is an operator decision.

From the repository root after approval, verify your exact daemon and project.
The Compose project is `matjari-search-local` with project-private volume and
network names. Stop if an unrelated stack already uses that project name.

```bash
cd /home/hiba/git/Matjari
docker version
docker compose version
docker ps -a --filter label=com.docker.compose.project=matjari-search-local
ss -ltn | grep -E ':(9200|5601)[[:space:]]' || true
```

Create a new private operator directory outside the repository. Use a local
CA and a certificate valid for both `localhost` and the Compose service.
The Compose services must be able to read their mounted files as local
container UID 1000. Keep the CA key private and outside the mounted TLS
subdirectory.

```bash
set +x
umask 077
export MATJARI_SEARCH_CONFIG_DIR="$(mktemp -d "$HOME/matjari-search.XXXXXXXX")"
mkdir "$MATJARI_SEARCH_CONFIG_DIR/tls"
(
  cd "$MATJARI_SEARCH_CONFIG_DIR" || exit 1
  openssl req -x509 -newkey rsa:3072 -nodes -days 30 -sha256 \
    -subj '/CN=Matjari local search CA' -keyout ca.key -out tls/ca.crt
  openssl req -new -newkey rsa:2048 -nodes -subj '/CN=localhost' \
    -keyout tls/search.key -out search.csr
  printf 'subjectAltName=DNS:localhost,DNS:elasticsearch,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' > search.ext
  openssl x509 -req -in search.csr -CA tls/ca.crt -CAkey ca.key \
    -CAcreateserial -out tls/search.crt -days 30 -sha256 -extfile search.ext
  IFS= read -r -s -p 'New local Elasticsearch bootstrap password: ' p8_password || exit 1
  printf '\n' >&2
  test -n "$p8_password" || exit 1
  printf '%s' "$p8_password" > elastic-password
)
docker compose -f infrastructure/search/compose.yaml config --quiet
docker compose -f infrastructure/search/compose.yaml pull elasticsearch
docker compose -f infrastructure/search/compose.yaml up -d --wait elasticsearch
curl --fail --silent --show-error --cacert "$MATJARI_SEARCH_CONFIG_DIR/tls/ca.crt" \
  --user elastic https://localhost:9200/_cluster/health
```

The Elasticsearch health check confirms that TLS responds and anonymous
requests are rejected. The authenticated cluster check is separate. Existing
volumes retain their users and credentials. Keep the matching private
configuration directory for that volume. Issue separate, least-privilege
read, worker, and maintenance API keys. Grant the read key `read` on
`matjari-products-read` and its exact active concrete index. Elasticsearch
resolves a point in time to that concrete index when authorizing the search.
Rotate the key at alias cutover and restart relevance pagination. The worker
needs cluster monitor for its identity
check and index write on `matjari-products-write`. Maintenance needs read,
write and index management on `matjari-products-*`. For P8.4, use an
operator key restricted to the separate `matjari-p84-*` index prefix with
the necessary management and data privileges and cluster monitor. Revoke
temporary keys when finished.

To start Kibana, create an `elastic/kibana` service token privately and
start its profile. Do not log the token response. Trust the local CA in the
operator's browser using the approved local browser procedure before opening
`https://localhost:5601`.

```bash
set -o pipefail
curl --fail --silent --show-error --cacert "$MATJARI_SEARCH_CONFIG_DIR/tls/ca.crt" \
  --user elastic -X POST https://localhost:9200/_security/service/elastic/kibana/credential/token/matjari-local \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"]["value"],end="")' \
  > "$MATJARI_SEARCH_CONFIG_DIR/kibana-token"
test -s "$MATJARI_SEARCH_CONFIG_DIR/kibana-token" &&
docker compose -f infrastructure/search/compose.yaml --profile kibana pull kibana &&
docker compose -f infrastructure/search/compose.yaml --profile kibana up -d --wait kibana
```

Stop only this Compose project with
`docker compose -f infrastructure/search/compose.yaml --profile kibana stop`.
Keep its named volumes and all unrelated Docker resources.

## MySQL migration and target verification

Use the approved local socket and login path for read-only schema inspection.

```bash
cd /home/hiba/git/Matjari
mysql --login-path=matjari-local --protocol=SOCKET --socket=/run/mysqld/mysqld.sock -D matjari_dev
```

```sql
SELECT DATABASE(), @@hostname, VERSION(), CURRENT_USER(), @@SESSION.foreign_key_checks;
SHOW CREATE TABLE products;
SELECT TABLE_NAME FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_search_outbox';
```

Verify the local host, MySQL 8.0.46, enabled FKs and the existing product
schema, including 005–008 preflight results. For first application both
009 objects should be absent. With approval and a restorable local backup,
run this in the **same verified local session**:

```sql
SOURCE database/migrations/009_proposed_product_search_outbox.sql
SHOW CREATE TABLE products;
SHOW CREATE TABLE product_search_outbox;
SHOW INDEX FROM product_search_outbox;
```

Both DDL statements implicitly commit. On a partial application, stop and
inspect actual state. Do not rerun both. Verify the unsigned revision
default, outbox uniqueness, all three queue indexes, enforced checks, and
absence of source FKs. MySQL 8.4 execution remains deferred.

### P8.4 local migration evidence — 2026-12-11

- The fixed Unix socket returned `matjari_dev`, `DESKTOP-FEQILQQ`,
  MySQL `8.0.46-0ubuntu0.24.04.6`, the local restricted development account,
  and foreign-key checks enabled. Before DDL, both 009 objects were absent.
  All 21 existing tables used InnoDB. The product scope key and foreign keys,
  product media, signed movement delta, product checks, and adjustment
  receipt table were present.
- A first dump invocation stopped before dumping because `mysqldump` did
  not accept the MySQL client's `--connect-timeout` flag. The corrected
  single-transaction logical dump completed before migration. It included
  tables, triggers, routines, and events, with BLOBs represented as hex.
  The readable 128,162-byte file had mode 0600 in a private directory,
  contained 21 CREATE TABLE statements, and had the dump completion marker.
  It was not restore-tested.
- Private backup location
  `/home/hiba/matjari-p84-009-20261211T170445Z-8Zh6iGIK/matjari_dev.sql`.
  SHA-256 `54c23e6dd7c2cd11f34e6fa193200259f2777f45c80f3662598c3ac0014ac2b7`.
  The dump itself remains outside the repository.
- The original migration ran once after an in-session identity and absence
  guard and after rechecking the backup checksum. The client exited 0.
  Each of its two DDL statements implicitly committed.
- Metadata matched the migration. `products.search_revision` is
  `BIGINT UNSIGNED NOT NULL DEFAULT 0`. The outbox uses InnoDB with 16
  expected columns, an unsigned auto-increment primary key, a unique
  tenant/store/product/revision key, and the ready, lease, and retention
  indexes. The JSON payload, event and state enums, lease and delivery
  columns, defaults, and four enforced CHECK constraints matched 009.
  No source foreign keys were present.
- Before/after SQL row digests matched, including existing product fields,
  inventory, movements, media metadata and image hashes, and adjustment
  receipts. SHA-256
  `741dbc75fbc20eece5d8516e62b3ef903810930d3ba396c165eb582b3e55ce12`.
  The existing 1 product received revision 0. The 1 inventory row,
  5 movements, 2 media rows, and 4 adjustment receipts remained intact.
- A rolled-back valid outbox insert confirmed default payload version 1,
  attempt count 0, pending state, and null lease and delivery markers.
  Four negative probes returned MySQL error 3819 for invalid revision,
  non-object payload, missing lease data, and missing delivery time.
  The outbox contained zero rows afterward. Probes used explicit ID 0
  with session-only `NO_AUTO_VALUE_ON_ZERO`.
- Focused product, search, public catalogue, and inventory regression tests
  passed 130 of 130 with fake adapters and loopback HTTP, with zero
  failures or skips. Live outbox results are recorded below. Kibana, a persistent worker, and
  backfill were not started.

## Worker and feature startup

Use the existing temporary local API credentials. Never source the current
shared backend configuration for these commands. The CLI reads process
configuration only. It verifies MySQL loopback TCP, schema, host, exact
account, version and FKs. It verifies the Elasticsearch cluster name and
version before worker or rebuild actions. Enter secrets without echo or
load them from approved private storage. Disable shell tracing.

```bash
cd /home/hiba/git/Matjari
set +x
export DB_HOST=127.0.0.1 DB_PORT=3306 DB_NAME=matjari_dev DB_USER=matjari_dev_user
export DB_SERVER_PUBLIC_KEY_PATH=
export SEARCH_URL=https://localhost:9200
export SEARCH_CA_FILE="$MATJARI_SEARCH_CONFIG_DIR/tls/ca.crt"
IFS= read -r -s -p 'Local MySQL password: ' DB_PASSWORD; printf '\n'
IFS= read -r -s -p 'Scoped Elasticsearch encoded API key: ' SEARCH_API_KEY; printf '\n'
export DB_PASSWORD SEARCH_API_KEY
```

With product writers and all search workers stopped, use the maintenance
key for the initial index seed, then replace it with the worker key before
running the worker. For subsequent rebuilds, first drain or resolve the
outbox, then quiesce writers and workers. The script rejects pending, leased,
or dead events before and after scanning. The quiescence flag attests to
operator coordination. It is not a distributed writer lock.

```bash
SEARCH_REBUILD_QUIESCED=1 node apps/api/scripts/product-search.mjs rebuild matjari-products-v001
node apps/api/scripts/product-search.mjs work
```

Use a new version suffix on rebuild. The command seeds products by keyset,
copies prior tombstones, refreshes, verifies the active count, then promotes
both aliases atomically. An abandoned build can leave an unaliased target.
Review it before recycling a name. Existing PITs can continue against the
old index until expiry. Keep that index during the rollback window. Before
resuming an old index, rebuild or reconcile it. MySQL browse and literal
search remain the operational fallback.

For the API, use a separate terminal with the same local database overrides,
TLS CA, the **read** key, an isolated JWT secret, and a dedicated cursor
secret of at least 32 characters. The feature-enabled entry point verifies
the local target before listening and binds to loopback.

```bash
cd /home/hiba/git/Matjari/apps/api
export CORS_ORIGIN=http://localhost:5173 PORT=5000 PRODUCT_SEARCH_ENABLED=1
export JWT_SECRET="$(openssl rand -hex 32)"
export SEARCH_CURSOR_SECRET="$(openssl rand -hex 32)"
npm start
```

```bash
cd /home/hiba/git/Matjari/apps/web
VITE_API_URL=http://localhost:5000 VITE_PRODUCT_SEARCH_ENABLED=1 \
  npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Keep the API outbox enabled on every product writer after seeding. A
disabled writer or direct SQL that alters searchable fields does not advance
the revision. Stop relevance serving and rebuild after such writes. Elasticsearch
downtime alone does not require disabling outbox writes.

## Semantics and recovery

- Blank queries and the existing four sorts keep the MySQL path. Nonblank
  relevance queries use Arabic, English, and standard text fields with capped
  fuzzy expansions. Changing from Relevance to another sort also changes to
  literal substring matching. Price sorts remain currency-bound.
- MySQL hydrates each candidate page in one statement and enforces all scope
  keys, product/store/tenant status, revision, and current filters. Category
  names, images, and stock require no write-side synchronization.
- At most 200 candidates are scanned per page. Signed expiring cursors bind
  to the scope, sort, and filters. A short or empty page may offer Next.
  Relevance outages return 503. PIT expiry returns 410. Restart explicitly
  in Relevance or MySQL substring mode. No silent cursor-engine switch.
- Queue claims and leased item updates are guarded by token and expiry. Bulk
  work is outside MySQL transactions. Higher revisions win. Tombstones
  prevent delayed resurrection. A transport outage is deferred without
  consuming the per-item failure budget. Normal index refresh is eventual.
- Use sanitized worker result counts and read-only outbox queries for backlog,
  oldest ready age and dead rows. Kibana Dev Tools can inspect mappings,
  analyzers, aliases, and sampled documents. Kibana dashboards require
  separate metric ingestion, which is not included.

```sql
SELECT state, COUNT(*) AS total, MIN(available_at) AS oldest_available
FROM product_search_outbox GROUP BY state;
SELECT id, tenant_id, store_id, product_id, revision, attempt_count, last_error_code
FROM product_search_outbox WHERE state = 'dead' ORDER BY id LIMIT 50;
```

With the verified local database variables set, replay one corrected dead row
or remove at most 500 delivered rows older than 30 days:

```bash
node apps/api/scripts/product-search.mjs replay <exact-dead-event-id>
node apps/api/scripts/product-search.mjs retain
```

Replay cannot change the immutable payload. Deterministically invalid events
require reconciliation before requeueing. Retention preserves pending, leased,
and dead events and does not delete Elasticsearch tombstones.

## P8.4 and DB102 evidence

For approved reproduction, use the local DB and a temporary integration key:

```bash
node database/experiments/review-product-search.mjs
```

The runner creates isolated marker-owned local fixtures and its own
Elasticsearch index and write alias. It exercises SQL/HTTP search, actual
outbox rollback after a test-only injected failure, competing claims, staged
lease expiry after indexing without acknowledgement, and a delayed upsert
against a tombstone. It writes exclusive-create JSON evidence, checks fixture
cleanup, and removes only its private index. Inspect the evidence on any
error before another run. Offline checks previously passed 254 backend tests and 11 frontend test files, plus Vite build, lint, and Compose configuration validation.

### P8.4 live integration results — 2026-12-11

The corrected run exited 0 on local MySQL 8.0.46 and Elasticsearch 9.6.0.
All four scenarios and all 21 recorded HTTP status expectations matched.
[Successful live evidence](evidence/p84-1c5aaea65e9a49659b4ec3d936d7912f.json)

| Scenario | Observed result |
|---|---|
| Atomic commit and live hydration | Both fixture creations had revision 1, one creation audit, and one pending event before publication. Bilingual search returned each scoped product. MySQL hydration preserved `99999999999.99` and returned `OUT_OF_STOCK`. |
| Rollback | A test adapter deliberately rejected enqueue. The real MySQL transaction rolled back. Name and revision remained unchanged, with one audit and one outbox event, and the API returned the expected 500. |
| Claim, replay, and tombstone | Two competing claims returned counts 1 and 0. Elasticsearch applied an update without acknowledgement. The runner forced its lease timestamp to expire, reclaimed that row with a new token, and observed a replay `noop` and rejection of the old acknowledgement. A revision 3 tombstone survived a delayed revision 1 upsert, which also returned `noop`. |
| Ranking and pagination | The exact phrase in the name, reversed words in the name, and reversed words in the description scored 9.164158, 1.9292965, and 0.5753642. Three one-item pages returned IDs 102, 101, and 100 with no duplicates and a null final cursor. A cursor reused for a different store returned 400. An incompatible maximum price excluded the products. Suspending the fixture store and the other tenant each hid the scoped route and excluded those candidates from global results. |

The first run passed all four scenarios, then its cleanup transaction
rolled back because it destructured the first result row and tried to iterate
that row. The index was removed. A diagnostic recovery pinpointed the
JavaScript TypeError. Iterating the full row array fixed the runner, and
guarded recovery removed the original recorded fixtures. The fresh run
verified zero rows in eight fixture checks and removal of its disposable
index. The outbox was empty afterward and the legacy data digest matched the
pre-009 baseline. Both scoped keys were revoked and the temporary MySQL
password file was removed.
[First run](evidence/p84-c4f07b409a7a4fb99f6eabe053a9d2ec.json) ·
[Cleanup diagnostic](evidence/p84-c4f07b409a7a4fb99f6eabe053a9d2ec-cleanup-9a09a654.json) ·
[Verified recovery](evidence/p84-c4f07b409a7a4fb99f6eabe053a9d2ec-cleanup-b6e0a973.json)

Focused mocked search/catalogue regression passed 19 of 19. The snapshot
after the live run recorded 1.563 GiB of 2 GiB, 6.47% CPU, and 8.19 kB /
3.83 MB block I/O for Elasticsearch. This is a point-in-time observation.
Lease expiry was induced without a process crash. This run did not measure
lock waits, sustained worker concurrency, bulk partial failures, outage
recovery, production-scale ranking, or performance. P8.5 normal index and backfill
results are recorded below.


T01 uses the retained P6 SQL and the relevance/hydration path for comparative
diagnosis. T02 covers mappings, cursors, and queue indexes. T03 covers scoped
hydration and bulk seed methodology. T04 covers transaction and replay
invariants. T05 covers overlapping claims, expiry, and ordered revisions.
Dedicated large samples, cold/warm plans, measurable performance, actual
outage drills, and extended contention remain for P9–P12. Shared deployment,
checkout, Redis, and existing P3/P6 verification deferrals remain separate.


## P8.5 normal local catalogue — 2026-12-11

The initial build scanned and indexed one existing active product at revision
zero while local product writers were stopped. The existing document matched
MySQL for its scoped identity, text, category, currency, exact price, revision
and eligibility flag. Both aliases target `matjari-products-v001`, and the
write alias explicitly marks it as the write index. Metadata confirmed strict
mappings, the Arabic and English analyzer fields, one primary shard and zero
replicas. No pre-existing index or alias was replaced.

Actual API relevance requests initially returned 503. The read key could open
a PIT through the read alias, but Elasticsearch denied the PIT search against
the concrete generation. A replacement key with read access only to the read
alias and the current exact generation fixed the issue. The API was restarted,
and the previous key and bootstrap maintenance key were revoked. The ongoing
worker key has cluster monitor and write access limited to the write alias.
Both ongoing keys were issued with 24-hour expiration.

The running worker delivered all six lifecycle events expected from the
successful fixture run. The API passed all 24 HTTP status expectations, including
inactive creation, activation, Arabic and English search, same-tenant other-store
exclusion, exact price and live availability filters, two-page relevance with a
scope-bound cursor, all four existing MySQL sort modes, edited search terms,
deactivation, and both allowed deletions. A separate recovery removed the
inactive fixture from the initial 503 run and verified one additional worker
tombstone. MySQL cleanup counts were zero for all eight scoped checks. The
outbox was empty and the legacy digest matched the pre-009 baseline. The normal
index retains one live document and three revisioned fixture tombstones.

- [Successful runtime evidence](evidence/p85-588a80ead73f4c57b16de8ca7343c4d5.json)
- [Initial 503 evidence](evidence/p85-4375e9f97cdb4a59be238c2e14aba217.json) and
  [fixture recovery](evidence/p85-4375e9f97cdb4a59be238c2e14aba217-cleanup.json)

Backend focused mocks passed 77 of 77. Frontend build, lint, and all 11 test
files passed. Vite served the page and the enabled API/relevance configuration.
P8.5 did not exercise the browser UI. The post-run Elasticsearch snapshot was
1.582 GiB / 2 GiB and 1.13% CPU. Worker, API, and frontend RSS were approximately
86, 104, and 461 MiB at that point. These are snapshots without load testing.

### Secure restart and inspection

The local processes were left running on API port 5000 and Vite port 5173,
with the worker detached. For this launch only, PID and key ID metadata and
private logs are under
`/home/hiba/matjari-search.V51dqtVN/p85-runtime-20261211T172559Z`.
`processes.json` contains process and key IDs. Check each PID still belongs
to the named Matjari command before sending it `SIGTERM`. Worker shutdown
finishes the current batch. Monitor queue counts with the read-only SQL above,
and inspect the private `worker.log` for per-batch delivery counts. The
temporary password and verification JWT files were removed. No encoded API
keys were written to the runtime directory.

For a restart, create or rotate the scoped keys in the local cluster and enter
the password and the correct encoded key separately in each service's terminal.
Use the process-only configuration below, then use the worker or API command
from the preceding section. Rotate before the 24-hour keys expire. A fresh JWT
secret requires signing in again. Never use the maintenance key for the worker
or API. Re-running the initial backfill is unnecessary for a process restart.

```bash
set +x
export DB_HOST=127.0.0.1 DB_PORT=3306 DB_NAME=matjari_dev DB_USER=matjari_dev_user
export DB_SERVER_PUBLIC_KEY_PATH= DOTENV_CONFIG_PATH=/dev/null DOTENV_CONFIG_OVERRIDE=false
export SEARCH_URL=https://localhost:9200
export SEARCH_CA_FILE=/home/hiba/matjari-search.V51dqtVN/tls/ca.crt
IFS= read -r -s -p 'Local MySQL password: ' DB_PASSWORD && printf '
'
IFS= read -r -s -p 'Scoped encoded API key: ' SEARCH_API_KEY && printf '
'
export DB_PASSWORD SEARCH_API_KEY
```

### Manual browser follow-up

Open `http://localhost:5173/products`, use a known local product name, then
repeat in its storefront. Submit Arabic and English terms and inspect the
Network panel for `sort=relevance`. Change to an existing sort and verify the
literal MySQL mode. With approved disposable products, check Next, scope and
filter changes, and the committed live price and availability after seller
edits. Use the API trace above as automated evidence. The operator performed the browser checks listed in P8.6 below. Shared
deployment and the follow-up experiments remain outside the completed evidence.

## P8.6 browser verification and local closure — 2026-12-11

The operator confirmed global searches for Headphones, Bluetooth, the full
product name, and the Arabic term سماعات. The product image, name, price,
category, and stock availability appeared as expected. Text search selected
relevance automatically, and the global relevance request returned 200.
For storefront `p74-20261211-a1-store-a1`, both
`q=Headphones&currency=USD&sort=price-asc` (MySQL) and
`q=Headphones&currency=USD&sort=relevance` (Elasticsearch with MySQL
hydration) returned 200. These are user-performed browser observations.
Multi-product ranking and pagination were exercised in the live API runs,
not established by the browser walkthrough.

The storefront and its product categories independently returned 200 over
the local API. The cover route returned 404 with `Cover not found`. This is
the optional cover path and the frontend renders its fallback. A red
category request with no HTTP status or response headers followed by a
replacement is consistent with effect cleanup aborting the first request.
React StrictMode development mounting, navigation, or a request restart can
exercise this path. The original browser abort cause was not independently
reproduced. No application defect was established and no code changed.
[Category effect](../../apps/web/src/pages/LiveCatalogue.jsx)
[Cover component](../../apps/web/src/components/StoreCover.jsx)
[Cover route](../../apps/api/src/store-management.js)

### Kibana and monitoring evidence

Preflight measured approximately 3.36 GiB available to the Docker engine.
Windows C: had approximately 9.27 GiB free and the Docker data drive D: had
801.23 GiB free. Port 5601 was clear in the checked Windows and WSL listener
views. The pinned image was about 577 MB compressed. The startup budget was
2–3 GiB for download and extraction peak and 2 GiB memory for Kibana.
Kibana started using the dedicated service token stored as a private local
file and loaded into its keystore. Existing Elasticsearch, product data,
and aliases were preserved.

Kibana 9.6.0 is available at `https://localhost:5601` and bound to
`127.0.0.1:5601`. The CA-validated HTTPS login and authenticated status
endpoint both returned 200. Kibana and its Elasticsearch dependency
reported `available`. Read-only requests passed through authenticated
Kibana Console and returned:

| Observation | Recorded result |
|---|---|
| Cluster | One node, 27 active primary shards, zero unassigned primaries, two unassigned replicas on Kibana system indices. Overall yellow is expected here with one node and replica copies. |
| Product index and aliases | `matjari-products-v001` green with zero unassigned shards. Both aliases target it, with the write alias marked as writable. |
| Documents and storage | One live document, three retained tombstones, 82,085 bytes of index storage. |
| Cumulative activity | 49 search shard queries, 603 ms of aggregate shard query time, and eight indexing operations in the captured index counters. |
| Resource snapshot | Elasticsearch 1.661 GiB of 2 GiB and Kibana 1.607 GiB of 2 GiB. Docker reported 4.97% CPU for each over the sample interval. Elasticsearch JVM heap usage was 63%. |

After startup D: had approximately 798.70 GiB free and the Docker engine
reported approximately 2.02 GiB available memory. The figures are snapshots.
Shard query counters do not measure request latency as seen by shoppers.
Application latency percentiles, MySQL hydration timing, durable time-series
dashboards, and correlated worker or outbox metrics require additional
instrumentation or collection. No collector was added.
[Sanitized P8.6 evidence](evidence/p86-kibana-20261211T175135Z.json)

### Local operation and manual monitoring

From the repository root in an authorized WSL shell, set
`MATJARI_SEARCH_CONFIG_DIR=/home/hiba/matjari-search.V51dqtVN` in the
process environment. To stop or restart only Kibana:

```bash
export MATJARI_SEARCH_CONFIG_DIR=/home/hiba/matjari-search.V51dqtVN
docker compose -f infrastructure/search/compose.yaml --profile kibana stop kibana
docker compose -f infrastructure/search/compose.yaml --profile kibana up -d --no-deps --wait kibana
```

The startup credential procedure above creates the Kibana service token.
For renewal, create a new uniquely named `elastic/kibana` token into a
private temporary file in the same directory, check that it is nonempty,
and move it over `kibana-token` with mode 0600. Recreate only Kibana with
`up -d --no-deps --force-recreate --wait kibana` so the bind mount and
keystore use the replacement. Verify TLS, readiness, and an authenticated
Console query before revoking the old token. Keep passwords, encoded keys,
and TLS private keys out of logs and Git. The API and worker have separate
24-hour keys and the process-only restart procedure in P8.5.

To inspect the stack manually, trust the local CA using the approved browser
procedure, open `https://localhost:5601`, and sign in with an authorized
local account. In **Dev Tools → Console**, run:

```text
GET /_cluster/health
GET /_alias/matjari-products-read,matjari-products-write
GET /matjari-products-read/_count?q=deleted:false
GET /matjari-products-v001/_stats/docs,store,search,indexing
GET /_nodes/stats/jvm,process
```

P8 is complete for the approved local scope. P8.4 evidence remains the
basis for transactional rollback, competing claims, duplicate handling,
and forced lease recovery. P8.5 demonstrates normal local worker delivery.
P9 covers isolated scale fixtures. P10–P11 cover comparative query, index,
and large-scale measurements. P12 fault and contention work covers actual
process-crash recovery, outages, partial bulk failures, sustained concurrency,
and lock-wait timings. Those results remain unverified. Shared deployment
and prior phase deferrals remain separate.
