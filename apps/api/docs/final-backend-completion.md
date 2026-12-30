# Matjari final backend completion

Branch intended for application: `feature/final-backend-completion`, based on uploaded main snapshot
`279efae863095c23d0e17e1ed3bf1b6784b9bc7b`. Frontend contract: Marah's supplied
`API_CONTRACTS_NEEDED.md` (C-01–C-12). No frontend changes, new schema migration, shared DB write,
shared grant, remote commit, or push was performed.

## Contract summary and integration

All paths start at /api. Bearer JWT and existing roles/IDs/money conventions remain unchanged.
Use existing API client, JSON errors, and exact endpoints below.

| Contract | Method and route | Request / response |
|---|---|---|
| C-01 | GET /tenants/:tenantId/stores/:storeId/analytics/sales | Optional inclusive from/to (YYYY-MM-DD), default last 30 UTC calendar days, max 366. Returns {from,to,totals,ordersByStatus,daily,topProducts}. |
| C-02 | POST /merchant/onboarding | Customer bearer; {businessName,storeName,storeSlug,currency,storeCategoryId}, last nullable/optional; 201 {tenant:{id,name,slug,status,role},store:{id,tenantId,name,slug,currency,status}}. Refresh /auth/me to see membership. |
| C-03 | GET /health | Public; {success,message,status,checks:{mysql,redis,search},time}; 200 if MySQL up and Redis up/disabled, else 503 (also error field). Search status informational, not a required dependency. |
| C-04 | GET /admin/monitoring/summary | Admin; {sampledAt,intervalSeconds,database,api,history}; see metrics below. |
| C-05 | GET /admin/monitoring/alerts | Admin; optional state=firing/resolved, page=1, pageSize=20 (max 50); {alerts,firing,total,page,pageSize}. Alerts have id,rule,severity,state,value,threshold,condition,openedAt,resolvedAt,runbook. |
| C-06 | POST /auth/logout | Existing behavior verified with tests: 204 when Redis revocation succeeds; revoked JWT gets 401. Configured Redis unavailable gives 503 and protected requests fail closed. Without Redis, logout returns 503; stateless JWT remains valid until expiry. |
| C-07 | GET /products?storeCategoryId=3 | Optional positive uint64 ID, combined with existing filters, cursor and relevance hydration. Invalid ID or scoped store-product request with this filter: 400. |
| C-08 | GET /cart | Every item has primaryImage: {id,url} or null; mutations retain existing item/204 responses; no other change. Redis cart cache key version changed to prevent serving old shapes. |
| C-09 | GET /admin/tenants, /admin/stores | Optional page + pageSize (default 20, max 100). Same filters apply to COUNT and SELECT; ordered by name,id. Without page, unchanged legacy list. With page, {tenants or stores,total,page,pageSize}. |
| C-10 | GET /admin/audit-logs | New order rows entityType=order, action=order_status_changed, details={from,to}; redaction permits only actual order statuses. |
| C-11 | GET /admin/analytics/events, /trends | Existing response; new real event types, see below. |
| C-12 | GET /products/:productId/media/:mediaId | Successful visible WebP returns Cache-Control: public, max-age=300. JSON and errors no-store. |
| C-13 | GET /customer/orders, /customer/checkouts/:reference, /tenants/:tenantId/stores/:storeId/orders | Every order also has itemCount and itemPreview, its first 3 items as {productId,name,primaryImage}, read in one query per page. In the details of an order every item also has primaryImage: {id,url} or null. Names and prices stay the recorded ones; the image is the product's present first one. For a product that is no longer public the url is GET /customer/orders/:orderId/products/:productId/media/:mediaId for its buyer (bearer, private, no-store) and the store's own media address for its merchant. |
| C-14 | GET /tenants/:tenantId/stores/:storeId/orders/count?status=pending | Owner or seller of the store; `status` is required, one order status. Returns {count,more}: the exact number up to 100, or 100 with more=true. The overview asks for this number instead of loading 100 orders. |

Sales response (shape, not fixture data):

```json
{
  "from":"2026-12-01","to":"2026-12-28",
  "totals":[{"currency":"USD","orders":120,"cancelledOrders":4,"grossSales":"5400.00","paidSales":"3100.00","averageOrder":"46.55"}],
  "ordersByStatus":[{"status":"pending","count":12}],
  "daily":[{"date":"2026-12-01","currency":"USD","orders":5,"grossSales":"230.00"}],
  "topProducts":[{"productId":"42","name":"Desk lamp","currency":"USD","units":31,"grossSales":"620.00"}]
}
```

