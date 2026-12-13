# P7 products and inventory frontend integration

P7.2 and P7.3 connect the React application to the existing seller and public
catalogue APIs. Demo mode retains its local data, numbered pages, and cart.
Live catalogue pages support browsing without purchase controls. A live request
failure is displayed as an error.

| Live screen | API paths under `/api` |
|---|---|
| Seller Products and Categories | `/tenants/:tenantId/stores/:storeId/products` and `/categories`, with the relevant item routes for edit and delete |
| Seller product images | Store-scoped `/products/:productId/media`, the media item for bytes, replacement and deletion, and `/media/order` for the complete order |
| Seller Inventory | Store-scoped `/inventory` and `/products/:productId/inventory`, with `/movements` and `/adjustments` |
| Public homepage and product catalogue | `/products`. The homepage requests eight newest products. |
| Public storefront | `/stores/:slug/products` and `/stores/:slug/product-categories` |
| Public details and images | `/products/:productId` and `/products/:productId/media/:mediaId` |

Seller workspace requests require one selected store. Switching scopes clears
the displayed data and resets pagination. Product creation sends initial
quantity in a single request. The existing backend transaction creates the
product, inventory, applicable movement and audit. Save the product before
opening its independent gallery workflow. An uncertain create prompts a scoped
SKU reconciliation before a deliberate new attempt in the running app.

Product media uploads send raw image bytes. Private previews fetch with a
bearer header and revoke object URLs on refresh or unmount. Public images use
the public media path. Both show a local placeholder when bytes are missing.
Lists use server cursors without page totals. Public filters live in the URL.
Price inputs remain exact decimal strings and price comparisons require a
currency. Public availability badges distinguish positive availability,
out-of-stock and missing inventory, without exposing seller balances.

## Adjustment recovery

Before sending, the workspace saves an immutable intent in tab-scoped
`sessionStorage` with actor, tenant, store, product, exact signed delta,
normalized note and its unique idempotency key. It stores no token. A request
in flight is guarded immediately. An unresolved record blocks a replacement
for that product. After navigation or reload, the user returns to the same
authenticated scope and explicitly chooses **Retry same adjustment**, which
uses the same key and payload. An initial definitive rejection can retire the
record. Rejections during recovery retain it because the original outcome
could still be unknown. A confirmed success or replay retires the record and
reloads authoritative inventory and movements. A storage-write failure blocks
dispatch. Explicit sign-out clears recovery records. Tab closure, browser
storage loss and cross-tab recovery are outside this guarantee.

## Automated verification and DB102 scope

Frontend build and lint passed. The frontend test command passed all 11 test
files, including 10 focused Products & Inventory tests verified separately.
The backend fake-database regression suite passed all 243 tests. P7.4 manual browser verification was completed locally for the workflows
listed below. These automated checks were recorded in P7.2/P7.3.

- T01/T02. The UI exposes MySQL search and server keyset browsing. Existing
  SQL query shapes remain the performance baseline. This phase measured no
  plans, latency gains, or index performance.
- T03. The workspace and public storefront pass scoped IDs and route
  parameters. The backend and prior real MySQL evidence establish tenant
  isolation and scoped integrity.
- T04/T05. The UI exposes transactional product creation, committed stock
  state, and durable adjustment replay. Frontend mocks exercise request and
  recovery behavior. Prior MySQL runs provide the transaction and concurrency
  evidence. Checkout reservations and overselling remain outside scope.

## P7.4 manual results and local closure

P7 is complete for local implementation and the reported manual workflows.
The operator used the local frontend and API against `matjari_dev`. These
observations are operator-confirmed. No P7.4 screenshots or raw browser
captures were supplied for this review, so none of the results below are
classified as independently screenshot-supported. Existing automated and
database evidence remains separate.

| Workflow | Operator-confirmed result |
|---|---|
| Categories and product metadata | Created and edited a category. Deletion was rejected while an inactive product referenced it. Created the inactive product with 20 units, then edited its name and set its price to 54.99 USD. |
| Product images | Uploaded and displayed images, changed their order and primary image, replaced an image, and deleted an image. |
| Public catalogue | Activation made the product visible. Public detail and its gallery loaded. English and Arabic search returned the expected results, including an unmatched search. Currency and maximum-price filtering were exercised. The operator confirmed deactivation and reactivation. |
| Inventory adjustments and history | Restocked 20 → 30, then reduced 30 → 25. A further attempted 30-unit reduction was rejected and the displayed balance and movement history stayed unchanged. History displayed the initial stock, restock, and reduction. |
| Public availability | Reduction to zero showed Out of stock, and the In stock filter excluded the product. Restocking restored In stock. |
| Store scope | Switched between P74 Electronics and P74 Fashion. Fashion showed empty product, category, and inventory views without Electronics data. Switching back restored Electronics categories. |

These workflows demonstrate T01 search and filtering, T03 store-scoped views
and referential integrity, and T04 transactional stock updates, stock bounds,
and committed visibility as seen through the application. The rejected
reduction exercised insufficient stock. It did not independently exercise
the reserved-stock floor. T02 keyset correctness and T05 concurrency retain
their earlier backend evidence. This walkthrough adds no lock, transaction
isolation, or performance measurements.

