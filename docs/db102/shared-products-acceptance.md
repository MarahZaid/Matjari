# Shared Products & Inventory acceptance — 2026-12-13

## Operator browser observations

The operator completed the walkthrough against the shared website using the approved merchant account in Form & Function. The following are operator-reported browser outcomes.

| Area | Observed pass |
|---|---|
| Categories | Create, edit, delete, duplicate slug rejection, and rejection when an inactive product still referenced the category. The referenced-delete scenario passed after the deployed compatibility fix. |
| Products and media | Create, edit, activate and deactivate. Upload, reorder, select primary, replace and delete images. Public product details and gallery. |
| Inventory | Restock, reduce, reject excessive reduction, and display movements. In Stock, Low Stock and Out of Stock transitions. Restocking restored availability. |
| Catalogue and search | Arabic and English relevance, currency and maximum-price filters, availability filtering, and name and price synchronization. Price sorting mode was exercised with a single product. Its ordering across multiple products remains unverified. |
| Isolation | Store isolation was observed in the browser UI. Authenticated cross-scope enforcement requires separate API evidence. |

The initial referenced-category DELETE returned HTTP 500 twice. The shared API logged `ER_ROW_IS_REFERENCED`, while the handler recognized the named-FK `ER_ROW_IS_REFERENCED_2` variant. The fix retains the locking and FK behavior and checks the scoped product reference on the legacy error. It returns 409 when confirmed, including for an inactive product, and preserves rollback and audit behavior. Nine focused DELETE checks passed after the fix, including a legacy error without a scoped product reference that must propagate. The operator reported a successful shared browser retest.

## Independent read-only verification

- **Fixture:** tenant 1, store 1, product 1, SKU `PI-TEST-HEADPHONES-001`, name PI-TEST Wireless Bluetooth Headphones Aurora, category PI-TEST Electronics, price **59.99 USD**, inactive. Inventory is **25 on hand, 0 reserved, 25 available**. Two WebP images remain, at positions 1 and 2.
- **History:** signed movements in insertion order were **+20, +10, −5, −20, −5, +25**. They sum to 25. There were five persisted adjustment receipts and five adjustment audit entries. Product audits also include one creation, four updates, three image uploads, and one each for reorder, replacement, and deletion.
- **Search:** all three product outbox revisions were delivered with acknowledged timestamps. Revisions 1 and 2 were upserts and revision 3 was a tombstone. The document read through the shared search alias had the exact padded revision 3 and `deleted=true`, matching MySQL. The Worker was running and its private log recorded delivered batches.
- **HTTP:** public product detail for the inactive fixture returned 404. Public relevance returned 200 without the fixture. Missing tokens for identity and scoped seller products returned 401. An invalid bearer token on scoped inventory returned 401. No authorized login token or password was available for independently replaying the merchant or admin authorization matrix. Previous mocked authorization tests and the browser report are separate evidence.

The independent checks did not modify data or access the browser's credentials. The product and its history remain intact. The running deployment's write policy was not changed during this verification. Any eventual change to the gate requires the operator's approval.

For a credential-backed follow-up, the operator can use the existing authenticated browser sessions without exporting tokens. Capture only statuses and scope outcomes: merchant GET for the approved catalogue and inventory should return 200; the same merchant against an approved tenant where they have no membership should return 403; a foreign store under the merchant's own tenant path should return 404. A platform admin without membership should also be denied the seller endpoint. Use only approved existing store IDs and share no full responses or bearer tokens.

## Release verification

The inventory UI previously left a confirmed adjustment message visible after a later rejected attempt. The UI now clears the old confirmation when a new adjustment or retry begins, before payload validation or dispatch, and displays a new confirmation only when that attempt is confirmed. The focused test exercises a success followed by a 409 and verifies the obsolete notice is cleared and recovery storage is consistent. The source fix and production build were verified. The currently running browser bundle was not replaced as part of release preparation.

Final regressions passed **265/265 backend** and **11/11 frontend** tests, with zero failures and skips. Frontend ESLint, Vite production build, and whitespace validation passed. Backend and frontend test suites use synthetic or mocked dependencies as applicable. No academic or real-database regression campaign was repeated.

The working-tree candidate scan checked for obvious private-key blocks, JWT literals, common access-token prefixes, literal secret assignments, dump markers, and generated or private candidate filenames. It found no matching candidate paths. This scan is heuristic and should be repeated against the exact staged PR. Keep ignored environment files and frontend build output out of Git. The UIs and API have existing cross-cutting changes for catalogue integration, audit handling, image processing, and login. Review that intended scope when staging. Shared MySQL 8.4, integrated checkout last-stock verification, and team-wide Orders/Events remain separately owned.
