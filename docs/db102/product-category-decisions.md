# Product category backend decisions D39–D46

| Decision | Implementation |
|---|---|
| D39 | Store suspension permits management. Active user and tenant membership are required. |
| D40 | Reuse authentication, membership, and the transactional membership recheck. Validate route IDs before scope-dependent SQL. The list query rechecks authorization and distinguishes missing and empty stores in one query. |
| D41–D43 | Validate trimmed names by Unicode code point and reject lone UTF-16 surrogates. Slug generation applies NFKD, removes marks, and converts to lowercase ASCII segments. An empty result uses a bounded UUID fallback. Names and slugs are independently editable. The database unique key resolves collisions. |
| D44 | List only categories within the authorized route scope, ordered by name and ID. No pagination or product join. |
| D45 | Delete the scoped category under lock. Translate a restrictive child FK conflict from the delete to HTTP 409. Leave existing assignments alone. Respond with 204 after commit. |
| D46 | The write and audit are atomic. The admin API allowlists the category actions, a valid string store ID, and the field names `name` and `slug` on updates. |

Mutation lock order is user → tenant → membership → store → category. POST locks the store before inserting the new category. The existing transaction helper can retry deadlock victims. Holding the tenant and store locks can serialize unrelated seller writes in the same tenant, and future product category assignments need compatible lock ordering. The product FK remains the final integrity check for a concurrent assignment and delete.

The creation path reads `CAST(LAST_INSERT_ID() AS CHAR)` on the inserting connection to retain the full unsigned ID range without depending on numeric conversion of the driver result header. An ASCII name-derived slug conflict returns 409 and leaves the choice of a new custom slug to the caller. UUID retries apply only to the empty-slug fallback. Audit details contain no category names or slug values.

P3.3 was verified offline. P3.4 mock API testing passed, and P3.5 real MySQL testing was partially verified. P3.6 records the automated results, operator-reported manual experiment, and deferred scenarios in the [category testing report](product-category-tests.md).
