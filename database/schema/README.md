# Matjari database schema: ERD and DDL

The final schema of the shared database `matjari_shared`, as recorded after the release of 28 December 2026: **26 tables, 197 columns and 29 foreign keys.**

> [!IMPORTANT]
> **Reconstructed from deployment records, then verified on the live server.** The schema was rebuilt on private MySQL servers from the migrations that the deployment records list. On 30 December 2026 it was compared with the running shared server, read only: **347 of 347 expected objects are equal, with no differences.** The account used cannot see triggers, routines or scheduled events, so their absence is not confirmed. See the [live verification](#live-verification).

| File | Content |
|---|---|
| [ddl/matjari-schema.sql](ddl/matjari-schema.sql) | Complete DDL. Creates the database from nothing |
| [erd/matjari-erd.pdf](erd/matjari-erd.pdf) | All nine diagrams in one vector PDF |
| [erd/matjari-erd.drawio](erd/matjari-erd.drawio) | The same diagrams, editable in draw.io (diagrams.net) |
| [deployed-manifest.json](deployed-manifest.json) | Which migrations are included, in which order, with SHA-256 hashes and evidence |
| [validation.json](validation.json) | Results of the last build |
| [live-verification.json](live-verification.json) | Result of the comparison with the shared server |
| [expected-metadata.json](expected-metadata.json) | Every table, column, key, index and check, for a comparison with a server |
| [DESIGN-REVIEW.md](DESIGN-REVIEW.md) | Known weaknesses of the design |
| [historical](historical/README.md) | Earlier diagrams and DDL. Not the deployed schema |

## Diagrams

Each page is also a separate PDF and SVG in [erd](erd), and a PNG in [erd/png](erd/png).

| Page | Shows | Paper |
|---|---|---|
| [01 Conceptual overview](erd/01-conceptual-overview.pdf) | All tables as entities with named relationships. **For the final report** | A4 |
| [02 Physical ERD](erd/02-physical-erd.pdf) | Every table, column, data type and key | A1 |
| [03 Tenant isolation](erd/03-tenant-isolation.pdf) | The keys that keep tenants apart | A3 |
| [04 Identity and tenancy](erd/04-identity.pdf) | Domain page | A3 |
| [05 Stores and catalogue](erd/05-catalogue.pdf) | Domain page | A3 |
| [06 Inventory](erd/06-inventory.pdf) | Domain page | A3 |
| [07 Shopping carts and checkout](erd/07-carts.pdf) | Domain page | A3 |
| [08 Orders and payments](erd/08-orders.pdf) | Domain page | A3 |
| [09 Analytics and operations](erd/09-operations.pdf) | Domain page | A3 |

Domain pages also list indexes, foreign keys with their delete rules, and checks.

**Notation**

- Relationships use crow's foot notation. The cardinality is calculated from the keys: the child side is "zero or one" if its foreign key is unique, and the parent side is "zero or one" if the column may be NULL.
- The child side always starts at zero, because MySQL cannot require, for example, that an order has a line. The API does that.
- Solid lines are foreign keys. Blue ones carry `tenant_id`.
- Dashed lines are logical references that only the application keeps. A dotted arrow marks calculated data. Neither is counted as a relationship.
- Each table is labelled `TENANT`, `TENANT OPTIONAL` (may be NULL), `TENANT VIA …` (through its parent) or `GLOBAL`.

## Schema in numbers

| | Count |
|---|--:|
| Tables | 26: 25 of the application and `db102_shared_seed_runs` |
| Columns | 197 |
| Foreign keys | 29, of which 16 carry `tenant_id` and 13 are composite |
| Delete rules | 21 `RESTRICT`, 5 `CASCADE`, 3 `SET NULL` |
| Indexes | 73: 26 primary keys, 15 unique constraints, 32 others |
| CHECK constraints | 22 |
| Views, triggers, routines, generated columns, partitions | 0 |

| Domain | Tables | Columns | Purpose |
|---|--:|--:|---|
| Identity and tenancy | 5 | 33 | `tenants`, `users`, `tenant_memberships` (who manages which tenant), `customers`, `customer_addresses` |
| Stores and catalogue | 7 | 62 | `stores`, `store_categories`, `store_media`, `categories`, `products`, `product_media`, and `product_search_outbox` (changes waiting for the search engine) |
| Inventory | 3 | 23 | `inventory` (current stock), `inventory_movements` (history), `inventory_adjustment_requests` (protection against repeated requests) |
| Shopping carts and checkout | 3 | 15 | `carts`, `cart_items`, `checkout_requests` (protection against repeated checkouts) |
| Orders and payments | 3 | 34 | `orders` (one per store and currency), `order_items` (with the price at purchase), `payments` |
| Analytics and operations | 5 | 30 | `events`, `event_daily_counts` and `event_rollup_state` (daily totals), `audit_logs`, `db102_shared_seed_runs` (checkpoint of the bulk loader) |

## Tenant isolation

All tenants share the same tables. The keys themselves keep their data apart, as [page 03](erd/03-tenant-isolation.pdf) shows:

1. `stores` has a unique key on `(tenant_id, id)`. `categories`, `products` and `orders` have one on `(tenant_id, store_id, id)`.
2. Child tables refer to the whole key. An order line, for example, uses the same `tenant_id` and `store_id` for its order and its product.
3. MySQL therefore rejects a row that combines two tenants, even if the API had a bug.

**Limits.** The keys prevent mixed rows, not reads: the API must still filter by tenant. `payments` has no `tenant_id` and belongs to a tenant through its order. `events` accepts an unknown tenant if the row names no store ([D1](DESIGN-REVIEW.md#missing-rules)).

## Deployed migrations

The [manifest](deployed-manifest.json) lists every step explicitly. The build stops if a file no longer has the recorded hash.

| Order | Step | Adds | Evidence |
|--:|---|---|---|
| 1–3 | 001, 002, 003 | Base tables, store images, store categories | [Ledger](../migration-ledger.md) |
| 4–9 | 005 to 010 | Product images, wider stock movements, product checks, repeat protection, search outbox, index for newest products | [Operator's record](../../docs/db102/product-schema-deployment.md) |
| 10 | 011 | `checkout_requests` | [Ledger](../migration-ledger.md) |
| 11 | `db102_shared_seed_runs` | Created by the [bulk loader](../../apps/api/scripts/shared-seed.mjs), not by a migration | [Server state before the release](../../docs/db102/final/evidence/final-50m/before/server-state.json) |
| 12 | 017 | `ix_users_platform_role` | [Release log](../../docs/db102/final/evidence/final-50m/release/apply.txt) |
| 13 | [016, reduced](../releases/final-50m/016_reduced_orders_report_indexes.sql) | Two report indexes on `orders`; removes `ix_orders_store_time` | Release log |
| 14 | 018 | `event_daily_counts`, `event_rollup_state` | Release log |

**Not included, because it was not deployed**

| Item | Reason |
|---|---|
| 004 | Never applied; its two indexes are absent from the recorded index list |
| 012 to 015 | Numbers never used |
| 016, original | Replaced by the reduced version |
| 019 | Deferred |
| 020 | Optional proposal, tested on private servers |
| Event partitioning, tenant-based sharding (T06) | Isolated experiments |

## Create the database

```sh
mysql -u <account> -p < database/schema/ddl/matjari-schema.sql
```

The script creates a database named `matjari` and stops if one exists. It contains no `DROP`. The only rows are the nine store categories of migration 003.

## Validation

Every build uses private, disposable MySQL servers without a network connection. Only the [live verification](#live-verification) contacted the shared server. Results of the last build, 30 December 2026:

| Check | MySQL 8.4.13 | MySQL 8.0.46 |
|---|---|---|
| Reconstruction equals the [recorded states](#what-the-evidence-covers) | 6 of 6 | 6 of 6 |
| Objects that were not deployed are absent | Yes | Yes |
| DDL runs, and equals the reconstruction in 347 compared objects | 0 differences | 0 differences |
| `SHOW CREATE TABLE` and the reference rows | Same | Same |
| A second run stops and changes nothing | Yes | Yes |
| Forbidden statements, such as a product in another tenant's store | 16 of 16 rejected | 16 of 16 rejected |
| API integration checks on a database made from the DDL | 7 of 7 passed | Not run |

8.0.46 is the version of the shared server. Eight more statements record rules that the database does **not** enforce; see the [design review](DESIGN-REVIEW.md#missing-rules).

**Diagrams.** After each build, all nine pages are read back from the SVG and draw.io files and compared with the executed DDL: tables, columns, types, keys, relationships and cardinalities. All are equal. Layout rules found no overlapping tables, clipped text, or lines through tables. A few lines cross: one on page 01, three on page 02, one on page 03. All pages were also inspected by eye at full size.

**Tests of the tools.** 8 of 8 pass. They include damaged diagrams, which must be rejected, eight kinds of schema change, which must be found, and accounts with limited rights on both MySQL versions.

### Live verification

Compared on 30 December 2026 (29 December, 22:07 UTC) with `matjari_shared` on MySQL 8.0.46, with the owner's approval. [Full report](live-verification.json).

| Group | Result |
|---|---|
| **Verified** | 26 tables, 197 columns, 73 indexes (26 primary keys, 15 unique constraints, 32 others), 29 foreign keys and 22 checks: 347 of 347 |
| Verified as absent | Further tables, views, partitions |
| **Differences** | None |
| **Not confirmed** | Triggers, routines, scheduled events. None is visible, but this account could not see them if they existed |

The comparison covers data types, defaults, nullability, character sets, the column order and direction of indexes, delete rules, and check expressions. All 16 foreign keys with `tenant_id` are equal, including the 13 composite ones.

It read metadata only, in read-only sessions. Table rows were not read, so the nine reference rows of `store_categories` were not compared. The result describes the moment of the comparison; a later change needs a new one.

### What the evidence covers

Before the live comparison, the reconstruction was checked against these records. They remain the evidence for the order of the migrations, which a finished schema does not show.

| Recorded state | What was compared |
|---|---|
| Backup of the shared database, restored on 12 December | Full definitions of 19 tables, after 003 |
| The same restored copy after 005 to 010 | Full definitions of 22 tables |
| Shared server after 010, counted by the operator | Numbers of tables, keys and constraints |
| Shared server before the release, 28 December | Names of 24 tables; names and columns of 69 indexes |
| Shared server after the release, 28 December | Names of 26 tables; names and columns of 73 indexes |
| The same reading | Full definitions of `orders`, `users`, `event_daily_counts`, `event_rollup_state` |

**Still not proven**

- The hashes of 002, 003 and 011 at the time they were applied were not recorded. Their result is verified on the server.
- The records do not list triggers, routines or scheduled events, and the live comparison could not see them. The schema files assume that there are none.

### Compare with the shared server

[compare-live.mjs](tools/compare-live.mjs) produced the result above. Every run against the shared server needs the database owner's approval.

```sh
node database/schema/tools/compare-live.mjs --defaults-file=<client.cnf> --database=matjari_shared --owner-approved --report=comparison.json
```

It reads metadata in a read-only session, never table rows.

**MySQL hides metadata from accounts without the matching privilege.** With `SELECT` only, a server with a trigger looks the same as one without. The script therefore first checks which privileges the account has, and its report has three groups:

| Group in the report | Meaning |
|---|---|
| `verified` | Read from the server and equal to the expected schema |
| `differences` | Read from the server and different, or missing although the account would see it |
| `unconfirmed` | Not visible to this account, with the reason. Neither equal nor different |

| Claim about | Needs, on the whole schema |
|---|---|
| Tables, columns, keys, indexes, checks, views; no further tables | `SELECT` |
| No triggers | `TRIGGER` |
| No routines | `EXECUTE`, `CREATE ROUTINE` or `ALTER ROUTINE` |
| No scheduled events | `EVENT` |

These rights are not required. An account with `SELECT` only can verify all 347 expected objects; triggers, routines and scheduled events then stay unconfirmed. Rights through roles and overlapping schema grants count as not proven, so the claim can only be too small.

| Exit code | Result |
|--:|---|
| 0 | Everything verified, nothing hidden |
| 1 | Confirmed differences |
| 2 | Not compared |
| 3 | No difference seen, but something is unconfirmed |

## Generate again

Requirements: Node.js 20, MySQL 8.4 server and client programs, `rsvg-convert`, and Podman with the `mysql:8.0.46` image. `--api` also needs `npm ci --prefix apps/api` and either `redis-server` or the `redis:7.4` image. The tools have no npm dependencies. A build takes less than a minute.

```sh
node database/schema/tools/build.mjs --api      # writes the DDL, diagrams, metadata and validation.json
node database/schema/tools/build.mjs --check    # changes nothing; fails if a generated file is out of date
node --test database/schema/tools/test.mjs      # tests the tools
```

Do not edit generated files by hand. Save an edited draw.io copy under another name, or the next build replaces it.

**After a new migration is deployed:** add it to the [manifest](deployed-manifest.json) with its hash and evidence, give new tables a domain and description in [schema.config.json](schema.config.json), build again, and update the numbers here from `validation.json`.

## Differences from the earlier files

The [earlier files](historical/README.md) showed migrations 001 to 011.

| | Earlier | Now |
|---|--:|--:|
| Tables | 23 | 26 |
| Columns | 182 | 197 |
| Foreign keys | 29 | 29 |
| Unique constraints | 15 | 15 |
| Other indexes | 32 | 32 |
| CHECK constraints | 21 | 22 |

- **Added:** `event_daily_counts`, `event_rollup_state`, `db102_shared_seed_runs`, `ix_users_platform_role`, `ix_orders_placed_report`, `ix_orders_store_report`.
- **Removed:** `ix_orders_store_time`, and the two indexes of 004, `ix_audit_time_id` and `ix_stores_status_name_id`.
- **Diagrams:** the overview is new and fits on A4, carts and orders have separate pages, and the page of proposals is now historical.