Orders includes cancelled; gross and top products exclude cancelled; paid uses payment_status=paid,
not delivery heuristics. Average is exact SQL decimal rounded to 2 places, null for zero valid
orders. Top products rank by units (across product/currency groups) with a deterministic ID/currency
tie-breaker; no sums across currencies. Order date uses stored MySQL DATETIME calendar date.
Scope checked inside the same read transaction; all aggregations use tenant and store.
401 unauthenticated, 403 inactive/no membership, 404 store outside tenant, 400 invalid IDs,
range or unknown query keys. Existing ix_orders_store_time (tenant_id,store_id,placed_at),
ix_order_items_order and product scoped unique key are used by the query shapes. EXPLAIN ANALYZE
on representative data remains a deployment verification task, not an assumed performance result.
Admin paging count/list are separate queries (concurrent changes can shift pages or total).

Onboarding keeps platform_role=customer and creates owner membership; no admin escalation or
password duplication. UUID-based unique tenant slug is independent of merchant-selected store slug.
The active user row is locked to serialize onboarding and admin membership changes; existing owner
membership (including suspended business) returns 409 "You already own a business". Duplicate
store slug returns 409 "Store slug already exists". Tenant/membership/store and three audit rows
commit or roll back together. A missing optional store-category migration returns 503 when a
category was selected. Invalid category or body: 400; non-customer: 403.

## Event semantics and consistency

- page_view: successful API-backed first catalogue/store-directory page without search, or store detail.
- search: successful first product or directory search page. No raw query text or identity.
- product_view: successful public detail, with tenant/store and product ID. Invalid, hidden, nonexistent records are not counted.
- add_to_cart: successful POST additions, within cart transaction. PATCH quantity replacement does not create an addition event.
- checkout_started: accepted checkout, one event per participating store, committed in the checkout transaction.
- purchase: one order created per store/currency, in the checkout transaction. A COD purchase here means order placed, not funds received.
- order_cancelled: one event when an actual cancellation transitions the order, in its status/stock/payment/audit transaction.

Read-event logging is best effort (one event per successful first-page/detail GET; no writes for HEAD,
no pagination event double-counting). Server cannot distinguish independent repeat/retry page views
or add-to-cart POSTs without a frontend idempotency contract, so they count as distinct requests.
No raw query, credentials, shipping/contact data, or user identifiers are stored in event metadata.
Business mutation events and order audit writes are part of the same transaction; they roll back
on failures/deadlock retries, and checkout idempotency replay and repeated status updates do
not create duplicate events. A failing event insert fails the business transaction intentionally.
Existing immutable audit rows are not rewritten. Old data is not backfilled or fabricated.
Read-only shared runtime explicitly disables public event writes to preserve the approval gate;
the normal API runtime enables real event logging.

## Monitoring (T09)

Set `REDIS_URL=redis://127.0.0.1:6379` in the API's own .env for normal local running.
Keep Redis configured across outages (do not unset the URL to bypass auth). Start Redis locally
and verify PONG. If Redis is intentionally removed after use, rotate JWT secret to avoid stateless
acceptance of old tokens; ordinary configured outages fail closed. All API instances serving the same
deployment must use the same Redis and namespace and JWT secret. Deploy Redis with private network,
appropriate authentication, and persistence/availability as appropriate.

Monitoring uses a separate optional account on the same database target, configured in
`apps/api/.env`:
```dotenv
DB_MONITOR_USER=matjari_monitor
DB_MONITOR_PASSWORD=<local-monitor-account-password>
```
The runtime only samples when configured. Without that account, database={available:false};
API stats are still available. For a local demonstration, ask the DBA to create a dedicated account
restricted to the app host and grant SELECT on performance_schema.data_lock_waits and, if
approved, PROCESS to see all InnoDB transactions. SHOW GLOBAL STATUS and max_connections access
must be verified on the installed version. Do not grant write privileges, use a root account for the
production API, or apply grants to Alaa's shared server independently. Optional missing permissions
produce null fields, not fabricated zero counts. Monitoring SQL probes have bounded timeouts.
The dedicated account in this example must be provisioned separately; it was not created here.

Every 5 seconds (single in-flight sample, no overlap). If the wall clock is set back, sampling goes on: one normal
interval is assumed, and running alert durations and the checkout window move with the clock:
- database.available: configured monitoring connection successfully read global status.
- queriesPerSecond: delta of MySQL global Questions / elapsed seconds.
- transactionsPerSecond: delta of Com_commit + Com_rollback / elapsed seconds (explicit transaction commands,
  not all implicit/autocommit transactions).
- latencyP95Ms: measured p95 of completed application DB calls in the interval, including failed calls,
  query/execute and transaction-control commands; direct pool calls include pool wait. Not global statement P95.
