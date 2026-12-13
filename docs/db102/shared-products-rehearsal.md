# P13.2 — Shared Products & Inventory restore and migration rehearsal

The database administrator reported that the shared source was MySQL 8.0.46, with 19 InnoDB tables, foreign key checks enabled, REPEATABLE READ, no triggers, and no product, category, inventory, movement, cart item, or order item rows. These findings describe the source around backup time. Recheck them before deployment. The rehearsal does not contact that server.

## Reproduction and privacy

The operator-provided single-transaction backup was checked against the expected size of **22,007,702 bytes** and SHA-256 **241d9a26788eaf5c7d6f0b399976d12ebf42edcb057c0c37236bc00c7d3b9de8**. The final marker reads `Dump completed on 2026-12-12 18:06:41`. The dump defined 19 expected tables and contained no executable database-selection or database-creation statements. The restore reads the original file directly into the private container's Unix socket client. It neither copies the backup into the repository nor prints application rows.

Use an authorized workstation with Docker storage on approved private storage, the exact MySQL 8.0.46 image, Node, and existing API dependencies. The script reserves a fresh evidence path and provisions a unique container and volume. It refuses a different backup checksum. To rehearse a new backup, separately verify its provenance, schema coverage, fingerprint, and expected baseline before updating the runner's guards.

```sh
python3 -B database/experiments/rehearse-shared-products.py \
  /mnt/d/MatjariBackups/dump-matjari_shared-202612121806.sql \
  docs/db102/evidence/p132-new-run.json
```

[Private restore runner](../../database/experiments/rehearse-shared-products.py) · [Real API smoke](../../database/experiments/rehearse-shared-products.mjs)

## Shared deployment sequence for the authorized operator

