# API contracts: verified status

Checked on 2026-12-28 on branch `feature/final-frontend-redesign`, in a real browser against the real API with a private MySQL 8.4 and Redis 7.4 filled with invented data. The shared server was only read, never written to. "Verified" describes the code, not the shared deployment; see "What the shared deployment still needs".

| Contract | Page | Status | What was checked |
| --- | --- | --- | --- |
| C-01 Merchant sales | `/seller/sales` | Verified | Figures equal the store's own orders, per currency and period; other tenants get 403 or 404 |
| C-02 Merchant registration | `/sell` | Verified | Validation, taken address, new business, owner membership, straight into the new workspace |
| C-03 Health details | `/admin/monitoring` | Verified | MySQL, Redis, and a real Redis stop (503, "Redis unreachable") |
| C-04 Monitoring summary | `/admin/monitoring` | Verified | Real throughput, latency, connections, lock wait and deadlock count |
| C-05 Alerts | `/admin/monitoring` | Verified | Lock-wait alert fired and resolved; deadlock and Redis alerts recorded |
| C-06 Logout | Account menu | Verified, needs Redis | The revoked token gets 401. Without Redis the server answers 503 |
| C-07 Products by store category | `/products` | Verified | Filter combines with paging and the other filters |
| C-08 Cart images | `/cart` | Verified | Image comes with the cart. The 100-product lookup is removed |
| C-09 Admin list paging | `/admin/tenants`, `/admin/stores` | Verified | Search, filter, sort and pages come from the server |
| C-10 Order audit rows | `/admin/audit-logs` | Verified | Real order changes with old and new status |
| C-11 Event types | `/admin/analytics` | Verified | Browsing, cart, checkout and cancellation raise the counts |
| C-12 Public image caching | Product images | Verified | Cached five minutes; a replaced image shows at once |
| C-13 Merchant product photos | `/seller/products`, `/seller/inventory` | Verified | Both lists, including inactive products |
| C-14 Product totals | `/products`, `/stores/:slug` | Verified, with a limit | Exact up to 1,000 matches. Above that the API leaves `total` out |
| C-15 Audit details | `/admin/audit-logs` | Verified | Changed field names and stock before and after. No names, prices or free text |
| C-16 Store logo | None | Withdrawn | Store initials are the chosen design |
| C-17 Covers on the shared deployment | `/seller/stores` | Ready, off by default | Works through `shared-api.mjs` on a private MySQL 8.0.46. Not yet switched on for the shared site; see C-17 |

No contract is missing. The page still explains itself when an older API lacks C-01, C-04 or C-05.

Build flags: `VITE_API_URL` turns on the connected site (unset means the browser demo). `VITE_MERCHANT_SIGNUP=0` hides the merchant form, which is otherwise on. `VITE_PRODUCT_SEARCH_ENABLED=1` offers sorting by relevance and expects the search service.

## What the shared deployment still needs

Checked read-only on 2026-12-28. The exact steps are in `docs/SHARED_DEPLOYMENT_RUNBOOK.md`.

1. **API process.** `apps/api/scripts/run-shared.sh` starts the site on the shared database. `read` allows sign-in and reading. `site` also allows every customer, merchant and admin action, and needs `SHARED_SITE_WRITES_APPROVED=1`.
2. **Database rights.** Marah's existing account already has every table right the site needs. For a separate account, the `matjari_api` list in `docs/db102/shared-runtime.md` is too small even for catalogue edits: MySQL refuses `FOR UPDATE` on `users` with SELECT alone. `apps/api/docs/runtime-grants.sql` holds the smallest set the whole site passed with. No statement was refused.
3. **Redis.** `infrastructure/redis/start.sh` starts it with a password and persistence. For the normal API set `REDIS_URL`. Every API process must share one Redis and one `JWT_SECRET`. Turn persistence on: sessions live only in Redis, so an empty restart signs everybody out. While a configured Redis is down, signed-in pages answer 503 and public pages keep working.
4. **Monitoring account.** Set `DB_MONITOR_USER` and `DB_MONITOR_PASSWORD`. Grant PROCESS, and SELECT on `performance_schema.data_lock_waits`. `apps/api/docs/monitoring-grants.sql` holds the statements. An account without them still gives throughput, connections and lock waits; deadlocks and the longest transaction stay unknown. With no account the page says database monitoring is not configured.
5. **Migrations.** The code uses 002 (covers), 003 (store categories), 005 (product images; the cart needs it too), 006 to 008 (inventory) and 011 (checkout). 004 and 010 are indexes; 007 adds product constraints. 009 is needed only with product search. On the shared database 002, 003 and 005 to 011 are applied and match the files. Only 004 is missing, and no page needs it. This work adds no migration.
6. **Website.** Build with `VITE_API_URL` set to the API, and set the API's `CORS_ORIGIN` to the website's address.

Database dates follow the MySQL server clock, and the site asks for days in the visitor's time zone. Around midnight the newest orders can therefore fall on the neighbouring day.

## Run the checks

