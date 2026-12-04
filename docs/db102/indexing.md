# Index review

Review is against migrations 001–003 applied to the isolated database, not the unknown current shared schema. Raw definitions, cardinality estimates, per-index pages and Performance Schema counters are in [run.json](evidence/run.json). InnoDB appends the primary key to secondary indexes. All secondary indexes consume space, increase insert/delete work and redo, and may increase update cost when indexed columns change; uniqueness also imposes checks and potential contention. Page counts include allocation overhead and vary with distribution and fill. Do not drop anything based on this synthetic run.

| Table / index | Why it exists, benefit, cost or qualification |
|---|---|
| `tenants` PRIMARY(id), unique slug | PK joins/FKs; slug uniqueness and lookup. Slug changes update its secondary tree. |
| `users` PRIMARY(id), unique email | Authentication and identity uniqueness; email updates cost a unique check/write. Leading-wildcard name/email search cannot seek by this index. |
| `tenant_memberships` PRIMARY(tenant_id,user_id), `ix_memberships_user(user_id)` | Tenant-local membership, uniqueness and FK; reverse user lookup and user FK. Both paths and the clustered primary key add maintenance to changes. |
| `stores` PRIMARY(id), unique slug | Fast identity and global public slug lookup, enforce slug uniqueness. |
| `stores` unique `(tenant_id,id)` | Tenant-leading lookup and the referenced composite key for tenant-scoped FKs, including media. Globally unique id makes its uniqueness mathematically redundant, but its composite reference and left-prefix access matter: do not drop on that basis. |
| `stores` `(tenant_id,status)` | Tenant/status lookup and FK-compatible left prefix. It overlaps tenant-first access with the unique key but status adds filtering; not identical. |
| `stores` `(store_category_id,status,id)` | Category filter and FK, with status filtering; `id` is also an implicit PK suffix in InnoDB, so explicit trailing id may be physically redundant but requires SHOW CREATE/plan verification on the real version before any change. |
| `audit_logs` PRIMARY(id), `(tenant_id,created_at)`, `(actor_user_id,created_at)` | PK and FK indexes; tenant or actor plus time filters. Neither begins with time alone, so unfiltered recent audits sort/scan. Each append writes multiple trees. |
| `store_media` PRIMARY(tenant_id,store_id) | One cover per store and tenant-scoped FK to stores, without a separate secondary tree. Image payload dominates storage and replication. |
| `store_categories` PRIMARY(id), unique slug | Small global lookup, FK and slug uniqueness; write/storage overhead is minor at nine rows. |

## Measured candidates and trade-offs

The isolated run creates `(created_at,id)` on audit and `(status,name,id)` on stores *after* the baseline plans, using temporary index names. Each occupied 97 × 16,384-byte pages (1,589,248 bytes) in this run; the corresponding table secondary-index totals increased by the same amount. These are approximate allocated sizes for 50,000 audits and 30,000 stores, not per-row production predictions. Every new audit append and every store insert/delete or status/name update must maintain an extra B-tree; write throughput and tail latency were not separately measured. `id` is already a suffix of an InnoDB secondary index, so investigate whether the explicit column is needed for portability and plan shape before rollout. No index was installed in any shared environment; the [proposal](../../database/migrations/004_proposed_db102_query_indexes.sql) is for owner review.

The unfiltered first audit page and first name-sorted directory page became faster in this synthetic dataset, but exact substring counts remain scans and may worsen due to plan selection. See [measurements](results.md) and the actual EXPLAIN trees. `%term%` is not a normal B-tree prefix lookup; changing search semantics or introducing a search service/full-text index requires separate design and validation. Exact counts, deep offsets, unpaginated admin lists and the tenant-store list still grow with data size. Rebenchmark categories, newest sorting, skew, concurrent writes, realistic text and actual page depths before adoption.

## Redundancy and usage

The listed keys have no identical declared column sequence in migrations 001–003. Left-prefix overlap and implicit PK suffixes are candidates for further review, not proof of removability; FKs, uniqueness, sort direction and workloads matter. The recorded `performance_schema.table_io_waits_summary_by_index_usage` counters cover only this brief synthetic test since the final restart and enabled instrumentation; zero means *not observed*, not unused in production. Shared-schema inventory and a representative observation window were intentionally not collected. Review live `SHOW INDEX`, `sys.schema_unused_indexes` and `sys.schema_redundant_indexes` with the database owner over a representative uptime, verify FKs and usage, then consider invisible-index trials before any separately approved removal.
