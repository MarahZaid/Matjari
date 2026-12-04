# Final authorization and lock-order review

The store creation, edit and cover transactions now lock and recheck the user as active before locking the tenant and membership. Disabling a user and removing membership use the same user-row lock: whichever transaction obtains it first determines the order. A write already holding the lock may commit before disable/removal; a write whose recheck follows the committed disable/removal is rejected. Pre-transaction authentication alone does not provide this guarantee. Both `owner` and `seller` are permitted to manage stores; changing owner to seller therefore does not revoke store access. Membership removal does.

The relevant API lock order is user → tenant → membership → store → media/audit for store writes; membership administration first locks the ordered platform-admin set and then target user → tenant → membership. User-disable administration locks the admin set then target user. Store-status administration locks the admin set, reads the store's tenant ID, locks that tenant, then locks the store and rejects a changed tenant ID. This avoids adding a user-after-tenant cycle and avoids reversing tenant/store locks against a store update. Foreign-key, secondary-index, gap and external-writer locks can still deadlock. Whole-transaction retry remains limited to three attempts for 1213; 1205 and ambiguous failures are not retried. User and tenant locks serialize writes and may be hot.

## Real API and MySQL integration tests

The [focused test](../../database/experiments/review-store-authorization.mjs) started a fresh socket-only MySQL 8.4.13 server in a temporary directory with a private database and synthetic records. It made actual HTTP requests through the API. Its connection wrapper only gates real SQL before/after the user lock; it does not replace SQL or MySQL behavior. [Raw evidence](evidence/review-concurrency.json) records HTTP results, final rows, audits and Performance Schema lock waits.

| Forced ordering or check | Observed result |
|---|---|
| Disable commits after auth but before create's locking recheck | Disable 200; create 403; no store or store audit created. |
| Edit locks user before disable starts | Disable waits on `users` PRIMARY; edit and its audit commit first, then disable and its audit commit. |
| Membership removal commits before edit's locking recheck | Removal 200; edit 404; store unchanged; only membership audit. |
| Cover deletion locks user before membership removal | Removal waits on `users` PRIMARY; cover deletion/audit commits first, then removal/audit. |
| Edit before store suspension | Both commit in order, with store edit and status audits. |
| Owner demoted to seller | Demotion and subsequent seller store edit both succeed, as required by current permissions. |
| Wrong store under authorized tenant; unauthorized tenant | 404 and 403 respectively; other tenant's store and audit unchanged. |
| Concurrent demotions of two active owners | One 200, one 409; one active owner remains. |
| Forced audit insert error | Edit returns 500; store and audit roll back together. |
| Actual API deadlock retry | A **test-only external transaction deliberately reverses the protocol**, holding tenant then requesting the API's user lock. The API receives a real InnoDB 1213, retries and commits once with one audit. This shows recovery from one victimization; the three-attempt limit is separately verified by unit tests with injected errors. |

The earlier eight-worker experiment in [results](results.md) is a controlled synthetic multi-membership workload, not an existing bulk API endpoint. The focused review above uses actual routes with gated concurrency; its external transaction is intentionally out of protocol only to create a real deadlock. Neither test proves all possible schedules, power-loss durability or correctness of writers that bypass the API. Proposed indexes were not applied.
