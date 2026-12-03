# Multi-tenancy and administration API

The API targets the existing `001_create_matjari.sql` schema on MySQL 8.0 and 8.4. It does not run migrations or create accounts. IDs are unsigned decimal values; MySQL may return large IDs as strings, so clients should treat them as opaque values and avoid converting them to JavaScript numbers. All request and response bodies are JSON. Errors have `{ "error": "message" }` with an appropriate HTTP status. No authentication endpoint accepts the generator's `TEST_ONLY` hashes.

## Local setup

1. Confirm that `matjari_dev` is your **local, disposable development database**, already matches the shared schema, and that any status changes and audit entries are acceptable. Never point this procedure at a shared database. No migration is needed or executed by this feature.
2. In `apps/api`, run `npm ci`, copy `.env.example` to `.env`, and set connection values for a restricted local database user. Generate a unique secret with `openssl rand -hex 32` and put it in `JWT_SECRET`. Set `CORS_ORIGIN` to the exact web origin. Keep `.env` private.

   If `caching_sha2_password` authentication fails with `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`, obtain the MySQL server's RSA public key in PEM format through a trusted channel and set `DB_SERVER_PUBLIC_KEY_PATH` to its file path. Use an absolute path, or a path relative to the API process's working directory. The API reads the file at startup and passes its contents to mysql2 as `serverPublicKey`; an unreadable file prevents startup. Leave the variable empty or unset when a pinned key is not needed. Verify the key belongs to the server before using it, and update the file if the server key changes.
3. Create dedicated local test users and membership only after reviewing the SQL below. Generate a different password hash for each user in a terminal, without putting the password in shell history: `read -rs -p 'Local password: ' p; printf '\n'; printf '%s' "$p" | node scripts/hash-password.js; unset p`. Use 12–72 UTF-8 bytes. Copy the resulting bcrypt hash into a SQL client as a quoted string. Do not commit it or use generated benchmark users. Choose unique local emails and replace each placeholder, including a tenant ID for an existing disposable local tenant. Execute manually against `matjari_dev` only:

```sql
-- Replace placeholders with SQL-escaped local values; inspect before executing.
INSERT INTO users (full_name, email, password_hash, platform_role, status)
VALUES ('Local Admin', '<unique-admin-email>', '<admin-bcrypt-hash>', 'platform_admin', 'active');
INSERT INTO users (full_name, email, password_hash, platform_role, status)
VALUES ('Local Seller', '<unique-seller-email>', '<seller-bcrypt-hash>', 'customer', 'active');
INSERT INTO tenant_memberships (tenant_id, user_id, role)
SELECT <local-tenant-id>, id, 'owner' FROM users WHERE email = '<unique-seller-email>';
```

4. Start the API with `npm run dev`. In `apps/web`, run `npm ci`, copy `.env.example` to `.env`, and run `npm run dev`. Visit `http://localhost:5173`, sign in with the local accounts, and use Tenants, Manage stores, My stores, and the public Stores page. The same App.jsx routes, navigation and layouts serve API mode. Login, public stores, administration and seller stores use the API. Routes for checkout, products, inventory, orders, analytics, monitoring, registration and account features display an integration-pending message in API mode; no demo data grants access or powers those routes. The original features remain available in demo mode. To run the original demo, remove `VITE_API_URL` and restart Vite. API mode does not claim that demo product/order data is real.
5. As admin, suspend a disposable tenant and confirm its stores disappear from the public directory; reactivate it and confirm active stores return. Suspend an individual store and verify it stays hidden after a tenant suspend/reactivate cycle. Inspect `audit_logs` for one `status_changed` row per actual transition, with actor, tenant, entity and before/after details. As seller, confirm only memberships appear, create a store in an active tenant, and try another tenant ID via the API to verify 403. Restore any test statuses when finished.
6. Run `npm test` in both apps, plus `npm run lint` and `npm run build` in `apps/web`. API tests use an in-memory fake database and a local HTTP listener; they never connect to MySQL. Integration verification against both MySQL versions requires separately provisioned disposable databases.


## Frontend integration

`App.jsx` always owns the routes and layouts. `VITE_API_URL` selects API-backed data and real authentication in that application; without it the original local demo remains active. `src/services/api.js` exports `apiRequest`, `ApiError`, and feature methods. Extend this service for new endpoints, passing `token` from `useAuth()` in `src/auth/context.js`. The provider exposes `{ apiMode, token, session, loading, error, signIn, signOut }`; `session` contains the server-provided `user` and `memberships`. The existing `RequireRole` protects routes for navigation only: each backend endpoint must independently authorize the user and tenant. `ApiSellerProvider` exposes the selected active membership and tenant-scoped stores through the existing seller context. `PublicStoresProvider` supplies only API-visible stores to the existing marketplace pages. Admin filters and pagination currently run in the browser over the full API list.

## Exact local verification

