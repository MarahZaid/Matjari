# P5 — Seller inventory management plan

**P5 is complete for local implementation and verification.** Migration 008 was locally deployed and verified by the operator. See the [final P5 evidence review](inventory-integration.md#p52-c-final-evidence-review). Shared deployment awaits separate approval. P4 already creates the product, its inventory row, an optional opening restock movement, and an audit entry in one transaction. It returns on-hand, reserved, and available quantities in product reads. Reuse these paths, the existing schema, and the product lock order. P5 adds operational stock reads, manual adjustments, and movement history.

## API and adjustment contract

Let the store scope be `/api/tenants/:tenantId/stores/:storeId`. Reuse active owner/seller membership, suspended-store maintenance, strict scope checks and exact unsigned BIGINT ID strings. Return errors as `{ error: string }`.

| Endpoint | Proposed contract |
|---|---|
| GET `/inventory` | Bounded, store-scoped list returning product ID, SKU, name, active state, inventory balances and stock status. Keyset page by ascending numeric product ID. Default 20, maximum 100, exclusive cursor. The implemented `stockStatus` filter accepts OUT, LOW, IN or UNKNOWN. The list includes both active and inactive products. |
| GET `/products/:productId/inventory` | Return the product inventory projection, with `availableQuantity = quantityOnHand - reservedQuantity`. Use the existing P4 missing-row convention of `inventory: null` for reads. |
| POST `/products/:productId/inventory/adjustments` | Accept `{ quantityDelta, note? }` and return `201 { inventory, movement }` only after commit. Positive delta restocks. Negative delta reduces on-hand stock. The server chooses the movement type and actor. |
| GET `/products/:productId/inventory/movements` | Return append-only history with exact movement/actor IDs, movement type, signed delta, note, and timestamp. Keyset page newest-first by numeric movement ID, with the same page bounds as the inventory list. This represents insertion order, not a global commit sequence. |

Use a single scoped product-to-inventory join for listing and detail. No per-row lookups or copies of stock on the product. Report missing inventory separately from zero stock. The approved bands are `OUT` at available 0, `LOW` at 1–10, `IN` above 10, and `UNKNOWN` when inventory is missing. The current seller demo’s absolute quantity form uses browser-state `adjustStock`. It will need an API adapter and a delta-based workflow if the proposed API is approved. P5 should not connect the frontend implicitly. [Current product projection and initialization](../../apps/api/src/products.js) · [Seller demo inventory UI](../../apps/web/src/seller/Management.jsx#L92)

## Validation, transactions, and concurrency

1. Validate scope IDs and the request before opening the mutation transaction. Accept only a nonzero JSON integer delta in the supported absolute range through **4,294,967,295** and a valid optional note capped by the `VARCHAR(500)` column. Validate note length by Unicode code point. Accept no body fields for tenant, store, actor, movement type, reserved stock, or an absolute stock target under the proposed contract. Use explicit conversion for signed BIGINT movement deltas returned by the driver. The inventory-domain delta range is exactly representable as a JS integer. IDs stay strings.
2. Use `withTransaction` and `lockTenantMembership`, then lock the scoped store, product, and inventory row in that order. Re-read on-hand and reserved while holding the inventory lock. Return 404 for missing or wrong-scope products, 403 for failed authorization recheck, and 409 for a missing inventory row or insufficient free stock. Never create a missing inventory row implicitly during adjustment. Any repair needs separate reconciliation.
3. Compute the candidate on-hand value in exact integer arithmetic. Require `0 <= reservedQuantity <= nextOnHand <= 4294967295`. Reject out-of-domain results. Lowering on-hand by more than available fails even when physical stock is positive. Persist the absolute validated result with a scoped guarded update, then insert a nonzero movement and an audit entry on the same connection. Leave the reservation balance unchanged. A failure in any required write rolls back all changes. Proposal 006 is needed for the full signed delta range on a deployed target.
4. Proposed movement types are `restock` for a positive manual delta and `adjustment` for a negative manual delta. Keep `sale` and `return` reserved for coordinated business workflows. Record the actor from auth, movement ID, product/store scope, delta, and before/after on-hand quantities in audit. If admin audit display needs these details, approve a narrow allowlist separately. Seller APIs expose no movement edit or delete operation.
5. Two adjustments must re-read inventory after waiting for its lock. For example, two reductions of 6 against 10 available units should commit only one reduction. Reuse bounded whole-transaction deadlock retry for MySQL 1213, at most three attempts with the current helper. SQL callbacks contain transactional work only. Existing semantics do not retry 1205 or ambiguous commit failures. A deliberate new request is a new adjustment unless an idempotency contract is approved. Do not automatically replay an uncertain HTTP POST.
6. Retain the schema CHECK and scoped FKs as final protection. Keep existing tenant and store locks initially. P4 observed tenant-row waits without a correctness failure. Measure contention before considering narrower lock modes. Coordinate lock order for future multi-product operations by sorting stable scoped product keys and defining the order of customer/cart/order locks with the Orders and Transactions owner.

[Baseline stock and movement schema](../../database/migrations/001_create_matjari.sql#L99) · [Signed BIGINT migration](../../database/migrations/006_proposed_inventory_movement_delta.sql) · [Authorization locking](../../apps/api/src/tenant-lock.js#L3) · [Transaction and retry helper](../../apps/api/src/transaction.js)

## Boundary with Orders and Transactions

Seller adjustments own on-hand corrections and restocks. Orders and Transactions must agree with inventory ownership on reservation timing, ownership, expiration, cancellation, and order integration before any checkout writer ships. The aggregate `reserved_quantity` column does not represent reservation ownership or expiration. The existing constraint only guarantees valid row balances.

Future reserve/release operations should use the same product and inventory locks, check eligibility and current available stock transactionally, and write reservation/order state atomically with the relevant balance change. Finalizing a sale must coordinate the reservation decrement, on-hand decrement, and movement under that protocol. Live purchase eligibility must revalidate MySQL stock and visibility at purchase time. An active zero-availability product stays visible in the future public catalog and cannot be purchased. None of these checkout rules or structures is implemented in P5 by default.

## Schema compatibility and persisted idempotency

The current inventory schema supports unsigned on-hand and reserved balances. Movement rows already support a nullable `VARCHAR(500)` note, `restock` and `adjustment` types, and signed BIGINT deltas after migration 006. Audit details are JSON. Neither table has a unique authorization-scoped request key or an immutable, replayable HTTP response. Using an audit note or movement note as a request key would give neither a durable uniqueness constraint nor the original response. No in-memory fallback will be used.

The approved SQL is reproduced below and prepared in [migration 008](../../database/migrations/008_proposed_inventory_adjustment_requests.sql). The migration was executed only on the approved local database.

```sql
CREATE TABLE inventory_adjustment_requests (
  tenant_id BIGINT UNSIGNED NOT NULL,
  store_id BIGINT UNSIGNED NOT NULL,
  actor_user_id BIGINT UNSIGNED NOT NULL,
  idempotency_key VARBINARY(128) NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  request_fingerprint BINARY(32) NOT NULL,
  response_body JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (tenant_id, store_id, actor_user_id, idempotency_key),
  KEY ix_adjustment_requests_product (tenant_id, store_id, product_id),
  KEY ix_adjustment_requests_actor (actor_user_id),
  CONSTRAINT fk_adjustment_requests_product
    FOREIGN KEY (tenant_id, store_id, product_id)
    REFERENCES products (tenant_id, store_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_adjustment_requests_actor
    FOREIGN KEY (actor_user_id) REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT chk_adjustment_requests_key
    CHECK (OCTET_LENGTH(idempotency_key) BETWEEN 1 AND 128),
  CONSTRAINT chk_adjustment_requests_body
    CHECK (JSON_TYPE(response_body) = 'OBJECT')
) ENGINE=InnoDB;
```

- Require one `Idempotency-Key` header of 1–128 case-sensitive ASCII characters from letters, digits, dot, underscore, hyphen, or tilde. Reject invalid, joined, or duplicate header values with 400. Scope keys to tenant, store, and authenticated actor. Include product ID in the fingerprint so reusing a key for another product in that same scope returns 409.
- Normalize the request before opening the transaction. Reject unknown fields, zero or fractional deltas, out-of-range integers, and explicitly invalid notes. Trim notes and validate their length by Unicode code point. Omitted or blank positive notes normalize to null. Negative adjustments require a nonblank note. Proposed SHA-256 input is the UTF-8 JSON serialization of a fixed array `["inventory-adjustment-v1", productId, quantityDelta, normalizedNote]`.
- Recheck membership and lock store → product → inventory through the existing write protocol. After those locks, use a current locking read for the scoped request key. A matching fingerprint replays the stored `201 { inventory, movement }` body without another stock update, movement, or audit. A different fingerprint returns 409. Check replay before evaluating the current balance so later adjustments cannot change the original outcome. Reauthorization is required even for replay.
- For a new key, evaluate inventory and write the guarded balance, movement, audit, and successful response record in the same transaction. A failed operation leaves no success record. The key's primary key is the final concurrency guard. If the final insert hits that exact unique constraint, roll back the whole attempted adjustment before resolving the winning record in a fresh, reauthorized transaction. Never commit a balance after a failed receipt insert. Repeating the same key after an ambiguous HTTP/commit outcome resolves whether a success record exists; do not automatically retry an ambiguous POST with a new key.
- The JSON contains only the original successful API response, with decimal ID strings preserved. It is immutable through the API. Avoid logging raw keys or notes in generic operational logs. The proposed actor/product FKs restrict deletion while a request record remains. Successful adjustments already create movement history that blocks product deletion. Coordinate actor erasure with the identity owner before rollout.
- **Retention:** keep successful records indefinitely, with no automatic expiry, purge or key reuse. Silent key reuse after pruning could apply stock twice. Approve a lifecycle and storage budget before enabling any purge. The primary key covers replay and the two secondary indexes support the FKs. Benchmark future maintenance before adding a time index.
- **Compatibility and deployment:** requires the existing composite product key, InnoDB, enforced CHECK constraints, and migration 006 for the full delta range. Verify the DDL on local MySQL 8.0.46 and the target 8.4 version separately. Coordinate forward application with the DB owner. Deploy writers only once the table is verified. Stop adjustment traffic before any reverse change. Dropping replay records without a recovery plan would invalidate retry guarantees; retain or restore them during rollback.

The inventory-specific schema, key scope, and indefinite retention are approved. Coordinate actor erasure and admin audit presentation with Administration. Coordinate inventory and product lock order, plus future reservation and order transaction boundaries, with Orders and Transactions. The signed delta, note requirement, stock-status bands, suspended-store management, and P7 frontend boundary are unchanged.

## Consolidated implementation and verification

| Stage | Deliverable and evidence |
|---|---|
| **1. Implement inventory API and mocked coverage** | Register scoped list/detail/history and adjustment routes. Reuse the P4 inventory response, scope, transaction and audit conventions. Test ID precision, cursor limits/order, wrong tenant/store/product, inactive or revoked membership, suspended-store policy, missing inventory, zero/overflow deltas, reservation boundaries, no direct reserved edits, release/commit, each write failure, audit rollback, and bounded retry. Confirm product and media regressions. |
| **2. Verify locally and consolidate course evidence** | Use an approved isolated MySQL 8.0.46 target with 006, fixed socket and marker-owned fixtures. Verify exact quantities and movements, audit failure rollback, negative/overflow rejection, reserved floors, adjustment versus deactivation/deletion as applicable, same-product contention, and independent-connection visibility. Capture expected and actual final rows, observation scope, lock modes and cleanup. Coordinate checkout reservation-race and overselling experiments separately. |

| DB102 topic | Planned work |
|---|---|
| T01 | Measure representative scoped list/history queries and adjustment cost with bounded datasets, plans, rows examined, and latency. |
| T02 | Use existing scoped inventory and movement indexes first. Compare plans for product ID and descending movement ID pagination. Measure any future candidate index’s read benefit and write/storage cost before proposing it. |
| T03 | Verify composite scope, exact IDs, cross-tenant rejection, quantity bounds, and history identity on real MySQL. Keep scale and large-ID evidence attributable. |
| T04 | Verify adjustment, movement, and audit atomicity with injected failure and independent committed-state reads. Separate checkout and dedicated anomaly/durability experiments. |
| T05 | Use deterministic bounded gates for two reductions, positive and negative adjustment contention, reserved-stock boundaries, and adjustment versus deletion. Record native results and actual lock waits separately. Evaluate tenant-row granularity only after measurement. |

## P5.1 verification and P5.2 gate

The three reads share product authorization and inventory balance mapping. The adjustment route reuses the product transaction entry point and scoped audit writer. The receipt lookup happens after locking inventory and before balance validation. Exact receipt primary-key collision recovery is replay-only and starts only after a successful rollback and connection release. Unrelated duplicate and other database errors do not trigger replay. Audit uses the product ID, movement ID, signed delta and before/after on-hand quantities, with no raw request key or note.

| Mocked HTTP verification | Passed | Failed | Skipped |
|---|---:|---:|---:|
| `node --test apps/api/tests/inventory.test.js` | 53 | 0 | 0 |
| `npm --prefix apps/api test` | 231 | 0 | 0 |

T01 and T02 use bounded scoped queries and existing keys, without measured plan or throughput claims. T03 coverage includes tenant/store/actor scope and exact IDs. T04 and T05 mock coverage includes rollback, replay, transaction order, bounded retry, and synchronized simulated concurrent submissions. P5.1 was mocked only. The later P5.2 operator run passed all nine real MySQL scenarios on local 8.0.46, with verified cleanup.

### P5.2 local verification procedure and outcome

The [P5.2-A runbook](inventory-integration.md) provides the exact operator commands and evidence expectations. P5.2-A was preparation only. The later operator run applied 008 and [P5.2-C verified the resulting evidence](inventory-integration.md#p52-c-final-evidence-review).

1. With separate authorization to connect and execute DDL, verify the local socket target, version, isolation, strict SQL mode, FK enforcement, approved product/user parent keys, and migration 006. Confirm migration 008 is absent or inspect an existing definition before any DDL. Apply only 008 on the approved target and record table/constraint/index metadata. Coordinate a separately approved preflight, backup and deployment for the shared database.
2. Exercise real adjustments with generated, uniquely marked fixtures. Verify the signed range, zero and fractional rejection, reserved floor, overflow, missing inventory, scoped history and exact IDs. Inject inventory, movement, audit and receipt failures. Verify unchanged persisted state through an independent connection. Check original response replay after later balance changes, different-fingerprint conflicts, and client retry after a simulated uncertain response.
3. Gate concurrent duplicate requests and competing reductions using independent connections and bounded waits. Record requested and actual outcomes, native InnoDB lock observations if captured, and third-connection visibility before and after commit. Verify one stock mutation, compare the result with actual committed movements/audits/receipts, and distinguish pending operations from observed database waits. P4 tenant-row locking is a performance investigation, not a correctness defect.
4. Settle all requests before cleanup. Delete only identified fixtures in dependency order, with receipt rows before referenced products or users. Verify zero remnants across receipts, audit, movements, inventory and all fixture relationships. Write new, separate evidence and preserve P2–P4 files and P3.5 deferrals. MySQL 8.4 and shared deployment remain unverified.

Migration recovery must preserve committed replay records. Stop adjustment traffic before reversing any schema change and coordinate verified backup/restore with the database owner. MySQL DDL may implicitly commit.
