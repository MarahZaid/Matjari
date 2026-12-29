# Matjari database schema: ERD and DDL

> [!WARNING]
> **Historical. The generated ERD and DDL do not show the deployed schema.** They were generated for migrations 001 to 011, before the release of 28 December 2026. Generate them again against the final deployed schema before the submission. Until then, do not present them as final.

## Differences from the deployed schema

The deployed state is recorded in [schema-after.json](../../docs/db102/final/evidence/final-50m/release/schema-after.json), including the `CREATE TABLE` text of the changed tables.

| Object | `matjari-schema.sql`, pages 01 to 08 | `matjari-schema-with-proposals.sql`, page 09 | Shared database |
|---|---|---|---|
| `ix_users_platform_role` (017) | Missing | Yes | **Yes** |
| `ix_orders_placed_report`, `ix_orders_store_report` (reduced 016) | Missing | Yes | **Yes** |
| `ix_orders_store_time` | Yes | Removed | **Removed** |
| `event_daily_counts`, `event_rollup_state` (018) | Missing | Yes | **Yes** |
| Other indexes of the original 016 | Missing | Yes | **No** |
| 019: three tables, one index | Missing | Yes | **No** |
| 004: two indexes | Yes | Yes | **No** |
| 020 | Missing | Missing | **No**, proposal |

Neither file equals the deployed schema.

## Generated files

| File | Contents |
|---|---|
| [ddl/matjari-schema.sql](ddl/matjari-schema.sql) | Full DDL. Creates the database from nothing |
| [erd/matjari-erd.pdf](erd/matjari-erd.pdf) | All diagrams in one PDF |
| [erd/matjari-erd.drawio](erd/matjari-erd.drawio) | The same diagrams, editable in draw.io (diagrams.net) |
| [DESIGN-REVIEW.md](DESIGN-REVIEW.md) | Known weaknesses of the design |
| [validation.json](validation.json) | Results of the checks below |

Every page is also a separate PDF and SVG in [erd](erd):

| Page | Shows | Paper |
|---|---|---|
| 01 Overview | All tables, key columns only. Best for slides | A3 |
| 02 Complete physical ERD | All tables with every column and data type | A1 |
| 03 Tenant isolation | Tenant tables and the foreign keys that carry `tenant_id` | A3 |
| 04 to 08 | One page per domain, with indexes, foreign keys and checks | A3 |
| 09 Proposed changes | Migrations 016 to 019 only | A3 |

## Three layers, kept apart

| Layer | Migrations | Where |
|---|---|---|
| **"Current" when generated** | 001 to 011 | `matjari-schema.sql`, pages 01 to 08 |
| **"Proposed" when generated** | Original 016 to 019. Of these, 017 and 018 are now deployed | `matjari-schema-with-proposals.sql`, page 09 |
| **Experimental** | Partitioned copy of `events` ([proposal](../completion/events-partition-proposal.sql)) | Not drawn: recommended to stay outside the application schema |

Numbers 012 to 015 are not used. The generated DDL files still say in their header that no partitioning DDL exists; that was true when they were generated and is corrected at the next build.

Migration 004 (two indexes) is part of the current files, but was missing on the shared server when it was last read on 28 December. Its indexes are marked `*` in the diagrams.

| | Current | With 016 to 019 |
|---|--:|--:|
| Tables | 23 | 28 |
| Columns | 182 | 200 |
| Foreign keys (relationships) | 29 | 29 |
| of these, with `tenant_id` | 16 | 16 |
| Unique constraints besides primary keys | 15 | 16 |
| Other indexes | 32 | 38 |
| CHECK constraints | 21 | 23 |

One more relationship exists only in the code (`product_search_outbox` to `products`); 019 would add two. They are drawn dashed and are not counted.

## How to read the diagrams

