# Migrations 016 to 019: note for Shorouq and Alaa

**Status, 28 December 2026: proposals. Not yet discussed with either of you, and not applied to `matjari_shared`.** Please answer the questions at the end.

## Numbers

`origin` was checked on 28 December. No branch has a migration above 011, or a partitioning or bulk-load script.

| Number | Content | Tables |
|---|---|---|
| 012–015 | **Left free for you** | |
| [016](../../../database/migrations/016_proposed_t02_workload_indexes.sql) | Report, home page and price indexes. Replaces `ix_orders_store_time` and `ix_events_time` with wider versions | `products`, `orders`, `events` |
| [017](../../../database/migrations/017_proposed_users_role_lock_index.sql) | One index, so that admin actions stop locking every user | `users` |
| [018](../../../database/migrations/018_proposed_event_daily_counts.sql) | Daily event totals | Two new tables |
| [019](../../../database/migrations/019_proposed_product_search_words.sql) | Word index for product search | Three new tables, one index on `products` |

If you already use one of these numbers elsewhere, tell Marah; the files can be renumbered, because none has been applied.

## What touches your work

| Your work | Effect |
|---|---|
| T06, partitioning `events` by month | Compatible. 018 has no foreign key to `events`, and its results were tested on a copy partitioned by month. Partitioning needs the primary key `(id, event_time)` and no foreign keys on `events`. **Partition first, then apply 016 and 018**, so that the large index is built once |
| Deleting old event partitions | The daily totals keep the history. After that, never run `rebuild` for events: it would count again from what is left |
| T07, index experiments | 016 and 017 change index sizes and write speed on `orders`, `events`, `products` and `users`. Finish your "before" measurements first |
| Bulk load of 50 million rows | **Load first, then apply 016 to 019.** Loading into tables with fewer indexes is faster |
| `products.updated_at` in the load | Use realistic past dates. If every product carries the load time, search works but reads all products until the next refresh, two hours later or more |

## Order

1. Load the data, and partition if planned. Run `ANALYZE TABLE` on the large tables.
2. Marah takes the T01 and T02 "before" measurement, read only.
3. Marah releases the new API code. It works with the old schema.
4. Apply 016 and 017. **Never 016 before step 3.**
5. Apply 018 and 019. Then run [derived-data-grants.sql](../../../apps/api/docs/derived-data-grants.sql), if the API has its own account.
6. Fill the new tables: `node apps/api/scripts/derived-data.mjs refresh --approved`.
7. Run `verify --approved` with the same script, and `ANALYZE TABLE search_words, search_word_products, event_daily_counts`.
8. Schedule `refresh` at least once a day, after 01:00 server time. Search benefits from an hourly run.

Migrations 018 and 019 can also come before the new code; the old code ignores them.

## Questions

1. Are 016 to 019 free on your side, and what will 012 to 015 contain?
2. Will the final `events` table be partitioned, and before or after the load?
3. How much free disk space does the server have after the load?
4. When may the indexes be built? Building does not block reads or writes, but it loads the disk.
5. Who runs the daily refresh, and on which computer?
