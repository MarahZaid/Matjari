# P4.2 — Product media backend and mocked verification

The [seller media API](../MULTI_TENANCY_API.md#seller-product-media) uses the existing [migration 005](../../database/migrations/005_proposed_product_media.sql). Existing product CRUD and the legacy `image_url` compatibility field are retained. This phase adds seller-scoped reads and writes. Public media access and frontend use remain separate.

| DB102 topic | Implementation |
|---|---|
| T01 | Collection queries project image metadata and byte counts without transferring BLOB contents. Product list queries remain unchanged. An individual read returns one BLOB. Compaction moves positions without reading image bytes. |
| T02 | Media uses the existing scoped unique position key. Metadata queries order within the product scope. No index or performance measurement was added. |
| T03 | Authenticated queries scope media by tenant, store and product. The FK and five legal, unique positions are the final database guards. Decoding and MIME checks run in the application, while stored type and size have DB checks. |
| T04 | Replacement, reordering, deletion, and their audits commit or roll back together. Deletion compacts in increasing position order so each update moves a row into an available slot. |
| T05 | Mutations reuse user → tenant → membership → store → product, followed by media locks. Authorization is rechecked. Processing occurs before the first write lock. The product lock serializes allocation with other media mutations and product deletion, with final FK and uniqueness enforcement. Deadlock retries reuse prepared image bytes. |

At full capacity a permutation has no legal spare position. For a changed reorder, the transaction locks and stages the product’s media bytes and timestamp strings, deletes only that scoped set, and reinserts the same IDs, bytes and timestamps at positions 1–5 or the corresponding shorter range. Every statement respects the FK, unique position and CHECK constraints. The in-process staging set is bounded by five 256 KiB images. The current schema has no inbound FK to a media ID. Review the strategy if such a dependency is introduced.

The Sharp tests generate local image fixtures and exercise real decoding, orientation, aspect ratio, animation rejection, input pixel limits, alpha and stored-size enforcement. Mocked HTTP tests assert SQL parameters, query order, retry and transaction outcomes with fake DB connections. An injected slot conflict or FK error exercises HTTP handling, while actual InnoDB scheduling and visibility need separate evidence.

## P4.3 real database verification scope

Use an approved isolated MySQL target with 005–007 applied. Confirm the real HTTP flow, exact IDs through the driver, WebP BLOB round-trip, full-capacity reorder with content and identity preservation, increasing-order compaction, and stage rollback on mid-reinsert or audit failure. Verify races in both orders for the final upload slot and product deletion versus upload, and read visibility during reorder. Verify P4.1 atomic product/stock creation, deletion guards, and currency behavior on the same isolated target. Reuse the local socket/test fixture patterns and retain separate evidence. MySQL 8.4 and shared deployment remain unverified. Existing P3.5 deferrals remain in the [products and inventory checklist](products-inventory-checklist.md).

## P4.2 verification results

| Command | Passed | Failed | Skipped |
|---|---:|---:|---:|
| `node --test apps/api/tests/product-media.test.js` | 53 | 0 | 0 |
| `npm --prefix apps/api test` | 178 | 0 | 0 |

The full run includes the existing 125 tests, including store-cover, category, product, and administration regressions. These mocked suites made no MySQL connection. The later [P4.3 final operator run](products-media-integration.md#final-operator-results-and-p4-closure) verified real WebP round-trip, full-capacity reorder, audit rollback, concurrent capacity and deletion behavior, and fixture cleanup. Metadata returns numeric byte lengths and retains exact string IDs.