- Lines use crow's foot notation. The cardinality is calculated from the keys: "zero or one" on the child side means that its foreign key is unique, and on the parent side that the column may be NULL.
- The child side always starts at zero, because MySQL cannot require that, for example, an order has at least one line. The API does that.
- Every table carries a label: `TENANT` (belongs to one tenant), `TENANT OPTIONAL` (may be NULL), `TENANT VIA …` (through its parent) or `GLOBAL`.

## Create the database

```sh
mysql -u <account> -p < database/schema/ddl/matjari-schema.sql
```

The script creates a database named `matjari` and stops if one exists. It contains no `DROP`. The only rows are the nine store categories from migration 003.

## Checks

Each run starts private MySQL servers without a network connection and removes them afterwards.

| Check | MySQL 8.4.13 | MySQL 8.0.46 |
|---|---|---|
| DDL and migrations give the same schema: 325 objects now, 362 with proposals | Same | Same |
| `SHOW CREATE TABLE` of every table, and the reference rows | Same | Same |
| A second run stops instead of changing anything | Yes | Yes |
| 14 forbidden statements, such as a product in another tenant's store | All rejected | All rejected |
| API integration suite on a database made from the DDL | 7 of 7 | Not run |

## Generate again

Needs Node.js 20, a local MySQL 8.4 server program, `rsvg-convert`, and podman with the `mysql:8.0.46` image. `--api` also needs `npm ci --prefix apps/api` and `redis-server` or the `redis:7.4` image. It takes about a minute.

```sh
npm ci --prefix database/schema/tools
node database/schema/tools/build.mjs --api      # writes ddl, erd and validation.json
node database/schema/tools/build.mjs --check    # changes nothing; fails if the SQL, SVG or draw.io files are out of date
```

Do not edit the generated files by hand. Changes made in draw.io are lost at the next run, so save an edited copy under another name.

### After the final integration

**The build cannot produce the deployed schema yet.** It reads every numbered file of one folder, and `database/migrations` holds the original 016, while the reduced 016 lies in `database/releases/final-50m`. Setting the last number to 18 or 19 would therefore draw indexes that do not exist on the server. The options `--migrations=DIR --config=FILE --out=DIR` accept another folder: a copy with the reduced 016 in place of the original, and without 019. This was not tried. The team must also decide on 004.

1. Prepare such a folder with the final migration files.
2. In [schema.config.json](schema.config.json):
   - `layers`: set `current` to the last approved number. For the deployed schema this is 18, and only with the reduced 016. 020 cannot be included, because the tools do not support triggers and functions.
   - `pending` and `notDeployed`: remove what is settled.
   - `domains` and `descriptions`: add every new table.
3. Run the build and the check above.
4. Compare the result with the final server. This reads table definitions only, and the database owner should agree first:

   ```sh
   mysqldump --no-data --skip-comments --set-gtid-purged=OFF -h <host> -u <account> -p matjari_shared > server.sql
   ```

   The server has one table more, `db102_shared_seed_runs`. It is the bulk loader's record and does not belong in the ERD.

5. Update the tables of numbers in this file from `validation.json`.

The build stops with a message if a migration has no layer, a table has no domain, or a migration adds a view, trigger, routine or scheduled event.

This was rehearsed with a made-up partitioning migration for `events` and with 016 to 019 as current. That migration was a test and is not part of the project.

## What is still open

| Open point | Who | Effect on these files |
|---|---|---|
| 012 to 015 stay unused | Team | None; the merged branch has no such files |
| Partitioned copy of `events` (T06) | Team, instructor | None while it stays experimental. If it is adopted: one more table, and all 29 relationships stay |
| Generate again with 017, reduced 016 and 018 | Team | Two more tables and the index changes; see [differences](#differences-from-the-deployed-schema) |
| Tenant-based sharding (T06), a completed [isolated experiment](../../docs/db102/sharding/README.md) | – | None for these files. It has its own lab schema and is not deployed |
| Migration 004 on the shared server | Database owner | Remove the `*`, or remove the migration |
| Comparison with the final server | Database owner | Only the migrations were compared with the DDL. Indexes of the server are recorded, but were not compared with these files by a tool |
