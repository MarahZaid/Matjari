# Multi-tenancy and administration API

The API targets the existing `001_create_matjari.sql` schema on MySQL 8.0 and 8.4. It does not run migrations or provision an initial platform administrator; public registration creates customer accounts. IDs are unsigned decimal values; MySQL may return large IDs as strings, so clients should treat them as opaque values and avoid converting them to JavaScript numbers. All request and response bodies are JSON. Errors have `{ "error": "message" }` with an appropriate HTTP status. No authentication endpoint accepts the generator's `TEST_ONLY` hashes.

## Local setup

1. Confirm that `matjari_dev` is your **local, disposable development database**, already matches the shared schema, and that any status changes and audit entries are acceptable. Never point this procedure at a shared database. The base endpoints work without the optional media and category migrations; review [shared database integration](SHARED_DATABASE_INTEGRATION.md) before using those features. No migration is run automatically.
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

4. Start the API with `npm run dev`. In `apps/web`, run `npm ci`, copy `.env.example` to `.env`, and run `npm run dev`. Visit `http://localhost:5173`, sign in with the local accounts, and use Tenants, Manage stores, My stores, and the public Stores page. The same App.jsx routes, navigation and layouts serve API mode. Login, public stores, administration and seller stores use the API. Routes for checkout, products, inventory, orders, analytics, monitoring and account features display an integration-pending message in API mode; no demo data grants access or powers those routes. The original features remain available in demo mode. To run the original demo, remove `VITE_API_URL` and restart Vite. API mode does not claim that demo product/order data is real.
5. As admin, suspend a disposable tenant and confirm its stores disappear from the public directory; reactivate it and confirm active stores return. Suspend an individual store and verify it stays hidden after a tenant suspend/reactivate cycle. Inspect `audit_logs` for one `status_changed` row per actual transition, with actor, tenant, entity and before/after details. As seller, confirm only memberships appear, create a store in an active tenant, and try another tenant ID via the API to verify 403. Restore any test statuses when finished.
6. Run `npm test` in both apps, plus `npm run lint` and `npm run build` in `apps/web`. API tests use an in-memory fake database and a local HTTP listener; they never connect to MySQL. Integration verification against both MySQL versions requires separately provisioned disposable databases.


## Frontend integration

`App.jsx` always owns the routes and layouts. `VITE_API_URL` selects API-backed data and real authentication in that application; without it the original local demo remains active. `src/services/api.js` exports `apiRequest`, `ApiError`, and feature methods. Extend this service for new endpoints, passing `token` from `useAuth()` in `src/auth/context.js`. The provider exposes `{ apiMode, token, session, loading, error, signIn, signOut }`; `session` contains the server-provided `user` and `memberships`. The existing `RequireRole` protects routes for navigation only: each backend endpoint must independently authorize the user and tenant. `ApiSellerProvider` exposes the selected active membership and tenant-scoped stores through the existing seller context. `PublicStoresProvider` supplies only API-visible stores to the existing marketplace pages. Tenant and store filters and pagination currently run in the browser over their full API lists; users and audit logs use server-side pagination.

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

Lists return `{tenants: [...]}` or `{stores: [...]}`. Administrative transitions lock the record and insert an audit entry in the same transaction; no-op changes do not generate audit entries. Seller creation locks and rechecks the active user, tenant and membership, then inserts the store and a `store_created` audit entry in the same transaction. A duplicate slug returns 409. Search is a literal substring, not a SQL wildcard expression. The tenant and store list endpoints currently return all matching rows.

The browser holds its token in session storage and clears it on sign out or a 401 during session restoration. Sign-out is client-side only: an already copied JWT remains usable until its eight-hour expiry unless server-side user status or authorization changes prevent access; there is no server-side revocation list. A network failure during restoration fails closed. Use HTTPS outside localhost, protect against XSS, keep secrets out of source control, and provide a separate production security review of shared rate limiting, token revocation, and operational monitoring before deployment.