- errorsPerSecond: observed failed application DB operations / elapsed seconds.
- threadsConnected: Threads_connected; maxConnections: @@GLOBAL.max_connections.
- lockWaits: current number of rows in performance_schema.data_lock_waits (blocking relationships).
- longestTransactionSeconds: max age from information_schema.innodb_trx; 0 only if observable and no transactions.
- bufferPoolHitRate: interval 1 - delta(Innodb_buffer_pool_reads)/delta(Innodb_buffer_pool_read_requests).
- deadlocks: cumulative Innodb_deadlocks, or lock_deadlocks from information_schema.INNODB_METRICS on MySQL Community, which has no such status variable; deadlocksPerSecond: delta / elapsed seconds (additive fields).
- api.requestsPerSecond: completed HTTP responses per sample interval; api.errorRate: proportion HTTP 5xx (null with no requests);
  api.latencyP95Ms: measured HTTP response duration; api.checkoutsPerMinute: successful newly created checkout responses
  in the last 60 seconds (not idempotent replays).
- Counter rates are null on initial sample, unavailable counter, reset, or reconnection; p95 is null without observations.
  Latency uses at most last 10,000 observations per interval; monitoring probes contribute to global Questions.
- History stores 180 points oldest first (15 minutes). Alerts maintain actual firing/resolved transitions, bounded
  resolved history (500 rows), timestamps, thresholds and runbooks. Rules include observed lock waits >=1 for
  10 seconds, observed new deadlocks, connection utilization >=85% for 10 seconds, configured monitoring/Redis
  failure and HTTP 5xx >=5% with at least 10 responses. Unknown samples do not resolve an alert.
- API sampling, histories and alerts are in-memory per API process; restart clears them. No persistent monitoring
  schema required. No dashboard metrics are simulated. Multi-instance aggregation or persistent alert history
  would need a separate approved monitoring store.

Public health measures real connectivity without disclosing server names, versions or exceptions.
Existing search visibility and revision checks remain intact. Public image caching is a 5-minute
tradeoff: a browser with an already-cached image may keep it until max-age expires.

## Tests and reproducibility

Baseline from uploaded main: 384 tests passed. Updated backend: 394 passed, 0 failed (Node v24 in
isolated workspace, npm ci used existing lockfile). Unit tests cover sales range and scoping, exact
response types, onboarding validation and rollback mocks, health and revocation/outage mocks,
monitoring deltas, alert lifecycle, admin paging and redaction, cart event rollback and metadata,
catalogue cursor filter, and cache headers. Existing tests remain intact with mock telemetry
and health-probe updates. No frontend test/build claimed for this task.

```bash
npm --prefix apps/api ci
npm --prefix apps/api test
bash apps/api/scripts/verify-final-backend.sh
```

The final command uses fresh datadir and private Unix sockets, applies repository migrations
001–011 to a new isolated matjari_final_backend_test schema, creates only synthetic fixtures,
runs real MySQL and Redis assertions (onboarding concurrency/rollback, checkout atomicity and idempotency,
order audit, events, mixed currencies, media, pagination, monitoring, logout and outage), stops its own
processes and retains the temporary lab directory. Never uses shared credentials, .env or existing
database ports. Run as normal Ubuntu user, not sudo. Requires local mysqld/mysql/mysqladmin,
redis-server/redis-cli, and installed API Node dependencies. Syntax checked but real run could not
execute in this workspace because mysqld and Redis binaries are absent. **Do not claim integration
passed until the script succeeds on Ubuntu.** The previous browser analytics verification script
drops only the requirement that /api/stores must be called, and disables live public-event writes
for its deterministic fixture sandbox. Running it against Marah's redesigned frontend is pending.

No indexes or migrations were added. The new features use existing events, audit_logs,
tenant_memberships, stores/store_categories, product_media, orders/order_items and checkout_requests
schema. Before any shared deployment, coordinate read-only schema/index inspection, the approved
event/audit grants, the monitoring-account grants, Redis setup, backup/rollback plan and team approval.
No 50M data load or performance benchmark was run. The existing read-only shared-api.mjs guard
still restricts writes; onboarding/checkout/eventful GETs require the team's approved normal runtime.

For Marah: apply the patch to the agreed backend branch, run unit and real integration tests, then
configure VITE_API_URL to the approved API and VITE_MERCHANT_SIGNUP=1 only after onboarding test passes.
Refresh /api/auth/me after signup; render nullable metrics as unavailable; keep currencies separate
and logout client state clearing independent of the 204/503 result. Enable store category UI only
after C-07 is tested. Use page/pageSize for admin lists; preserve prior fallback when necessary.
No changes under apps/web. No commits or pushes until Shorouq approves.