### Issues and follow-up

| Observation | Severity and evidence | Recommended action |
|---|---|---|
| New stores initially absent from My Stores but present on Dashboard | Moderate, operator-confirmed discrepancy. A hard refresh restored the list. Diagnosis remains provisional. | Route to the seller store-management owner. Reproduce with All Stores and a concrete store selected. Explain the current scope on My Stores and confirm its post-create visibility behavior before changing selection. If reproducible under All Stores, capture the tenant store refresh and investigate its timing. |
| Public filter spacing, oversized form buttons, and gallery/native file inputs | Low, operator-reported polish opportunities. | Refine spacing, action sizing, and gallery controls in a small maintenance pass. |
| Movement history horizontal scrolling and timestamps | Low, operator-reported usability issue. The view renders the raw API timestamp. | Keep the history navigable at narrow widths and display a readable timestamp while preserving the exact value in the time element. |
| Old adjustment success notice beside a later error | Low, potential feedback defect supported by source. | Clear the previous success notice when starting a new adjustment or retry, and display the current operation’s outcome. |

The Dashboard uses the full provider store list. My Stores filters the same
list by the workspace selection. Creation triggers a provider refetch, and
remounting the provider defaults selection to All Stores. Those paths make a
persisted concrete-store selection the leading explanation. The selection
and network timing were not recorded at the point of failure, so a fetch or
cache defect is unconfirmed. [Dashboard and My Stores](../../apps/web/src/seller/ApiStores.jsx)
[Seller provider](../../apps/web/src/seller/ApiProvider.jsx)
[Workspace switcher](../../apps/web/src/seller/UI.jsx)
[Inventory feedback](../../apps/web/src/seller/InventoryWorkspace.jsx)

### Deferred verification and fixture retention

The walkthrough did not independently establish every filter, sort or
pagination boundary, cross-tenant authorization or revocation, network-level
CORS assertions, reserved-stock protection, or post-commit lost-response
recovery in the browser. Prior mocked tests cover request and replay handling,
and the earlier real MySQL evidence covers server replay and concurrency in
its stated scope. Shared deployment, MySQL 8.4, isolated P9 BIGINT testing,
large-scale performance measurements, previous P3 deferrals, and checkout
remain pending.

Retain all local P74 fixtures until cleanup is approved. First record the
exact tenant, store, product, category, and media IDs and reconcile any
unresolved adjustment. For eligible rows, delete optional media through the
gallery as needed, delete eligible products before deleting unreferenced
categories, and verify by captured IDs. Keep products with history, their
movement and adjustment records, and required references intact. Deactivate
protected products before suspending the exact fixture tenant, then verify
public unavailability. Physical removal of protected fixtures requires a
separately approved disposable environment reset or restore. P7 can proceed
to P8 planning when approved. P8 implementation and shared schema changes
remain separate approvals.

## P7.4 operator walkthrough

For future reproduction, execute only after approval. Use a backend explicitly pointed at local
`matjari_dev` with migrations 005–008 and the frontend origin allowed by the
existing CORS configuration. Use only disposable test accounts, stores and
products. Confirm the browser sends `Authorization` for private media and
`Idempotency-Key` for adjustments, and neither appears in an image URL. The
API's existing CORS middleware reflects requested headers for an allowed
origin when no explicit header allowlist is configured.

1. Sign in as a seller, choose a store, create a product category, then create
   an inactive product with initial stock. Verify the balance and restock
   movement. Try deleting the referenced category while the product is
   inactive and verify the conflict.
2. Upload several small sample images, replace one, change their order, verify
   the primary image and delete an image. Activate the product. Browse the
   global catalogue and storefront, including a direct details URL and gallery.
3. Use enough disposable rows for two pages. Try Arabic and English searches,
   scoped categories, mixed currencies, currency-bound price filters, sorting,
   and Previous/Next. Check empty and unavailable states. Delay a response
   and change the search or tenant/store to check that stale data stays hidden.
4. Adjust stock and inspect movement history. For lost-response recovery, let
   an adjustment reach the local API and discard its browser-facing response
   using intercept tooling. Record the key and payload, reload the same tab,
   reselect the original scope and retry. Verify that the same key is sent,
   one movement exists, and the refreshed balance reflects authoritative stock.
   Exercise a protected reduction with a fixture that already has reservations.
5. Check that a committed adjustment affects public availability, then
   deactivate the product and verify that public detail and images disappear.
   Check that the original adjustment data is unavailable to another actor or
   scope. Verify live sign-in and store management and separately check the
   demo cart and demo navigation. Record and clean up disposable fixtures via
   the approved local procedure. Products with stock history can be protected
   from deletion through the seller API, so agree fixture cleanup before the
   walkthrough.

Use the existing browser harness for demo regressions and controlled request
interception for network cases. Record mocked browser and real local database
observations separately. Shared deployment, MySQL 8.4, isolated P9 large IDs,
performance experiments, and previous P3 deferrals remain pending.