## Administration: overview, users and audit logs

All endpoints below require an active `platform_admin`; authorization is enforced by the API. User IDs and tenant IDs are positive unsigned 64-bit decimal strings. List parameters `page` (default 1, maximum 999999) and `pageSize` (default 20, maximum 100) are positive integers. Responses contain `total`, `page`, and `pageSize`. Search is a literal substring. Dates are inclusive calendar dates in `YYYY-MM-DD` format, interpreted using the database session's timezone.

| Method and path | Behavior |
| --- | --- |
| `GET /api/admin/overview` | Aggregate tenant, store, user and membership counts, plan distribution, and five recent tenants and stores. |
| `GET /api/admin/users` | Paginated `users`; optional `search` (name/email), `role` (`customer`, `platform_admin`), `status` (`active`, `disabled`). Each result includes memberships and no password hash. |
| `PATCH /api/admin/users/:userId/status` | Body `{"status":"active"}` or `{"status":"disabled"}`. Self-disable, disabling the last active platform admin, and disabling a tenant's last active owner return 409. |
| `PUT /api/admin/users/:userId/memberships/:tenantId` | Body `{"role":"owner"}` or `{"role":"seller"}`; creates or changes a membership. |
| `DELETE /api/admin/users/:userId/memberships/:tenantId` | Removes a membership. Removing or demoting a tenant's last active owner returns 409. |
| `GET /api/admin/audit-logs` | Paginated `logs`; optional `tenantId`, `actorId`, exact `action`, `from`, `to`. Only allowlisted transition values and, for `store_updated` store events, the allowlisted field names `name`, `slug`, `description`, `currency`, and `storeCategoryId` are exposed; values and other historical details are suppressed. |

Account and membership writers serialize on the platform-admin rows and recheck the actor inside the transaction. Changes and their audit entries commit together; no-op changes produce no audit entry. This locking guarantee assumes all writers of account status and memberships use this same API protocol; direct SQL or another application must coordinate separately. The UI searches existing tenants by name when adding memberships. Existing tenant/store lists still load matching rows into the browser; only the new user and audit lists are paginated. Substring search and exact counts may scan large tables, and deep offset pages take longer. Individual users with very many memberships can produce large responses.

### Manual verification of the new pages

Use only a disposable local database matching the existing schema; do not run a migration for this feature. Follow the local setup above, with two active platform admins and a tenant with two active owners, plus a separate tenant with exactly one active owner. Record original statuses and roles.

1. Start the API and web app with your existing local configuration. Sign in as a non-admin and verify `/admin/users`, `/admin/audit-logs`, and the corresponding API endpoints reject access. Sign in as an admin and open `/admin/dashboard`; compare counts, plans and recent records with read-only SQL counts.
2. Open `/admin/users`; search by part of a name or email, filter role and status, and navigate pages. Verify the results and totals, and verify no password hash appears in the API response. Try invalid pagination and malformed or out-of-range IDs via the browser network tools; expect 400.
3. Attempt to disable the signed-in account and to disable the sole active owner; expect 409 and no change. For the tenant with two active owners, demote or remove one owner, then try to demote/remove the remaining owner; expect 409. Add and change a seller membership, disable and reactivate an account that is not a final owner. Restore original roles/statuses. With two admins, attempt simultaneous requests disabling each other using separate sessions: at most one can succeed. Repeat simultaneous demotions of the two owners: at most one can succeed.
4. Open `/admin/audit-logs`; filter by tenant ID, actor ID, exact action (`status_changed` or `membership_changed`), and date range; navigate pages. Compare with `SELECT id, actor_user_id, tenant_id, entity_type, entity_id, action, details, created_at FROM audit_logs ORDER BY id DESC LIMIT 30;`. Confirm each successful change has an entry, failed/no-op requests do not, and sensitive historical JSON fields are omitted from API output. The UI shows safe transitions and allowlisted changed-field names for store edits, never their values.
5. Verify seller tenant isolation and public store visibility using the earlier steps, then restore your local test data. Test demo mode separately with `VITE_API_URL` unset and Vite restarted.

