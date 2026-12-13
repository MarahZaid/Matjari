# P2.5 — Shared Products and Inventory deployment plan

**Schema deployment manually verified. Operator browser acceptance completed.** The operator applied 005 → 006 → 007 → 008 → 009 → 010 individually through DBeaver to `matjari_shared` on `alaadere` (MySQL 8.0.46), with foreign key checks enabled. Migration 010 had separate approval. The operator checked each resulting definition. The newest index has key parts `tenant_id, store_id, active, created_at DESC, id DESC`, and all prior product indexes were retained.

| Operator-verified shared metadata | Count |
|---|---:|
| Base tables | 22 |
| Primary keys | 22 |
| Foreign keys | 28 |
| Unique constraints | 15 |
| CHECK constraints | 21 |

The operator reported zero rows in `products`, `inventory`, `inventory_movements`, `product_media`, `inventory_adjustment_requests`, and `product_search_outbox`. These are manual observations at deployment time. Shared table digests, row-level FK integrity, and API behavior have no independent verification in this record. The [isolated P13.2 rehearsal](shared-products-rehearsal.md) separately verified digests, orphan checks, and API behavior on the restored copy. See the [shared acceptance report](shared-products-acceptance.md) for later browser and read-only verification, and the [migration ledger](../../database/migration-ledger.md) and the [pending smoke plan](#6-proposed-minimal-shared-api-smoke).

The 005–008 procedures below are retained for reference and are not instructions to replay deployed migrations. See the P13.2 runbook for 009–010 and restore procedures. Shared MySQL 8.4 rollout and shared search activation remain separate.

## 1. Before the window

- Ask the database owner to confirm the network route, hostname, expected MySQL version, schema, connection account, and approved maintenance window. Use an authorized protected connection. Record the applied migration history from all team members. No local backup or database image should be imported into `matjari_shared`.
- The baseline dependencies are the existing InnoDB `users`, `tenants`, `tenant_memberships`, `stores`, `categories`, `products`, `inventory`, `inventory_movements`, and `audit_logs` definitions. Verify the existing cart/item and order/item references used by product deletion. Check that users has its unsigned BIGINT primary key, and products has the unique `(tenant_id,store_id,id)` parent key and unique store/SKU key. Migrations 002–004 are separate store and performance proposals, not prerequisites for 005–008. Confirm their state with Administration before running store routes that use those options. Do not replay 001 against the populated shared schema.
- Compare team migrations, untracked host changes, triggers, check names, and inbound FKs. Stop for differences in product scope, SKU rules, quantity types, receipts, media storage, delete semantics, or checkout write order until the relevant owners reconcile them. No shared conflict has been verified yet.
- Preflight needs read access to target data and metadata. The owner-controlled migration account needs CREATE for 005 and 008, REFERENCES on their parent tables, and ALTER privileges for 006 and 007. Confirm any additional MySQL-required CREATE/INSERT privileges for ALTER before the window. Keep runtime and destructive recovery privileges separate.
- Take and verify a restorable **shared** backup immediately before the change. Record the restore point, migration hashes, reviewed definitions and data checks, and restoration owner. Rehearse changes and restore on a disposable copy of the target schema/version. Do not replace the shared database with local data.
- Verify the target supports enforced CHECK constraints (MySQL 8.0.16+ for this design), InnoDB, JSON, the actual charset/collation, and the FK parent keys. MySQL 8.0.46 is the product/inventory version exercised locally. On 8.4 or a different release, rehearse the exact files on that target version first. Product/inventory MySQL 8.4 verification remains pending.
- Pause relevant writers and inspect open transactions or metadata locks with the host. Widening the movement column can copy the table and adding enforced product checks can validate existing rows. Confirm spare disk/time and a bounded wait. Avoid simultaneous team DDL or catalog/stock/order data scripts. Do not disable FK checks.

## 2. DBeaver read-only inspection

Select `matjari_shared` in the DBeaver connection. Run the identity block first. Stop if the target, account, version, or FK settings disagree with the host's approved configuration. Then run the metadata blocks. Copy results into the team review without credentials or unrelated row data.

```sql
SELECT DATABASE() AS selected_db, @@hostname AS server_host,
       VERSION() AS server_version, CURRENT_USER() AS authenticated_account,
       @@session.foreign_key_checks AS fk_checks, @@session.sql_mode AS sql_mode,
       @@session.transaction_isolation AS isolation_level,
       @@character_set_database AS charset_name, @@collation_database AS collation_name;
SHOW GRANTS FOR CURRENT_USER();

SELECT table_name, table_type, engine, table_collation
FROM information_schema.tables
WHERE table_schema = 'matjari_shared'
  AND table_name IN ('users','tenants','tenant_memberships','stores','categories',
    'products','inventory','inventory_movements','audit_logs','carts','cart_items',
    'orders','order_items','product_media','inventory_adjustment_requests',
    'store_media','store_categories')
ORDER BY table_name;
```

Inspect the baseline definitions after confirming those tables exist. Run the two conditional `SHOW` statements only for objects returned in the preceding inventory.

```sql
SHOW CREATE TABLE matjari_shared.users;
SHOW CREATE TABLE matjari_shared.stores;
SHOW CREATE TABLE matjari_shared.categories;
SHOW CREATE TABLE matjari_shared.products;
SHOW CREATE TABLE matjari_shared.inventory;
SHOW CREATE TABLE matjari_shared.inventory_movements;
SHOW CREATE TABLE matjari_shared.cart_items;
SHOW CREATE TABLE matjari_shared.order_items;
SHOW CREATE TABLE matjari_shared.audit_logs;

-- Only when the corresponding table exists:
SHOW CREATE TABLE matjari_shared.product_media;
SHOW CREATE TABLE matjari_shared.inventory_adjustment_requests;

SELECT table_name, column_name, column_type, is_nullable, column_default, extra
FROM information_schema.columns
WHERE table_schema = 'matjari_shared'
  AND table_name IN ('products','inventory','inventory_movements',
                    'product_media','inventory_adjustment_requests')
ORDER BY table_name, ordinal_position;

SELECT table_name, index_name, non_unique, seq_in_index, column_name,
       sub_part, index_type, is_visible
FROM information_schema.statistics
WHERE table_schema = 'matjari_shared'
  AND table_name IN ('users','stores','categories','products','inventory',
                    'inventory_movements','product_media','inventory_adjustment_requests')
ORDER BY table_name, index_name, seq_in_index;

SELECT tc.table_name, tc.constraint_name, tc.enforced, cc.check_clause
FROM information_schema.table_constraints AS tc
JOIN information_schema.check_constraints AS cc
  ON cc.constraint_schema = tc.constraint_schema
 AND cc.constraint_name = tc.constraint_name
WHERE tc.constraint_schema = 'matjari_shared'
  AND tc.constraint_type = 'CHECK'
  AND tc.table_name IN ('products','inventory','inventory_movements',
                        'product_media','inventory_adjustment_requests')
ORDER BY tc.table_name, tc.constraint_name;

SELECT k.table_schema, k.table_name, k.constraint_name, k.ordinal_position,
       k.column_name, k.referenced_table_schema, k.referenced_table_name,
       k.referenced_column_name, r.delete_rule, r.update_rule
FROM information_schema.key_column_usage AS k
JOIN information_schema.referential_constraints AS r
  ON r.constraint_schema = k.constraint_schema
 AND r.table_name = k.table_name AND r.constraint_name = k.constraint_name
WHERE (k.table_schema = 'matjari_shared' AND k.table_name IN (
        'products','categories','inventory','inventory_movements','audit_logs',
        'cart_items','order_items','product_media','inventory_adjustment_requests'))
   OR (k.referenced_table_schema = 'matjari_shared' AND k.referenced_table_name IN (
        'products','users','inventory','inventory_movements','product_media','inventory_adjustment_requests'))
ORDER BY k.table_schema, k.table_name, k.constraint_name, k.ordinal_position;

SELECT trigger_name, event_object_table, action_timing, event_manipulation
FROM information_schema.triggers
WHERE trigger_schema = 'matjari_shared'
  AND event_object_table IN ('products','inventory','inventory_movements',
    'audit_logs','product_media','inventory_adjustment_requests','cart_items','order_items')
ORDER BY event_object_table, trigger_name;
```

Run the data checks during the agreed window after confirming the baseline. They do not fix data. Review any returned rows with their owner. Metadata visibility depends on the account, so an empty result from a restricted account is not conclusive.

```sql
SELECT tenant_id, store_id, id, HEX(sku) AS sku_bytes, active
FROM matjari_shared.products
WHERE sku IS NULL OR CHAR_LENGTH(sku) NOT BETWEEN 1 AND 80
   OR REGEXP_LIKE(sku, '[^A-Z0-9_-]', 'c')
   OR active IS NULL OR active NOT IN (0, 1)
LIMIT 50;

SELECT tenant_id, store_id, id, quantity_delta
FROM matjari_shared.inventory_movements
WHERE quantity_delta IS NULL OR quantity_delta = 0
LIMIT 50;

SELECT tenant_id, store_id, product_id, quantity_on_hand, reserved_quantity
FROM matjari_shared.inventory
WHERE reserved_quantity > quantity_on_hand
LIMIT 50;

SELECT p.tenant_id, p.store_id, p.id
FROM matjari_shared.products AS p
LEFT JOIN matjari_shared.inventory AS i
  ON i.tenant_id = p.tenant_id AND i.store_id = p.store_id AND i.product_id = p.id
WHERE i.product_id IS NULL
LIMIT 50;

SELECT p.tenant_id, p.store_id, p.id, p.currency AS product_currency,
       s.currency AS store_currency
FROM matjari_shared.products AS p
JOIN matjari_shared.stores AS s ON s.tenant_id = p.tenant_id AND s.id = p.store_id
WHERE p.currency <> s.currency
LIMIT 50;
```

Incompatible SKU/active data blocks 007. Missing inventory and currency drift can exist under the current schema. Review these before enabling the affected operations. The API intentionally refuses stock mutation on missing inventory and repricing in a different denomination. Do not fabricate opening history or convert prices implicitly.

## 3. Decide what is missing, apply in order, and verify

Apply only the verified missing migrations in **005 → 006 → 007 → 008** order. 005 and 008 reuse the composite product key and 008 also needs the user PK. 006 is a runtime prerequisite for full-range movements and adjustments. Use this sequence even though there is no FK between 005 and 008.

| Migration | Treat as missing only when | Post-DDL verification |
|---|---|---|
| [005 media](../../database/migrations/005_proposed_product_media.sql) | `product_media` is absent and the scoped product parent definition matches. | InnoDB, MEDIUMBLOB, timestamp columns, PK and unique scoped positions, product cascade, three enforced checks. A newly created table is empty while writers are paused. |
| [006 delta](../../database/migrations/006_proposed_inventory_movement_delta.sql) | The expected signed `INT NOT NULL` and existing enforced nonzero check still match. If signed `BIGINT NOT NULL` is already present with the expected definitions, verify and skip. | Signed `BIGINT NOT NULL`, same enum, one enforced nonzero check, original FKs/indexes and row count. Inventory quantities stay unsigned. |
| [007 product checks](../../database/migrations/007_proposed_product_constraints.sql) | Both new CHECK names are absent, the baseline matches, and incompatible-row inspection is clear. One CHECK without the other is partial deployment and needs review. | Both exact CHECK expressions enforced, original price check, SKU collation and store uniqueness, scoped FKs and `image_url` preserved. |
| [008 replay records](../../database/migrations/008_proposed_inventory_adjustment_requests.sql) | `inventory_adjustment_requests` is absent and required parent definitions, 006, and existing checks are verified. | Approved eight columns, composite PK, two visible full-column secondary indexes, scoped product and actor FKs with RESTRICT, and both enforced checks. A newly created table is empty while writers are paused. |

Use a fresh DBeaver session without pending work. Reconfirm identity and FK checks, and execute only the reviewed DDL statement for one proposal at a time. Do not batch the sequence. Immediately re-run the relevant metadata and read-only compatibility queries. Record the statement result and a schema diff. Compare agreed baseline counts before and after if affordable in the window. Review invalid row checks again. After schema verification, enable the corresponding API only when its config and smoke checks are ready.

## 4. Backend configuration and smoke checks

- The current bootstrap uses `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, and optional pool size `DB_POOL_SIZE`. Set the approved runtime target to `matjari_shared` and use the team's protected connection path. The existing optional `DB_SERVER_PUBLIC_KEY_PATH` is an authentication key setting, not a transport-security setting. Confirm protected network access and authentication with the host. Use the existing JWT/CORS deployment configuration. Do not echo secrets or copy local environment files.
- Use a runtime account with only the necessary scoped schema grants for API SQL, including read/insert for adjustment receipts. Keep the runtime's DDL privileges disabled. Preserve pool BIGINT string handling. Do not repoint the local P4/P5 experiment runners.
- Start with read-only HTTP checks using approved users and a known store. Check process health, sign-in and `/auth/me`, authorized category/product/inventory/history and media metadata reads, and a cross-scope denial. Verify a product read does not contain the media BLOB. Coordinate a minimal Administration regression and an Orders read/contract check if those routes are deployed.
- With separate write-smoke approval, use only an explicitly designated disposable tenant/store or a restored disposable copy. Create one category/product with zero opening stock, upload one small valid image, then perform one small positive adjustment followed by a byte-for-byte same-key replay. Verify a single movement, audit and receipt. If Owner/Orders agree, perform a reserved-floor check on an approved pre-staged fixture, or leave it to local evidence. Do not modify real customer orders, reserve live stock, or repurpose existing catalog rows.
- Prefer disposable-copy validation for rollback injection, concurrency and destructive checks. Do not run the local suites, high-volume benchmarks, delete-history operations, or failure-injection experiments on shared data. An adjusted fixture has movement history and a durable replay record. Do not force-delete it to tidy up. Agree on its retention/cleanup before any shared write smoke.

## 5. Stop and recovery

Each successful DDL can commit independently. If any statement fails or its result differs from the expected definition, stop the sequence and inspect the schema before deciding whether to resume. A normal transaction rollback does not undo the DDL sequence.

- **005:** leave the table installed while diagnosing. A reviewed drop needs approval and a media export or verified backup.
- **006:** leave the widened column in place where possible. Narrow only after a write pause and a verified full range check against signed INT, with a reviewed ALTER that preserves the nonzero CHECK.
- **007:** a reviewed reverse ALTER can remove only its two added checks. Any prior data remediation has its own backup and recovery plan.
- **008:** stop adjustment traffic before recovery. Preserve committed replay records and reconcile balance, movement, audit and replay state together. Dropping/recreating or purging receipts can make old retries apply twice. Coordinate actor erasure policy with Administration. Preserve normal product history protections. Coordinate stock/order writer lock order, price/currency semantics, and any later reservations with Orders and Transactions.
- Recover from the approved shared restore point only when necessary, with the owner coordinating unrelated team writes and validating data and application readiness before writes resume.

The deployment outcome above is operator-reported. This documentation update made no database connection or change.

## 6. Proposed minimal shared API smoke

**Approval gate.** The host and module owners must approve the endpoint, protected transport, test identities, fixture IDs, permitted writes, and retention before execution. Run against the reviewed MySQL-only API with search and outbox emission disabled. An approved read-only first pass can proceed independently of write approval. Use the P13.2 smoke's request shapes and assertions as references. Its harness provisions, injects failures, and cleans up an isolated restore, so keep that harness on the restore.

**Permissions and fixture isolation.** Use a dedicated owner or seller identity for a disposable tenant/store and a second authenticated identity with no membership there. The host provisions fixtures through approved Administration workflows. Use a unique run marker on each new fixture and record exact tenant, store, actor, product and category IDs. Use ordinary tenant-scoped API credentials and an API pool account with existing least-privilege SELECT and required INSERT/UPDATE/DELETE grants for the authorized paths, including audit and receipt writes. The verifier needs only fixture-scoped observations through the API or a host-operated read-only query. No smoke actor needs platform administrator access, DDL rights, or SQL cleanup privileges.

| Pass | Minimal checks and expected results |
|---|---|
| Read-only | Check health, sign-in and `/api/auth/me` for approved identities. Verify one scoped seller catalogue/inventory read succeeds, the nonmember gets 403, and a disposable store from another tenant used under the seller's own tenant path returns 404. Check the disposable store's public listing without touching real tenant data. |
| Approved reversible writes | Create a marker category and an inactive product with zero initial stock. Check scoped product and inventory reads and category deletion protection while referenced. If media is included, upload one small valid image and verify metadata and retrieval. Activate briefly only with approval of public exposure, confirm public newest listing, then deactivate. Delete the unreferenced zero-stock product through the API and delete the category after its last reference is gone. Verify absence of the product, inventory and media and preserve normal audit rows. |
| Separately approved adjustment | Use a second marker product with zero initial stock and a distinct preapproved retention plan. Apply +1 with one fresh idempotency key, replay the identical request with the same key, and check a single movement, audit entry and receipt alongside the expected balance. Reusing the key with a different payload should yield 409 if that check is included. Deactivate the product and retain its history and actor relationship. If the team requires zero residual business rows, omit this shared write and rely on the isolated adjustment evidence. |

**Stop and cleanup.** Stop on unexpected target, scope, status, or persisted state. Record fixture IDs, HTTP statuses, and fixture-only counts with credentials and unrelated rows excluded. After an ambiguous adjustment response, preserve the key and verify the receipt before any fresh write. Cleanup is limited to recorded fixtures through supported APIs. Keep audit, movements and receipts intact. Do not force-delete a history-bearing product, actor, store, or tenant, reset counters, truncate tables, disable FKs, or touch team carts, orders, reservations or search resources. Ask the owner to decide disposition if a fixture cannot be removed normally. No injected faults, concurrency workloads, checkout tests, or academic benchmarks are part of this smoke.

### Approved read-only smoke — execution checkpoint

Sign-in source inspection verified a user SELECT, bcrypt comparison, an in-process attempt limiter, and a signed JWT. Authentication and membership checks use SELECTs. No persistent login or session write is required by these paths. Registration is outside this smoke. No shared API probes or fresh target identity checks have run in this execution checkpoint. The earlier manual identity report and P13.2 restore results remain separate evidence.

The operator needs the host-approved MySQL TLS hostname and port, the trusted CA PEM, an existing read-only database account, and a consenting existing seller with an active membership in an approved store and no membership in the second approved tenant. The host should provide the two confirmed tenant/store pairs and public slug for the first store. Do not create accounts, rotate passwords, grant privileges, or substitute an unverified transport for this pass. If the host uses a tunnel, its approved route must still permit verification of the database TLS certificate identity.

From the repository root in an interactive WSL terminal with installed API dependencies, run:

```sh
python3 -B database/experiments/review-shared-api-readonly.py \
  docs/db102/evidence/shared-api-readonly-operator.json
```

Enter the supplied connection and fixture metadata at the prompts. Passwords and seller email are entered without echo. Configuration passes by pipe to one temporary process. The runner checks TLS identity, session encryption, schema, server, release, FK state, and the two store scopes before HTTP probes. It starts an ephemeral loopback API with a random JWT secret, Elasticsearch and outbox disabled, using a single read-only database transaction and a read-guarded adapter. It records only expected and actual HTTP status, counts where relevant, and sanitized failure phase and code. It closes the listener and database connection on completion. A mismatch stops the run. Share only the sanitized JSON. The write smoke still requires separate approval.
