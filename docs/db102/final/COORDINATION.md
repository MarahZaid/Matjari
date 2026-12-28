# Migrations 016 to 019: note for Shorouq and Alaa

**Status, 28 December 2026: proposals, not approved.** The final dataset is loaded. The row counts taken after the load show none of the tables of 018 and 019 on `matjari_shared` ([counts](../database-completion/evidence/shared-final-counts.txt)). Please answer the questions at the end.

## Numbers

Shorouq's branch `feature/database-completion` is merged up to `a40535e`. It adds a loader, a control table and a partitioning proposal, but no migration file.

| Number | Content | Tables |
|---|---|---|
| 012–015 | **Not used.** The merged branch contains no such files | |
| [016](../../../database/migrations/016_proposed_t02_workload_indexes.sql) | Report, home page and price indexes. Replaces `ix_orders_store_time` and `ix_events_time` with wider versions | `products`, `orders`, `events` |
| [017](../../../database/migrations/017_proposed_users_role_lock_index.sql) | One index, so that admin actions stop locking every user | `users` |
| [018](../../../database/migrations/018_proposed_event_daily_counts.sql) | Daily event totals | Two new tables |
| [019](../../../database/migrations/019_proposed_product_search_words.sql) | Word index for product search | Three new tables, one index on `products` |

If you already use one of these numbers elsewhere, tell Marah; the files can be renumbered, because none has been applied.

## What touches your work

| Your work | Effect |
|---|---|
| T06, partitioned copy of events | Independent. The [proposal](../../../database/completion/events-partition-proposal.sql) leaves `events` and its foreign keys unchanged, so 016 and 018 need no special order. Its index `(event_time, event_type)` is the same as the one 016 adds to `events`. Recommendation: [keep it experimental](../database-completion/README.md#recommendation-keep-the-projection-experimental) |
| Partitioning `events` itself, if it is ever chosen | Needs the primary key `(id, event_time)` and no foreign keys on `events`. 018 was tested on such a copy. After deleting old partitions, never run `rebuild` for events: the daily totals would be counted again from what is left |
| T07, index experiments | 016 and 017 change index sizes and write speed on `orders`, `events`, `products` and `users`. Finish your "before" measurements first |
| Bulk load of 50 million rows | Done, before 016 to 019 as planned. The control table `db102_shared_seed_runs` and the lock `matjari_shared:db102_seed` share no name with 016 to 019 or with `derived-data.mjs` |
| `products.updated_at` in the load | The loader writes 2025-12-01, so the first `refresh` indexes all loaded products at once. If products with old dates are ever loaded **after** a refresh, the word index misses them until `rebuild` is run |

## Order

> **Superseded for the deployment, 28 December 2026.** The baseline selected a smaller release: a reduced 016, 017 and 018. Follow [RELEASE-50M.md](RELEASE-50M.md). **Do not apply the original 016 or 019 to the shared database.**

1. Done: the data is loaded. Still needed: the backup after the load, and `ANALYZE TABLE` on the large tables.
2. Marah takes the T01 and T02 "before" measurement, read only.
3. Marah releases the new API code. It works with the old schema.
4. Apply 016 and 017. **Never 016 before step 3.**
5. Apply 018. Decide on 019 after measuring: the final catalogue has 12,002 products, and in the local tests every search stayed below 2 s with 100,000. Then run [derived-data-grants.sql](../../../apps/api/docs/derived-data-grants.sql), if the API has its own account; without 019, only its first two `GRANT` lines.
6. Fill the new tables: `node apps/api/scripts/derived-data.mjs refresh --approved`. Without 019, add `events` at the end.
7. Run `verify --approved` with the same script, and `ANALYZE TABLE` on the new tables.
8. Schedule `refresh` at least once a day, after 01:00 server time. Search benefits from an hourly run.

The exact commands are in [FINAL-DATASET.md](FINAL-DATASET.md). Migrations 018 and 019 can also come before the new code; the old code ignores them.

## Questions

1. Do 012 to 015 stay unused?
2. Does the partitioned copy of `events` stay experimental?
3. About 121 GiB were free on the Windows drive after the load. Is that still so, and is it the drive MySQL uses for temporary files?
4. When may the indexes be built? Building does not block reads or writes, but it loads the disk.
5. Who runs the daily refresh, and on which computer?