### Optional indexes for manual review

The SQL below was not applied to a shared database. A later [isolated DB-102 experiment](db102/README.md) measured two related candidates; evaluate the target workload, storage and write cost before applying any index. Existing `(tenant_id, created_at)` and `(actor_user_id, created_at)` audit indexes support those filters. These optional indexes may improve unfiltered audit ordering, recent records and role/status filtering; leading-wildcard user search still requires a scan.

```sql
CREATE INDEX ix_audit_time_id ON audit_logs (created_at, id);
CREATE INDEX ix_audit_action_time ON audit_logs (action, created_at, id);
CREATE INDEX ix_users_role_status_id ON users (platform_role, status, id);
CREATE INDEX ix_tenants_created_id ON tenants (created_at, id);
CREATE INDEX ix_stores_created_id ON stores (created_at, id);
```

## Public identity registration

`POST /api/auth/register` accepts JSON `{ "fullName", "email", "password", "passwordConfirmation" }`. Name must be nonempty and at most 160 characters; email must be valid and at most 254 characters; matching passwords must be 12–72 UTF-8 bytes. The API normalizes email by trimming and lowercasing it, hashes the password with bcrypt, and creates an active `customer` without any tenant membership. Extra role or tenant fields are ignored. Success is `201` with a message; duplicate email is `409`; invalid input is `400`. The existing unique email key enforces uniqueness under concurrent requests. Registration does not issue a token; the user signs in with the existing login endpoint.

Registration and login each have a separate bounded in-memory limit of five attempts per client IP per 15 minutes per API process, including successful and invalid attempts. A sixth attempt returns 429 with `Retry-After`; the windows reset on restart and are not shared across instances. Express does not trust forwarded headers by default; behind a reverse proxy clients may share the proxy address. For multi-instance or public deployments, configure a trusted edge/shared rate limiter and proxy policy appropriate to the deployment; do not blindly trust client-supplied forwarded headers.

### Manual registration verification

1. Point the existing API configuration only at an isolated, disposable local database that already matches the schema. Do not run the migration; do not use `matjari_shared` or `matjari_dev`. Start the API and web app using their existing local configuration and open `/register`.
2. Enter a unique email, a name, and matching password of 12–72 UTF-8 bytes. Submit, then sign in on the resulting login page. Verify a mismatched or short password shows an error and that registering the same email again reports a duplicate. The process limit allows five attempts per IP in 15 minutes.
3. Using a local MySQL client against the disposable database only, inspect `SELECT id, full_name, email, platform_role, status FROM users WHERE email = '<your-test-email>';` and `SELECT tenant_id, user_id, role FROM tenant_memberships WHERE user_id = <your-new-user-id>;`. Confirm `customer`, `active`, and no memberships; do not select or share the password hash. Verify the new account cannot access `/admin/dashboard` or tenant seller routes. Test an existing admin and seller login separately.
4. Verify `/login?next=/stores` retains the safe destination after registration and sign-in. Verify an untrusted external `next` cannot redirect outside the app. Remove the disposable test data only under your local cleanup policy.

## Seller stores and optional cover images

Seller dashboard and store management use the active tenant selected in the workspace. The overview counts the stores returned by the existing tenant stores endpoint. Active tenant members (owner or seller) can edit a store's `name`, `slug`, `description`, and `currency`; status changes remain reserved for platform administration. The active user, tenant and membership are locked and rechecked before the store update. Actual changes create `store_updated` audit entries in the same transaction. No-op edits do not create entries.