These steps intentionally write test users, stores, status changes and audit records to **your local `matjari_dev` only**, when you perform them. Never use a shared database. Run them on MySQL 8.0 and again on an independently prepared MySQL 8.4 local database if both versions need verification.

1. Connect to your local server with your usual MySQL client and explicitly select `matjari_dev`. Check `SELECT DATABASE(), VERSION();`, then inspect `SELECT id, name, status FROM tenants ORDER BY id LIMIT 20;` and `SELECT id, tenant_id, name, slug, status FROM stores ORDER BY id LIMIT 20;`. Pick an active disposable tenant and one active store; record their IDs and original statuses. Pick a second tenant for the cross-tenant check. Do not run the schema migration.
2. Generate two distinct bcrypt hashes and manually insert the local accounts and seller membership using the setup SQL above. Verify them with `SELECT id, email, platform_role, status FROM users WHERE email IN ('<unique-admin-email>', '<unique-seller-email>');` and `SELECT tenant_id, user_id, role FROM tenant_memberships WHERE user_id = <seller-user-id>;`. Substitute your own values. Never print passwords or hashes into shared logs.
3. Start the API and web app as described above. Open `/admin/tenants` while signed out: it should redirect to login. Sign in as seller and open `/admin/tenants`: it should show access denied. Open `/seller/stores`: confirm only the membership's tenant appears, create a uniquely named and slugged store, and verify it appears after refresh. If the account belongs to multiple active tenants, switch between them and confirm the lists remain scoped.
4. Sign out and sign in as admin. Filter `/admin/tenants` by name, status and plan; filter `/admin/stores` by tenant and status. Suspend the chosen tenant. Open `/stores` in a separate tab and refresh: its stores must be absent. Reactivate the tenant: its active stores should reappear. Suspend the chosen store, suspend and reactivate its tenant, then refresh `/stores`: that store must remain absent. Activate the store again to restore its original status. A store page at `/stores/<slug>` must be unavailable while either status is suspended.
5. To check server-side membership enforcement, sign in as the seller and use the browser developer tools Network panel to replay the seller stores request with `/api/tenants/<other-tenant-id>/stores`; it must return 403. Replaying a protected admin request as the seller must also return 403. Never paste your bearer token into shared tools or tickets.
6. In your local MySQL client, inspect the results using `SELECT id, actor_user_id, tenant_id, entity_type, entity_id, action, details, created_at FROM audit_logs WHERE actor_user_id = <admin-user-id> ORDER BY id DESC LIMIT 20;` and `SELECT id, tenant_id, name, slug, status FROM stores WHERE slug = '<your-test-store-slug>';`. Confirm each actual status change has the expected actor, tenant, entity and JSON `from`/`to` values. Repeating a status already set should create no new entry. Restore the original test statuses; retain or remove local test data only according to your own cleanup policy and foreign-key constraints.

## Contract

Send `Authorization: Bearer <token>` on protected routes. Tokens expire after eight hours. User status and role are re-read for every request; tenant membership and tenant status are checked for every seller request. Suspended tenants cannot be accessed via seller routes. Platform admins do not implicitly have tenant membership. Login returns `{token}`; `GET /auth/me` returns `{user, memberships}`. `POST /auth/login` accepts `{email,password}`.

| Method and path | Access | Behavior |
| --- | --- | --- |
| `GET /api/stores` | Public | List stores where both store and tenant are active. |
| `GET /api/stores/:slug` | Public | Return one visible store or 404. |
| `GET /api/tenants/:tenantId/stores` | Active tenant member | List that tenant's stores, including suspended stores. |
| `POST /api/tenants/:tenantId/stores` | Active tenant member | Create with `name`, globally unique lowercase hyphenated `slug`, optional `description` and three-letter uppercase `currency` (default USD). |
| `GET /api/admin/tenants` | Platform admin | List; optional `search`, `status`, `plan` (`starter`, `business`, `enterprise`). |
| `GET /api/admin/stores` | Platform admin | List; optional `search`, `status`, `tenantId`. |
| `PATCH /api/admin/tenants/:id/status` | Platform admin | Body `{ "status": "active" }` or `"suspended"`. |
| `PATCH /api/admin/stores/:id/status` | Platform admin | Same status body; store status is independent of tenant status. |

Lists return `{tenants: [...]}` or `{stores: [...]}`. Administrative transitions lock the record and insert an audit entry in the same transaction; no-op changes do not generate audit entries. Seller creation locks and rechecks the tenant membership in its transaction. A duplicate slug returns 409. Search is a literal substring, not a SQL wildcard expression. List endpoints currently return all matching rows; clients working with large benchmark datasets should plan pagination as a follow-up API change.

The browser holds its token in session storage and clears it on sign out or a 401 during session restoration. A network failure during restoration fails closed. Use HTTPS outside localhost, protect against XSS, keep secrets out of source control, and provide a separate production security review (including login rate limiting, token revocation, and operational monitoring) before deployment.
