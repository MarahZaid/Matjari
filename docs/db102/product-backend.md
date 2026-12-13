# P4.1 — Products backend and mocked verification

The [seller products API](../MULTI_TENANCY_API.md#seller-products) uses MySQL as the source of truth. Products are inactive by default, use exact decimal prices in the current store currency on creation, and are scoped to one tenant and store. Category assignments remain optional. Management lists include both active and inactive products unless filtered. Future public catalog visibility, including out-of-stock display and purchase eligibility, belongs to catalog and checkout work.

| DB102 topic | Implementation | Future evidence |
|---|---|---|
| T01 | A bounded, single list query joins the scoped store, products and inventory. It fetches one extra row for the next cursor and performs no per-product queries. | Measure common filter combinations on representative store sizes and report latency and rows examined. |
| T02 | Numeric keyset predicates use the product ID and optional equality conditions use existing scope/category/active keys. The code casts cursor parameters, leaving indexed columns bare. No index was added. | Compare actual list plans with `EXPLAIN ANALYZE` and assess read/storage/write trade-offs before proposing indexes. |
| T03 | Explicit tenant/store predicates and composite FKs enforce ownership and product-to-category scope. The unique store/SKU key arbitrates duplicate writes. SQL text casts preserve ID and decimal representations. | Exercise actual driver bindings, collations, scoped FKs, and SKU conflicts on an isolated target. |
| T04 | Product, inventory, initial movement when positive, and audit commit atomically. Product edits cannot change quantities. Deletion locks and checks inventory, rejects protected references, and deletes the inventory row, product, and audit in one transaction. | Verify actual rollback and committed state under injected errors, with both 0 and maximum initial stock where the migration is installed. |
| T05 | Write locks follow user → tenant → membership → store → product for existing items. Category assignment takes a scoped shared category lock after the store and, for PATCH, after the product. Deletion takes the inventory lock and scoped current reference checks after the product. The transaction helper retries deadlock victims up to three total attempts. | Verify concurrent assignment/deletion, product deletion versus a new business reference or stock mutation, and lock behavior under contention. Coordinate lock ordering for checkout and future stock writers. |

Deletion retains restrictive FKs as the final arbiter, including when independent writers bypass the API lock protocol. It removes only the empty inventory row explicitly and leaves business history untouched. If the installed media table has the approved cascade, the database handles media cleanup. Missing inventory blocks hard deletion until reconciled. Existing store currency can change independently of stored product currency. The API guards repricing against that mismatch without assigning a new denomination to an existing amount.

Mocked HTTP tests exercise the real handler and transaction control flow against a fake SQL adapter. They do not establish MySQL syntax, locks, cascade behavior, actual rollback, or performance. P4.2 adds media processing and management; the first ordered image will be primary. P5 owns stock adjustments. Checkout reservation semantics and search integration remain out of scope.

## Mocked verification results

| Command | Passed | Failed | Skipped |
|---|---:|---:|---:|
| `node --test apps/api/tests/products.test.js` | 54 | 0 | 0 |
| `npm --prefix apps/api test` | 125 | 0 | 0 |

The full suite includes the previous 71 backend tests. The product tests cover exact bound IDs and prices, keyset pagination, scopes, currency mismatch and drift, zero and maximum initial quantities, mutations and audit failures, protected references and late FK conflicts, commit failure, and bounded deadlock retry. These mocked suites made no MySQL connection. The later [P4.3 final operator run](products-media-integration.md#final-operator-results-and-p4-closure) verified the real product and media HTTP paths on local MySQL 8.0.46, including atomic opening stock, protected deletion, and independent-connection visibility.