- `PATCH /api/tenants/:tenantId/stores/:storeId`: active member; JSON `{name, slug, description, currency}`. Status and other fields are rejected.
- `PUT /api/tenants/:tenantId/stores/:storeId/cover`: active member; raw binary JPEG, PNG, or WebP, corresponding `Content-Type`, maximum 5 MiB. Decoding is limited to 20 million pixels; multi-page images reported by the decoder are rejected, and output is a static image. The image is center-cropped to 16:9 and re-encoded as WebP at up to 1200 × 675 pixels and at most 256 KiB, without retaining EXIF metadata. The cover and `cover_updated` audit entry commit together.
- `DELETE /api/tenants/:tenantId/stores/:storeId/cover`: active member; removes the cover and audits an actual removal in the same transaction.
- `GET /api/tenants/:tenantId/stores/:storeId/cover`: authenticated active tenant member, including for a suspended store. No-store caching.
- `GET /api/stores/:slug/cover`: public only when both tenant and store are active. No-store caching ensures later suspension is respected. Missing cover or unapplied migration returns 404.

The existing list endpoints contain no image bytes. The browser loads covers separately; uploaded covers take precedence over a deterministic category-specific local gallery of minimalist photographic WebPs. Categories without a matching gallery use a neutral placeholder. Store names and monograms are rendered separately over public covers. Store details and cover upload are separate requests and transactions; if the cover upload fails after the details save, the UI reports the partial success. Public directory pagination is currently client-side over the existing public store list.

### Proposed migration, manual review only

[`002_proposed_store_media.sql`](../database/migrations/002_proposed_store_media.sql) creates one optional compressed image per store, keyed by `(tenant_id, store_id)`, with a composite foreign key to `stores(tenant_id, id)` and `ON DELETE CASCADE`. The `MEDIUMBLOB` stores bytes in the shared database so all API instances can serve the same images; a check limits stored bytes to 256 KiB and another restricts the type to WebP. This increases database storage, replication, and backup traffic; budget up to 256 KiB plus row/index overhead per cover and assess backup, packet, and replication limits with the team. No media data is returned in store lists. No migration was executed. Before the table exists, store lists and other existing features continue to work; cover reads show placeholders and cover writes return 503.

Rollback requires first backing up/exporting any covers the team wants to retain, then manually executing `DROP TABLE store_media;` against the explicitly selected intended database after coordinating with every API instance. This permanently removes covers; store rows remain intact. Deployments should test the migration and rollback on a disposable copy first.

### Manual verification on a disposable database

1. Review the proposed SQL and coordinate with the team. Select an isolated disposable database with the existing schema in your MySQL client; confirm `SELECT DATABASE();`, then manually apply the proposed file there only. Do not apply it to `matjari_dev` or `matjari_shared` as part of this verification. Start both apps with your existing local configuration and an active owner or seller membership.
2. Open `/seller/dashboard`; compare total, active, suspended, and recent stores to the tenant's store list. Use Add store, or open `/seller/stores` and select Manage store. Edit a disposable store's name, slug, description, and currency and save. Confirm status cannot be changed from the seller UI.
3. Select a JPEG, PNG, or WebP cover, check the preview, save, reload, and verify it appears on the card. Replace and remove it. Try a non-image file, a file over 5 MiB, and a mismatched MIME type: the server must reject each. Verify animated inputs never produce animated output. Inspect audit rows for `store_updated`, `cover_updated`, and `cover_removed`; failed actions should have no audit row.
4. As a user without membership in that tenant, try the tenant store and cover endpoints: access must be denied. As platform admin, suspend the disposable store or its tenant and verify `/stores`, its public detail, and its public cover URL are unavailable; restore the original status. Confirm a tenant member can still see the cover of an individually suspended store while the tenant remains active.
5. Verify public pagination, store details and the product integration placeholder on desktop and mobile, in both themes. Use an API instance on another machine pointed at the same disposable database to confirm the same cover is served. Do not paste bearer tokens or credentials into shared logs.

## Public store directory and store categories

