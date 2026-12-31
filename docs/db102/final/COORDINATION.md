# Migrations 012 to 020: numbers, decisions and dependencies

**Status, 31 December 2026: settled for 016 to 019.** On 28 December, 017, a [reduced 016](../../../database/releases/final-50m/016_reduced_orders_report_indexes.sql) and 018 were applied to `matjari_shared` ([record](evidence/final-50m/release/README.md)). The original 016 and 019 were not applied. Proposal 020 was evaluated on a disposable full-scale database and is not deployed. The sections "Effects on other work" and "Order" describe the plan before the release.

## Numbers

| Number | Content | Tables | Shared database |
|---|---|---|---|
| 012–015 | **Not used.** No such files exist | | – |
| [016](../../../database/migrations/016_proposed_t02_workload_indexes.sql) | Report, home page and price indexes. Replaces `ix_orders_store_time` and `ix_events_time` with wider versions | `products`, `orders`, `events` | **Not applied** |
| [016 reduced](../../../database/releases/final-50m/016_reduced_orders_report_indexes.sql) | Only the two report indexes on `orders`; replaces `ix_orders_store_time` | `orders` | **Applied** |
| [017](../../../database/migrations/017_proposed_users_role_lock_index.sql) | One index, so that admin actions stop locking every user | `users` | **Applied** |
| [018](../../../database/migrations/018_proposed_event_daily_counts.sql) | Daily event totals | Two new tables | **Applied** and filled |
| [019](../../../database/migrations/019_proposed_product_search_words.sql) | Word index for product search | Three new tables, one index on `products` | **Not applied** |
| [020](../../../database/releases/advanced-report-optimization/020_order_report_totals.sql) | Daily order totals, five triggers, one function | Four new tables | **Not applied**, optional proposal |

017, the reduced 016 and 018 must keep their numbers, because they are applied. Never apply the original 016 as well.

## Effects on other work

| Work | Effect |
|---|---|
| T06, partitioned copy of events | Independent. The [proposal](../../../database/completion/events-partition-proposal.sql) leaves `events` and its foreign keys unchanged, so 016 and 018 need no special order. Its index `(event_time, event_type)` is the same as the one 016 adds to `events`. Recommendation: [keep it experimental](../database-completion/README.md#recommendation-keep-the-projection-experimental) |
| Partitioning `events` itself, if it is ever chosen | Needs the primary key `(id, event_time)` and no foreign keys on `events`. 018 was tested on such a copy. After deleting old partitions, never run `rebuild` for events: the daily totals would be counted again from what is left |
| T07, index experiments | 016 and 017 change index sizes and write speed on `orders`, `events`, `products` and `users`. "Before" measurements have to be finished first |
| Bulk load of 50 million rows | Done, before 016 to 019 as planned. The control table `db102_shared_seed_runs` and the lock `matjari_shared:db102_seed` share no name with 016 to 019 or with `derived-data.mjs` |
| `products.updated_at` in the load | The loader writes 2025-12-01, so the first `refresh` indexes all loaded products at once. If products with old dates are ever loaded **after** a refresh, the word index misses them until `rebuild` is run |

## Order

> **Superseded for the deployment, 28 December 2026.** The baseline selected a smaller release: a reduced 016, 017 and 018. Follow [RELEASE-50M.md](RELEASE-50M.md). **Do not apply the original 016 or 019 to the shared database.**

1. Done: the data is loaded.
2. Take the T01 and T02 "before" measurement, read only.
3. Release the new API code. It works with the old schema.
4. Apply 016 and 017. **Never 016 before step 3.**
5. Apply 018. Decide on 019 after measuring: the final catalogue has 12,002 products, and in the local tests every search stayed below 2 s with 100,000. Then run [derived-data-grants.sql](../../../apps/api/docs/derived-data-grants.sql), if the API has its own account; without 019, only its first two `GRANT` lines.
6. Fill the new tables: `node apps/api/scripts/derived-data.mjs refresh --approved`. Without 019, add `events` at the end.
7. Run `verify --approved` with the same script, and `ANALYZE TABLE` on the new tables.
8. Schedule `refresh` at least once a day, after 01:00 server time. Search benefits from an hourly run.

The exact commands are in [FINAL-DATASET.md](FINAL-DATASET.md). Migrations 018 and 019 can also come before the new code; the old code ignores them.

## Decisions and open points

State on 31 December 2026.

| Point | State |
|---|---|
| Numbers 012 to 015 | Unused. No file exists on `main` |
| Partitioned copy of `events` | Stays experimental, as recommended. Whether the course expects its use in the application is to be confirmed |
| Index builds | Done on 28 December 2026. Prerequisites that were not met: [release](RELEASE-50M.md#prerequisites) |
| Free disk space on the server | Not measured since the load |
| Restore of the post-load backup | Unverified at the release of 28 December. **Verified since:** [full isolated restore](../database-completion/evidence/t07-full-restore.md) on 29 December with 24 of 24 equal table counts, and all five [logical integrity checks](../database-completion/evidence/t07-restored-logical-verification.txt) passed on 30 December |
| Daily refresh of the totals of 018 | **Open:** no schedule, responsible person or computer is recorded |
| Proposal 020 | **Evaluated, not deployed.** On a disposable full-scale copy it brought merchant sales under the target, but six administrator analytics cases still miss it ([evaluation](evidence/full-scale-migration-020/README.md)). A deployment would need the owner's approval, a trigger account and a refresh schedule |
