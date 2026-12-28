# Matjari database schema: ERD and DDL

**Status, 28 December 2026: ready for migrations 001 to 011, not final.** The final dataset is loaded, but 016 to 019 are not decided; see [what is open](#what-is-still-open).

## Submission files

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
| **Current** | 001 to 011 | `matjari-schema.sql`, pages 01 to 08 |
| **Proposed**, not approved | 016 to 019 | `matjari-schema-with-proposals.sql`, page 09 |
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

The project specification asks for MySQL 8.4; the shared server runs 8.0.46. The DDL gives the same schema on both.

## Generate again

Needs Node.js 20, a local MySQL 8.4 server program, `rsvg-convert`, and podman with the `mysql:8.0.46` image. `--api` also needs `npm ci --prefix apps/api` and `redis-server` or the `redis:7.4` image. It takes about a minute.

```sh
npm ci --prefix database/schema/tools
node database/schema/tools/build.mjs --api      # writes ddl, erd and validation.json
node database/schema/tools/build.mjs --check    # changes nothing; fails if the SQL, SVG or draw.io files are out of date
```

Do not edit the generated files by hand. Changes made in draw.io are lost at the next run, so save an edited copy under another name.

### After the final integration

1. Put the final migration files in `database/migrations`.
2. In [schema.config.json](schema.config.json):
   - `layers`: set `current` to the last approved number. If 016 to 019 are approved, use `"to": 19` and remove `proposed`. If 019 is not approved, use `"to": 18` and keep 019 as `proposed`.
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
| Approval of 016 to 019 | Shorouq and Alaa | Five tables and the index changes move into the current schema |
| Migration 004 on the shared server | Alaa and Shorouq | Remove the `*`, or remove the migration |
| Comparison with the final server | Database owner | Only the migrations were compared, not the server itself |
