# API contracts the frontend is waiting for

The redesigned site calls only endpoints that exist, apart from the ones below. Where one is missing, the page says so and shows no figures. Nothing here changes an existing field.

## What the site does today

| Contract | Needed by | Until it exists |
| --- | --- | --- |
| C-01 Merchant sales | `/seller/sales` | "Sales reports are not connected yet", with a link to Orders |
| C-02 Merchant registration | `/sell` | Explains that an administrator sets up merchant access. The form is off unless `VITE_MERCHANT_SIGNUP=1` |
| C-03 Health details | `/admin/monitoring` | API status and response time are live; MySQL and Redis show "Not reported" |
| C-04 Monitoring summary | `/admin/monitoring` | "Metrics and alerts are not connected yet" |
| C-05 Alerts | `/admin/monitoring` | Same message as C-04 |
| C-06 Logout | Account menu | The browser session always ends. Without Redis the server answers 503 and the token stays valid until it expires |
| C-07 Products by store category | `/products` | The filter is not offered, because the API rejects unknown keys |
| C-08 Cart images | `/cart` | One public request per store finds the photos of its 100 newest products; others show a neutral tile |
| C-09 Admin list paging | `/admin/tenants`, `/admin/stores` | The full list is downloaded and paged in the browser |
| C-10 Order audit rows | `/admin/audit-logs` | Order changes do not appear |
| C-11 Event types | `/admin/analytics` | Only the event types already stored appear |
| C-12 Public image caching | Product images | Images are downloaded again on each visit |
| C-13 Merchant product photos | `/seller/products`, `/seller/inventory` | Same workaround as C-08, so inactive products and stores with more than 100 products show neutral tiles |
| C-14 Product totals | `/products`, `/stores/:slug` | The exact count appears only when all results fit on one page; otherwise "Showing 20 products on this page" |
| C-15 Audit details | `/admin/audit-logs` | Product, image and stock rows say "Not provided", because the API withholds their details |
| C-17 Covers on the shared deployment | `/seller/stores` | Upload and removal work on the normal API. Through `shared-api.mjs` they get 403 and the page shows the server's message |

The site recognises a missing route by a 404 without a JSON `error`. A 404 for a missing store must keep its `{"error":"…"}` body.

One backend script needs a change too: `verifyHttp` in `apps/api/scripts/test-analytics-dashboard.mjs` requires at least one `GET /api/stores`. The redesigned site no longer downloads that list, so the assertion now fails and should be removed.

Build flags: `VITE_API_URL` turns on the connected site (unset means the browser demo). `VITE_MERCHANT_SIGNUP=1` shows the merchant form (C-02). `VITE_PRODUCT_SEARCH_ENABLED=1` offers sorting by relevance and needs the search service.

## Contracts

**General rules for every endpoint**
- Base path `/api`. JSON. Errors are always `{"error":"message"}`.
- IDs are strings. Money is a decimal string such as `"125.50"`, never a float. Dates are `YYYY-MM-DD`; timestamps are ISO 8601.
- `401` means not signed in or an expired session. `403` means signed in but not allowed. `404` also hides records that belong to another tenant.
- Changes are additive only. Existing fields keep their names and types.
- After approval, a contract changes only when both students agree in writing. Student B then updates `docs/MULTI_TENANCY_API.md`.

### C-01 · Merchant sales — NEW
`GET /api/tenants/:tenantId/stores/:storeId/analytics/sales?from=2026-12-01&to=2026-12-28`

- **Auth:** signed in, with an active membership (owner or seller) in an active tenant.
- **Query:** `from` and `to` are optional and inclusive. Default: the last 30 days. Maximum: 366 days. Unknown keys return 400. No pagination; `topProducts` has at most 10 rows.
- **Isolation:** 403 if not a member of `tenantId`. 404 if the store is not in that tenant. Every query filters by `tenant_id` and `store_id`.
- **Sales rule:** `grossSales` excludes cancelled orders and is not confirmed payment. `paidSales` counts only `payment_status = 'paid'`. Currencies are never added together.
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

### C-02 · Merchant registration — NEW
`POST /api/merchant/onboarding`

- **Auth:** signed in with platform role `customer`.
- **Body:** `{"businessName":"…","storeName":"…","storeSlug":"my-store","currency":"USD","storeCategoryId":"3"}`. `storeCategoryId` may be null. Unknown keys return 400.
- **Behaviour:** one transaction creates the tenant, the owner membership, the first store and audit rows. The tenant is active at once; an admin can suspend it.
- **201:** `{"tenant":{"id":"201","name":"…","slug":"…","status":"active","role":"owner"},"store":{"id":"1001","tenantId":"201","name":"…","slug":"my-store","currency":"USD","status":"active"}}`
- **Errors:** 400 invalid fields; 401; 403 platform admin; 409 `Store slug already exists`; 409 `You already own a business`.

### C-03 · Health — CHANGED, additive
`GET /api/health` — public.