The existing product `categories` table remains store-scoped and unchanged. The separately proposed [store-category migration](../database/migrations/003_proposed_store_categories.sql) creates a global `store_categories` lookup with the nine requested names and slugs, then adds nullable `stores.store_category_id` and a foreign key. Existing rows remain unclassified. **The migration has not been run.** Coordinate with the team, back up and test on a disposable copy, then select the intended database explicitly before manual execution. The file contains the rollback SQL; reverting drops category assignments, so export them before rollback if needed. MySQL DDL may commit implicitly, so plan for partial failures and review every statement.

- `GET /api/store-categories` returns `{categories, available}`. Before migration it returns an empty list and `available: false`.
- `GET /api/store-directory` accepts literal substring `search`, optional positive `category` ID, `sort=name|newest`, positive `page`, and `pageSize` from 1 to 50 (default 12). It returns `{stores, total, page, pageSize}`; all results require both an active tenant and active store. Filtering, counting, sorting and pagination happen in SQL. Cover bytes are not included.
- Existing public and tenant store lists retain their response shape; when the migration is present, individual stores additionally carry `categoryId`, `category`, and `categorySlug`. Unclassified stores have null values. The existing public store detail has the same optional fields. Seller create and update accept optional `storeCategoryId` as a decimal string or null. Omitting it preserves existing behavior; null on update clears the assignment. Unknown category IDs are rejected by the foreign key. The server returns 503 for a category write when the proposed schema is unavailable. Status remains admin-controlled.

Before migration, the public directory still works with search, sort and pagination, and the seller forms omit the category selector. Existing stores have no inferred category. After migration, the forms offer the lookup values and an unclassified option. The homepage still uses the existing unpaginated public list; only the directory uses the paginated endpoint. Substring search uses a leading wildcard and can scan rows; exact counts and deep offset pages can be expensive on large datasets. Evaluate plans and write overhead on a disposable dataset before separately reviewing optional indexes such as:

```sql
CREATE INDEX ix_stores_status_name_id ON stores (status, name, id);
CREATE INDEX ix_stores_status_created_id ON stores (status, created_at, id);
```

The separately generated [synthetic lab classification proposal](../database/proposals/classify_synthetic_lab_stores.sql) includes the 997 reconstructed identities across 198 tenants, strict original-value guards and a session-local reviewed snapshot. It requires a manual confirmation flag, lock/count review, verification, and an explicit commit or rollback. It assigns categories only to matching unclassified seed records and makes no claim about actual inventory. Review provenance and exclusions; exact current values cannot prove a record has never been edited. See the [shared integration guide](SHARED_DATABASE_INTEGRATION.md). The seed generator was checked offline in a temporary directory; no migration, SQL, or synthetic update was applied to a database.

### Local verification

1. On an isolated disposable database matching the existing schema, start the API and web app before applying the proposed migration. Verify `/stores` search, sort and pagination, and verify unclassified stores remain visible. Seller Add Store and Manage Store should work without a category field.
2. After team review, manually apply the proposed migration only to that disposable database. Confirm the nine lookup rows with `SELECT id, name, slug FROM store_categories ORDER BY name;` and confirm existing stores remain null with `SELECT id, slug, store_category_id FROM stores ORDER BY id LIMIT 20;`.
3. As an active tenant member, create and edit a disposable store with a category, change it, and set it back to Unclassified. Confirm changes persist, a seller cannot change a store in another tenant, and status cannot be changed through the seller form. Check `audit_logs` for the actual update. As admin, suspend a disposable store or tenant and verify it and its cover are absent from public results; restore the original status.
4. On `/stores`, filter by each assigned category, search by name and description, sort by name and newest, clear filters, and navigate pages. Check the selected store's detail page shows its actual category and that its uploaded cover still takes precedence. Verify an unclassified store has no generic category label. Check desktop and mobile in both themes.
5. If synthetic data is needed, follow the proposal section by section on a disposable copy in one session. Review the eligible and excluded identities, compare the locked and reviewed counts, explicitly arm the update only after review, check the affected count and mismatches, and explicitly commit or roll back. Restore or discard the disposable database according to local policy.