```bash
npm --prefix apps/api test
npm --prefix apps/web test
npm --prefix apps/web run lint
bash apps/api/scripts/verify-final-backend.sh     # private MySQL and Redis
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs npm --prefix apps/web run test:stack
```
`test:stack` starts a private MySQL, Redis, API and website, fills them with invented data, runs the whole connected browser suite and stops them again. It reads no `.env` file for the API and uses the rights in `runtime-grants.sql`.

## Contracts

**General rules for every endpoint**
- Base path `/api`. JSON. Errors are always `{"error":"message"}`.
- IDs are strings. Money is a decimal string such as `"125.50"`, never a float. Dates are `YYYY-MM-DD`; timestamps are ISO 8601.
- `401` means not signed in or an expired session. `403` means signed in but not allowed. `404` also hides records that belong to another tenant.
- Changes are additive only. Existing fields keep their names and types.
- After approval, a contract changes only when both students agree in writing. Student B then updates `docs/MULTI_TENANCY_API.md`.

### C-01 · Merchant sales
`GET /api/tenants/:tenantId/stores/:storeId/analytics/sales?from=2026-12-01&to=2026-12-28`

- **Auth:** signed in, with an active membership (owner or seller) in an active tenant.
- **Query:** `from` and `to` are optional and inclusive. Default: the last 30 days. Maximum: 366 days. Unknown keys return 400. No pagination; `topProducts` has at most 10 rows.
- **Isolation:** 403 if not a member of `tenantId`. 404 if the store is not in that tenant. Every query filters by `tenant_id` and `store_id`.
- **Sales rule:** `grossSales` excludes cancelled orders and is not confirmed payment. `paidSales` counts only `payment_status = 'paid'`. Currencies are never added together. `topProducts` is ranked by units.
- **Errors:** 400 invalid IDs or dates, 401, 403, 404.

```json
{
  "from": "2026-12-01", "to": "2026-12-28",
  "totals": [{"currency":"USD","orders":120,"cancelledOrders":4,"grossSales":"5400.00","paidSales":"3100.00","averageOrder":"46.55"}],
  "ordersByStatus": [{"status":"pending","count":12}],
  "daily": [{"date":"2026-12-01","currency":"USD","orders":5,"grossSales":"230.00"}],
  "topProducts": [{"productId":"42","name":"Desk lamp","currency":"USD","units":31,"grossSales":"620.00"}]
}
```
`orders` includes cancelled orders. `averageOrder` is `grossSales / (orders - cancelledOrders)`, or `null`. Days without orders are omitted from `daily`; the client fills the gaps.

### C-02 · Merchant registration
`POST /api/merchant/onboarding`

- **Auth:** signed in with platform role `customer`.
- **Body:** `{"businessName":"…","storeName":"…","storeSlug":"my-store","currency":"USD","storeCategoryId":"3"}`. `storeCategoryId` may be null. Unknown keys return 400.
- **Behaviour:** one transaction creates the tenant, the owner membership, the first store and audit rows. The tenant is active at once; an admin can suspend it.
- **201:** `{"tenant":{"id":"201","name":"…","slug":"…","status":"active","role":"owner"},"store":{"id":"1001","tenantId":"201","name":"…","slug":"my-store","currency":"USD","status":"active"}}`
- **Errors:** 400 invalid fields; 401; 403 platform admin; 409 `Store slug already exists`; 409 `You already own a business`.

### C-03 · Health
`GET /api/health` — public.

- **200** when MySQL answers; **503** when it does not. Redis being off reports `disabled`; Redis configured but unreachable reports `down` and returns 503.
- `{"success":true,"message":"Matjari API is running!","status":"ok","checks":{"mysql":"up","redis":"up","search":"disabled"},"time":"2026-12-28T10:00:00.000Z"}`
- No hostnames, versions or error text.

### C-04 · Monitoring summary
`GET /api/admin/monitoring/summary` — platform admin only. Errors: 401, 403. The client polls every 5 seconds.

```json
{
  "sampledAt": "2026-12-28T10:00:00.000Z", "intervalSeconds": 5,
  "database": {
    "available": true, "queriesPerSecond": 42.1, "transactionsPerSecond": 6.0,
    "latencyP95Ms": 12.4, "errorsPerSecond": 0,
    "threadsConnected": 14, "maxConnections": 300,
    "lockWaits": 0, "longestTransactionSeconds": 0.2, "bufferPoolHitRate": 0.998
  },
  "api": {"requestsPerSecond": 8.2, "errorRate": 0.001, "latencyP95Ms": 61.0, "checkoutsPerMinute": 3},
  "history": [{"t":"2026-12-28T09:59:55.000Z","queriesPerSecond":40.2,"latencyP95Ms":11.9,"errorsPerSecond":0,"threadsConnected":14,"lockWaits":0}]
}
```
`database.deadlocks` is the number since the server started, or `null`. MySQL Community has no `Innodb_deadlocks` status value, so the API reads `lock_deadlocks` from `information_schema.INNODB_METRICS`.