- **200** when MySQL answers; **503** when it does not. Redis being off reports `disabled`; Redis configured but unreachable reports `down` and returns 503.
- `{"success":true,"message":"Matjari API is running!","status":"ok","checks":{"mysql":"up","redis":"up","search":"disabled"},"time":"2026-12-28T10:00:00.000Z"}`
- No hostnames, versions or error text.

### C-04 · Monitoring summary — NEW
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
Optional addition: `database.deadlocks`, the number since the server started, or `null`. The page shows a Deadlocks card only when the field is present.

`history` holds up to 180 points, oldest first. If the monitoring account is not configured, `database` is `{"available":false}` and the page must say so. A value that cannot be measured is `null`, never 0.

### C-05 · Alerts — NEW
`GET /api/admin/monitoring/alerts?state=firing|resolved&page=1&pageSize=20` — platform admin only. `state` is optional; `pageSize` is at most 50. Newest first. Errors: 400, 401, 403.

`{"alerts":[{"id":"7","rule":"lock_waits","severity":"warning","state":"firing","value":1,"threshold":1,"condition":"At least 1 lock wait for 10 s","openedAt":"…","resolvedAt":null,"runbook":"…"}],"firing":1,"total":7,"page":1,"pageSize":20}`

`runbook` is plain text: the first three things to check. `severity` is `warning` or `critical`.

### C-06 · Logout — BEHAVIOUR CONFIRMED
`POST /api/auth/logout` — signed in. **204** with Redis; the same token then returns 401. **503** if Redis is off or unreachable. The client always clears its own session.

### C-07 · Filter products by store category — NEW, optional
`GET /api/products?storeCategoryId=3`. Combines with the existing filters and cursor. 400 for an invalid ID. Not allowed on `/api/stores/:slug/products`.
**Warning:** today's API rejects unknown keys with 400, so the client must not send this.

### C-08 · Cart images — CHANGED, additive
Each item in `GET /api/cart`, and in every cart mutation that returns a cart, gains `"primaryImage": {"id":"9","url":"/api/products/42/media/9"}` or `null`. A missing field means `null`.

### C-09 · Admin lists — CHANGED, optional paging
`GET /api/admin/tenants` and `GET /api/admin/stores` accept `page` and `pageSize` (at most 100). With `page`, the response adds `total`, `page` and `pageSize`. Without it, the response is unchanged. Today's API ignores these keys, so the client can send them now and page locally when `total` is missing.

### C-10 · Order audit rows — NEW data in an existing endpoint
`GET /api/admin/audit-logs` will include `entityType: "order"`, `action: "order_status_changed"`, `details: {"from":"pending","to":"confirmed"}`.

### C-11 · Event types — NEW data in existing analytics
`page_view`, `product_view`, `search`, `add_to_cart`, `checkout_started`, `purchase`, `order_cancelled`. The client must display unknown types safely.

### C-12 · Public image caching — CHANGED header
`GET /api/products/:productId/media/:mediaId` returns `Cache-Control: public, max-age=300`. JSON endpoints stay `no-store`.

**Unchanged and safe to build on now:** registration, login, `/api/auth/me`, store directory and categories, `/api/stores/:slug`, products, cart, checkout, customer profile, addresses and orders, merchant stores, products, media, categories, inventory and orders, admin users and memberships, and the three `/api/admin/analytics/*` endpoints. `/api/stores` stays for compatibility, but the redesigned site stops using it.

### C-13 · Photos in the merchant product and inventory lists — ADDITIVE
Add `primaryImage` (`{"id","url"}` or `null`) to each product in `GET /api/tenants/:tenantId/stores/:storeId/products` and to `product` in the inventory list, in the shape the public list already uses. Then the extra public request can be removed.

### C-14 · Total number of matching products — ADDITIVE
Add `total` to `GET /api/products` and `GET /api/stores/:slug/products` if it can be counted cheaply. Leave it out rather than estimate it.

### C-15 · Safe audit details — ADDITIVE
`safeDetails` returns `{}` for products, images and stock. Useful and harmless to allow: `changedFields` for `product_updated`, and `quantityDelta`, `beforeOnHand` and `afterOnHand` for `inventory_adjusted`. Never return names, prices or free text.

### C-17 · Allow store covers on the shared deployment — CONFIGURATION (owner: Shorouq, with Alaa for the grants)
No route is missing, but `apps/api/scripts/shared-api.mjs` answers `403 Shared deployment write is disabled` to every write outside its allowed list, which includes `PUT` and `DELETE` on `/cover` and the store `PATCH` that Manage store sends first. The `matjari_api` role proposed in `docs/db102/shared-runtime.md` also has only SELECT on `store_media`.

If merchants should manage covers there:
1. Allow `PATCH /api/tenants/:tenantId/stores/:storeId`, and `PUT` and `DELETE` on `/api/tenants/:tenantId/stores/:storeId/cover`, behind an explicit approval switch like the catalogue one.
2. Grant INSERT, UPDATE and DELETE on `store_media`, and UPDATE on the `stores` columns `name`, `slug`, `description`, `currency` and `store_category_id`.
3. Confirm that migration `002_proposed_store_media.sql` is applied. Without the table, uploads answer 503.
