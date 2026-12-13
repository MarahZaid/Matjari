# P6 public customer catalogue

P6 is complete for local implementation and verification. P6.2 passed
12 focused and 243 full mocked HTTP tests, with zero failures or skips.
P6.3 passed six real MySQL scenarios, with zero failures, one intentional
skip, zero unexecuted scenarios, and no runner errors. Fixture cleanup
was verified. [Public API contract](../MULTI_TENANCY_API.md#public-customer-catalogue)
[Original P6.3 evidence](evidence/p63-c56937ca8f3f4e0fade0683519c3ccb2.json)

## Local MySQL results

The evidence records MySQL `8.0.46-0ubuntu0.24.04.6` on `matjari_dev` via
`/var/run/mysqld/mysqld.sock` on `DESKTOP-FEQILQQ`. It records
`REPEATABLE READ`, autocommit, strict SQL mode, foreign-key checks enabled,
six InnoDB table definitions, and seven enforced product, inventory, and
media checks. Product name and description both used `utf8mb4_0900_ai_ci`.

All 69 recorded HTTP statuses matched expectations (50 × 200, 16 × 404,
3 × 400), and all 69 responses used `no-store`. Seven binary responses
recorded WebP content type and `nosniff`. The evidence has 66 successful
catalogue SQL events, one for each request other than the three validation
rejections, and no catalogue SQL errors. Counts below are recorded HTTP
requests. The evidence does not enumerate every JavaScript assertion.

| Scenario | Outcome | HTTP requests | Recorded result |
|---|---|---:|---|
| Eligibility and scope | Passed | 20 | Two tenants and five stores. Inactive products and products in suspended stores or tenants were withheld. Eligible empty collections returned 200. Hidden and absent store routes returned identical 404s. Filtering store 20 by store 21’s category returned an empty page. Wrong-store and wrong-tenant media pairings returned 404. |
| Currency, prices, availability | Passed | 9 | Mixed browsing returned USD and EUR prices as exact strings, including `0.00` and `99999999999.99`. Inclusive bounds matched the requested currency. Missing currency for a price filter and an above-range amount returned 400. Fixtures with positive available stock, all stock reserved, and no inventory returned `IN_STOCK`, `OUT_OF_STOCK`, and `UNKNOWN` respectively. |
| Collation and search | Passed | 10 | `CAFE` matched `Café`. Arabic and mixed-script queries matched the seeded text, and `DECAF` and `العربية` matched the description. Searches for `%`, `_`, `!`, and `50%_!` returned only the literal match. SQL-like input returned no matches. |
| Keyset traversal | Passed | 13 | Newest returned product IDs 87, 86, 85. Name and ascending price returned 85, 86, and descending price returned 86, 85. Category ties returned 36, 37. Final pages returned null cursors, and a cursor reused for a different store returned 400. Recorded cursor tuples retained the `.007` timestamp and exact decimal string. |
| WebP and image visibility | Passed | 7 | Image 55 at position 2 was primary ahead of image 54 at position 4. Product 87 had a null primary and an empty gallery despite its legacy URL. The 64-byte fixture matched the expected WebP bytes and passed the runner’s Sharp format check. Deactivation hid detail and media. Reactivation restored the same digest. |
| Independent reads during writes | Passed | 10 | Connection 45 completed public reads during two open write transactions on connection 44. Both stock visibility and image digest changed only after commit. The later rollback preserved the committed values. |
| Stored BIGINT above JavaScript’s safe range | Intentionally skipped | 0 | Deferred to an isolated P9 benchmark database. Only normal generated fixture IDs were used. Exact upper-range IDs remain covered by the mocked suite. |

### Transaction sequence and cleanup

At events 153–161, connection 44 opened the transaction and staged an
inventory balance of 2 on hand and 2 reserved plus a replacement image.
Connection 45 still returned `IN_STOCK` and the original 64-byte image
while the transaction was open. After commit, events 163 and 165 returned
`OUT_OF_STOCK` and the 68-byte image whose digest matched the writer’s
staged digest. At events 166–177, connection 45 returned that same committed
stock state and image before and after the rollback of a staged restock and
image change. These are committed-state observations across independent
connections. The run did not sample Performance Schema lock waits, exercise
seller write endpoints in this scenario, or establish a load benchmark.

Cleanup committed at event 185. The six deletion counts matched all 26
recorded inserts: two tenants, five stores, four categories, seven products,
two inventory rows, and six media rows. The verification on connection 44
returned zero for each table’s captured fixture keys and both tenant and
store marker checks. These checks cover the run’s fixtures.

## MySQL read shapes

All five routes use one ordinary read statement per response. The following
shapes are the baseline for later plan and cost comparisons.

| Workload | Query shape and candidate existing access paths |
|---|---|
| Global and store product pages | Join eligible stores and tenants to active products. Left join category and inventory on their complete tenant/store/product relationships. Apply bound filters and keyset predicate, order by native sort columns and numeric ID, and bound the page to limit + 1. Use a scoped scalar media lookup ordered by position on the bounded page. Global browse can use product/store primary and scoped keys or scan. Store browse can use `uq_stores_slug` and `ix_products_store_active`. An exact category can use `ix_products_category`. |
| Eligible empty store | Anchor the page on the eligible store CTE with a left join to the bounded page. An eligible store with no matches yields a null product or category ID sentinel. No eligible anchor yields zero rows. |
| Store category discovery | Use the store anchor, scoped category rows, and a correlated `EXISTS` for an active product with the same tenant, store and category ID. Apply category-name/numeric-ID keyset order. The scoped category key and product category index can help. |
| Detail | Resolve by product primary key through live eligibility. Join category and inventory by scoped keys and left join the ordered media metadata by `uq_product_media_scope_position`. At most five media positions exist and images contain no BLOB projection. |
| Media | Resolve exact product and image IDs and match all three product scope columns before returning the one requested BLOB. The identifier and scoped keys support these lookups. |

Inventory has the product primary key and `ix_inventory_scope`. Category scope
is backed by `uq_categories_scope_id`. Collections and detail avoid application
N+1 queries. The binary route alone selects image bytes. Migration **005**
is required even for products without media because catalogue SQL references
`product_media`. The shared deployment of 005–008 is explicitly deferred.

The keyset comparison is `sort_value op value OR (sort_value = value AND id op id)`,
where `op` is greater-than for ascending and less-than for descending. The SQL
uses typed unsigned, decimal, and millisecond DATETIME comparisons as needed.
Name comparisons and ordering use the same native collation. Cursors are
bounded, canonical, versioned positions with a fingerprint of route, store,
sort, and normalized filters. Page size can change between requests. Cursors
grant no access and the SQL rechecks visibility on every request. Inserts,
updates, and deactivation can change results between pages.

Search uses parameterized `LIKE` on name and description with an explicit
`!` escape, so customer input containing `%`, `_`, or `!` is literal.
Search semantics follow the columns' collation. Cross-store price filtering
or sorting requires one product currency and performs no conversion.
Availability is derived from the scoped committed inventory row, including
reserved quantities in the calculation without exposing either balance.
The legacy image URL remains private. The mutable WebP URLs use no-store.

## DB102 verification map

| Topic | Mocked or real evidence | Deferred measurements |
|---|---|---|
| T01 | Mocks checked projections and bound predicates. MySQL verified the sampled Arabic, English, and mixed-script matches, literal wildcard behavior, and price and availability filters. | Use the baseline queries with representative store/global data and `EXPLAIN ANALYZE`. Measure leading-wildcard and computed availability costs. |
| T02 | Mocks checked sort directions and exact cursor tuples. MySQL verified deterministic product and category traversal over ties and cross-store cursor rejection. | Measure index selection, filesort, rows examined, and page depth. Real stored upper-range BIGINTs are deferred to isolated P9. |
| T03 | Mocks checked complete scoped SQL predicates. MySQL verified public eligibility, scoped category and media results, empty-store behavior, and migration 005 media access in the fixture schema. | Shared deployment and large-scale tenant workloads are pending. |
| T04 | Each SQL-backed HTTP response logged one successful SQL event. Independent MySQL reads verified committed availability and image bytes before and after commit and rollback. | Wider isolation and durability experiments are separate. |
| T05 | MySQL reader and writer IDs and event ordering establish overlap for the catalogue reads with fixture inventory and media writes. | Lock-wait telemetry, load tests, checkout reservations, and overselling are outside this evidence. |

Global queries can scan and sort more rows than a page returns. Keyset
pagination bounds delivery and avoids offsets but does not bound rows examined.
Keep these shapes as baselines when comparing eventual P8 search. A future
search index may supply candidate IDs. MySQL must still decide scoped
eligibility and current availability. P7 frontend integration, P8
Elasticsearch, shared deployment, and checkout remain separate work.
MySQL 8.4 compatibility for this catalogue has not been verified.

## Operator run

After approval, run from the repository root using the existing API
dependencies, Node 22, and the authorized local `matjari_dev_user` account:

```bash
(
  set +x
  IFS= read -r -s -p 'Local matjari_dev_user password: ' p63_password || exit 1
  printf '\n' >&2
  printf '%s' "$p63_password" | node database/experiments/review-public-catalogue.mjs
)
```

The password goes through stdin without a newline. The runner fixes the Unix
socket to `/run/mysqld/mysqld.sock` and verifies `matjari_dev`, the expected
local host, MySQL 8.0.46, the authorized account, foreign-key checks,
autocommit, strict SQL mode, the six fixture tables, and the recorded local
search collation before writes. It uses an ephemeral loopback API listener, a
dedicated read-only SQL session for catalogue requests and a separate fixture
writer. It does not load application database configuration or execute DDL.

Evidence is exclusive-created at `docs/db102/evidence/p63-<run-id>.json`.
Expect six scenarios and one explicit skip for the stored above-safe-integer
fixture. That fixture requires a separately approved disposable benchmark
database. This runner never sets or resets any AUTO_INCREMENT counter.
Normal inserts consume normal sequence values even when fixtures are deleted
or an insert rolls back. Exact upper-range BIGINT strings are covered by
mocked HTTP and cursor assertions.

Evidence includes environment and schema, case status and expected HTTP
results, response bodies or binary digests, transaction events with connection
IDs, and counts from cleanup verification. Cleanup deletes only captured
fixture keys, in dependency order, and verifies all six tables plus tenant and
store markers. A nonzero exit or unverified cleanup requires evidence review
before another run. Abrupt process termination can bypass cleanup.