1. **Obtain the host and team approvals.** Confirm whether the MySQL 8.0.46 shared handover is a temporary step or the host will rehearse and provision the course-required shared MySQL 8.4 first. Restore and rehearse on the precise deployment release if it changes. Agree on maintenance, rollback ownership, and whether 010 is in the window. Keep the shared search worker disabled for the MySQL handover.
2. **Capture fresh target state.** Use the [shared preflight SQL](product-schema-deployment.md#2-dbeaver-read-only-inspection). Verify target identity, server version, FK settings and grants. Compare the current catalog and parent keys against the restored definitions. Confirm the absence or exact definition of each pending object and reconcile migration numbering with the team. Confirm that scoped reference and stock invariants hold. Run the invalid SKU/active SELECT from 007 independently. Compare expected history and the current table counts without exporting rows into the report.
3. **Approve the backup and maintenance window.** Take a fresh restorable backup after draining affected writers, or confirm backup time and subsequent-write handling with the owner. Record restore point, hash, target release, migration hashes, available restore storage, and named owner. Observe long transactions and metadata locks. Rehearse changes on a disposable restore before shared DDL. Verify SELECT/metadata access, CREATE and REFERENCES on FK parents, and ALTER plus required CREATE/INSERT privileges for the ALTER statements. Keep migration privileges out of the runtime account.
4. **Apply one pending file, then verify it, in this order.** 005 → 006 → 007 → 008 → 009. Apply 010 separately only if accepted and no equivalent key exists. The 005 and 008 FK parents must match column types and unsigned scope indexes. Full-range seller adjustments depend on 006. 007 checks must be enforced. 009 consists of two DDL statements that can be applied separately by failure. Compare definitions and counts after each step. Do not replay 001 or the whole batch over a populated target.
5. **Stop on error.** Keep affected writers drained and record the last verified object and actual schema. MySQL DDL implicitly commits. Do not rerun 009 after a partial apply, narrow 006 when deltas exceed signed INT, or drop receipt, media, revision, or outbox data as an automatic rollback. Choose a reviewed forward repair or restore with the host. Preserve any committed records written after the recovery point.
6. **Run targeted smoke and hand over.** Use explicitly approved fixtures and check tenant/store denial, product creation with inventory, one adjustment and same-key replay, stock-floor rejection, business-reference protection, and public visibility. Confirm expected committed rows and agree how to handle fixture cleanup without bypassing history protection. Validate the newest catalogue plan only if 010 is included. Share the schema, migration hashes and scope/locking contract with downstream owners. Keep the actual Orders last-stock test and shared Elasticsearch initialization in their separate integration windows.

### Extra metadata queries for 009 and 010

Run only after verifying target identity. Use the first two queries to detect complete, absent or partial application. Run SHOW CREATE only for objects reported present.

```sql
SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'products' AND COLUMN_NAME = 'search_revision';

SELECT TABLE_NAME, ENGINE
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_search_outbox';

SHOW CREATE TABLE products;
SHOW CREATE TABLE product_search_outbox;

SELECT INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME, COLLATION, IS_VISIBLE
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products'
ORDER BY INDEX_NAME, SEQ_IN_INDEX;
```

| Step | Verify with SHOW CREATE TABLE and ordered index metadata |
|---|---|
| 005 | Scoped cascade FK, position uniqueness, enforced position/MIME/size checks and MEDIUMBLOB. |
| 006 | Signed BIGINT NOT NULL, enforced nonzero check, preserved indexes and FKs. |
| 007 | Both product checks enforced and original unique scope and store/SKU keys retained. |
| 008 | Binary key and fingerprint widths, scoped PK, restrictive product/actor FKs, two secondary indexes and JSON/check rules. |
| 009 | Revision default zero, scoped uniqueness, three queue indexes, enforced state checks, intentionally no source FKs. |
| 010 | Nonunique tenant/store/active/created_at DESC/id DESC index. Existing indexes retained. |

Normal shared relevance requires a separately approved deployment configuration and authoritative backfill. The checked-in worker and relevance startup target the dedicated local environment. Installing 009 does not turn either on.

## Rehearsal evidence

The pinned public image digest was `sha256:7dcddc01f13bab2f15cde676d44d01f61fc9f99fe7785e86196dfc07d358ae2b`. The socket session verified MySQL **8.0.46**, schema `matjari_shared` within the disposable container, no MySQL networking, enabled foreign keys, and REPEATABLE READ. Docker was backed by D: with approximately 797 GiB free. WSL had 5.5 GiB available before provisioning. No existing service pause was required.

The baseline restore contained **19 InnoDB tables** and **121,214 rows**, including 100,002 users, 20,001 memberships, 1,000 stores, 200 tenants, nine store categories, and two audit records. Products, categories, inventory, inventory movements, cart items, and order items were empty as expected. Checks across all **25 baseline FKs** found zero orphan rows. The evidence includes per-table counts and SHA-256 digests over ordered baseline row projections, alongside schema definitions. Raw data remains private.

| Migration | Rehearsal outcome |
|---|---|
| 005 | Applied. The product media key, scope FK, position, MIME and size checks, and MEDIUMBLOB were verified. |
| 006 | Applied. Verified signed BIGINT and the continued nonzero check. The restored movement table was empty. |
| 007 | Applied. The restored product data passed preflight. SKU and active checks and the scoped SKU key were verified. |
| 008 | Applied. Receipt key, types, FKs, checks and indexes were verified. |
| 009 | Applied. Verified both objects, revision default, outbox state checks, indexes, and absence of source FKs. |
| 010 | Applied on the restore only. The candidate name and equivalent tested key were absent before application. The ordered newest-first index was verified. |

[Machine-readable rehearsal evidence](evidence/p132-20261212-rehearsal.json)

After DDL there were **22 InnoDB tables**. Inspecting the captured definitions confirmed that all baseline keys and constraints were retained and none of the checks were marked unenforced. Checks across all **28 final FKs** found zero orphan rows. The runner compared the original columns of all 19 baseline tables by deterministic digest and row count after DDL and again after smoke cleanup. Both comparisons matched.

### Targeted real API smoke

| Scenario | Observed |
|---|---|
| Tenant and store isolation | Nonmember request **403**. Wrong-store path under the actor's tenant **404**. |
| Product creation and catalogue | Product creation **201**, initial inventory **5**, exact price string **12.34**, and a pending revision 1 upsert. Store-scoped newest catalogue **200** returned the fixture with its exact ID, price, and in-stock status. |
| Inventory and idempotency | +3 adjustment **201**, identical replay **201**, conflicting reuse **409**, and a reduction below the reserved floor **409**. On-hand **8**, reserved **2**, one receipt, and only the **+5** and **+3** movements persisted. The reserved value was seeded directly on the disposable fixture for the boundary test. |
| Outbox failure and rollback | Test-only adapter fault at outbox insertion produced **500**. A fresh committed-state check confirmed no extra product, inventory, movement, audit or outbox row. |
| Cleanup | Removed runner fixtures by the generated tenant, store, and actor. All baseline counts and digests matched again. All three new tables contained zero rows after cleanup. Auto-increment counters on the private restore can advance during smoke. |

The container `matjari-p132-b5b8093e8c` exited cleanly with no network and no published ports. Its labeled volume `matjari-p132-b5b8093e8c-data` is retained and contains private restored data. Protect it as a backup copy. The source backup remained outside the repository.

**Deployment readiness:** verified for the rehearsed 8.0.46 snapshot and migration sequence. The subsequent [manual shared deployment](product-schema-deployment.md) has a separate evidence record. This rehearsal did not verify shared API behavior. If the deployment target changes to 8.4, rehearse on that exact target. The rehearsal does not measure populated product/movement ALTER duration, establish the production optimizer plan, exercise Orders checkout, or enable shared Elasticsearch. This phase makes no shared changes.