`history` holds up to 180 points, oldest first. If the monitoring account is not configured, `database` is `{"available":false}` and the page must say so. A value that cannot be measured is `null`, never 0.

### C-05 · Alerts
`GET /api/admin/monitoring/alerts?state=firing|resolved&page=1&pageSize=20` — platform admin only. `state` is optional; `pageSize` is at most 50. Newest first. Errors: 400, 401, 403.

`{"alerts":[{"id":"7","rule":"lock_waits","severity":"warning","state":"firing","value":1,"threshold":1,"condition":"At least 1 lock wait for 10 s","openedAt":"…","resolvedAt":null,"runbook":"…"}],"firing":1,"total":7,"page":1,"pageSize":20}`

`runbook` is plain text: the first three things to check. `severity` is `warning` or `critical`.

### C-06 · Logout
`POST /api/auth/logout` — signed in. **204** with Redis; the same token then returns 401. **503** if Redis is off or unreachable. The client always clears its own session.

### C-07 · Filter products by store category
`GET /api/products?storeCategoryId=3`. Combines with the existing filters and cursor. 400 for an invalid ID. Not allowed on `/api/stores/:slug/products`.

### C-08 · Cart images
Each item in `GET /api/cart` has `"primaryImage": {"id":"9","url":"/api/products/42/media/9?v=20261228100000000"}` or `null`. `v` changes when the image is replaced, so a cached copy is never shown for a new image.

### C-09 · Admin lists
`GET /api/admin/tenants` and `GET /api/admin/stores` accept `page` and `pageSize` (at most 100), `sort=name|id|created|status` and `direction=asc|desc`; other values return 400. With `page`, the response adds `total`, `page` and `pageSize`, and each store has `tenantName`. Without it, the full list is returned.

### C-10 · Order audit rows
`GET /api/admin/audit-logs` includes `entityType: "order"`, `action: "order_status_changed"`, `details: {"from":"pending","to":"confirmed"}`.

### C-11 · Event types
`page_view`, `product_view`, `search`, `add_to_cart`, `checkout_started`, `purchase`, `order_cancelled`. The client must display unknown types safely.

### C-12 · Public image caching
`GET /api/products/:productId/media/:mediaId` returns `Cache-Control: public, max-age=300`. JSON endpoints stay `no-store`.

### C-13 · Photos in the merchant product and inventory lists
Each product in `GET /api/tenants/:tenantId/stores/:storeId/products`, and `product` in the inventory list, has `primaryImage` as in C-08. When shoppers cannot open the product, the address is the merchant one, `/api/tenants/…/media/:id`, and needs the bearer token. The single-product answer does not have the field.

### C-14 · Total number of matching products
The first page of `GET /api/products` and `GET /api/stores/:slug/products` has `total` when it is at most 1,000 and can be counted within 300 ms. Otherwise the field is left out, never estimated.

### Text search

An answer to a request with `q` also has `matching`: `ranked` (Elasticsearch, by words), `similar` (no exact words, similar spelling) or `exact` (MySQL, literal text). `sort=relevance` needs `q`. Without Elasticsearch it is answered by MySQL, newest first. A cursor that can no longer be continued gives 410: start again without a cursor.

`GET /api/admin/monitoring/search` (administrators) returns `active`, `reason`, `reachable`, `since`, `sync`, `counts` and the last 20 decisions, without search texts.

### C-15 · Safe audit details
`product_updated` gives `changedFields`; `inventory_adjusted` gives `quantityDelta`, `beforeOnHand` and `afterOnHand`; `product_created` gives `initialQuantity`. Product rows also give `storeId`. Names, prices and free text are never returned.

### C-17 · Store covers on the shared deployment (owner: Shorouq, with Alaa for the grants)
Tested on a private database, one layer at a time:

| Setup | Edit store | Upload or remove cover |
| --- | --- | --- |
| `shared-api.mjs`, account with every right | 403 from the route guard | 403 from the route guard |
| Normal API, `matjari_api` rights as documented | 500, refused by MySQL | 500, refused by MySQL |
| Normal API, those rights plus the four below | 200 | 200 |

The guard now has two switches in `shared-api.mjs`, both off by default: `SHARED_STORE_WRITES_APPROVED=1` with `SHARED_STORE_WRITE_TENANT_ID` and `SHARED_STORE_WRITE_STORE_ID` for one store, and `SHARED_SITE_WRITES_APPROVED=1` for the whole site. Sign-in, membership and tenant checks still apply. The table above shows the state before that change. What was needed:
1. **Route guard (done):** allow `PATCH /api/tenants/:tenantId/stores/:storeId`, and `PUT` and `DELETE` on its `/cover`, behind an approval switch like the catalogue one. `catalogueWriteScope` does not cover them.
2. **Database rights (Marah's account has them; `matjari_api` would need them):** UPDATE on `stores`; INSERT, UPDATE and DELETE on `store_media`; UPDATE on `users (status)` and `tenants (status)`; UPDATE on `tenant_memberships (role)`. The last three are there for row locks.
3. **Migration (applied on shared):** `002_proposed_store_media.sql`. Without the table, uploads answer 503.
