# Feature 4 · Large-data coordination plan

**Measured scope: 19,060 rows.** The [team architecture decision](../ADR-shared-schema.md) describes a target of 50 million records across modules. The allocation, machine, execution dates and full-scale results are unconfirmed. No 50-million-row run is authorized by this document.

## Verified starting point

The [Feature 4 T03 report](evidence/bulk-pilot-fe358945-c8cc-42af-b137-3af4b2fd4f65.json) records seed 42, 500-row batches and 1,479,466 bytes of TSV. The [generator](../../../database/generators/feature4-data.mjs) produces parent records before their dependants. Each later experiment reused the same file hashes.

| Table | Rows | Coordination dependency |
| --- | ---: | --- |
| tenants | 10 | Unique tenant identities |
| stores | 50 | Valid tenant, store currency |
| users | 1,000 | Unique platform identities |
| customers | 1,000 | One customer per participating user |
| customer_addresses | 2,000 | Owned addresses, one generated default per customer |
| orders | 5,000 | Valid customer, tenant/store pair, matching currency and totals |
| events | 10,000 | Valid generated store scope and customer reference |
| **Total** | **19,060** | **Seven input files** |

The [measured loader comparison](results.md) used fresh servers. Both reported 3,686,400 data bytes and 4,308,992 secondary-index bytes across the loaded tables. The remaining base tables were empty. This mix does not model a complete checkout or inventory dataset.

## Reuse team work before assigning rows

The [administration results](../results.md) document these separate generators and the measured [team run](../evidence/run.json). Counts from independent runs can overlap. Do not add them to the Feature 4 total.

| Existing asset | Documented scope | Proposed handling |
| --- | --- | --- |
| [Admin seed](../../../database/generators/generate_admin_seed.py) | 198 tenants and 997 stores | Obtain canonical ranges and seed assumptions from the owner. |
| [Users and memberships](../../../database/generators/generate_users_memberships.py) | 99,998 users and 19,998 memberships | Reuse the user identity mapping. Avoid a second independent identity sequence. |
| [Loading benchmark](../../../database/generators/generate_loading_benchmark.py) | Fixed 10,000-row input | Review only. Its fixed database and import path are unsuitable for this pilot. |
| [People and tenants](../../../database/generators/generate_synthetic_person_tenant_identity.py), [store identity](../../../database/generators/generate_synthetic_store_identity.py), [classification](../../../database/generators/generate_synthetic_store_classification.py) | Identity and classification proposals | Treat these as transformations of existing identities. Count only verified new records. |
| [Administration experiment](../../../database/experiments/run-db102.mjs) | 200 tenants, 10,000 users, 10,000 memberships, 30,000 stores and 50,000 audit rows | Separate 100,200-row measurement. Nine setup categories were excluded from its rate. Coordinate audit ownership. |

## Proposed ownership and foreign-key handoff

The [team database guide](../../../database/README_TEAM.md) suggests module boundaries. Confirm any exceptions before generation. The following division is a proposal. No table quota has been agreed.

1. **Identity and administration** publish tenant, user, membership and store IDs, uniqueness rules, currency mappings and the audit-log assignment.
2. **Catalog and inventory** publish categories, products, stock and movements with valid tenant/store/product keys.
3. **Feature 4** coordinates the manifest and proposes to generate customers, addresses and events. Agree on customer ownership with checkout first. Keep customers global. Validate event scope and nullable references explicitly.
4. **Checkout** owns carts, items, orders, order lines and payments under this proposal. Share customer and product keys, timestamp conventions and exact per-currency totals before generating dependent events.

Freeze a versioned manifest with one owner per table, schema hash, target counts, non-overlapping ID ranges, parent mappings, seeds, date range, tenant skew and expected checksums. Agree on a single total across unique records. The seven-table pilot includes supporting users, stores and orders that would be replaced by the agreed team inputs.

## Proposed checkpoints

The [current loader](../../../database/experiments/feature4-bulk.mjs) enforces a fixed pilot size. A separate reviewed scale implementation is needed before larger runs. Preserve the existing pilot limits and evidence.

| Total records | Status | Evidence required before advancing |
| --- | --- | --- |
| 19,060 | Verified | Existing hashes, two load methods, exact counts and cleanup |
| 100,000 | Proposed | Stream bounded chunks, validate parent ranges, resume from a checkpoint after a controlled failure and verify no duplicate IDs |
| 1,000,000 | Proposed | Measure peak memory, disk growth, load rates, per-table allocation and representative 7/30/90-day plans and timings |
| 5–10 million | Proposed | Recheck capacity estimates, skew, restart time, restore procedure and controlled concurrency |
| Team target of 50 million | Unallocated and unverified | Require agreed distribution, hardware budget and rubric confirmation. Archive exact integrated counts, correctness, workload results and cleanup before claiming completion. |

## Capacity, rollback and cleanup

- Forecast table and index bytes by multiplying each table's measured bytes per row at the previous checkpoint by its next count. Measure new tables separately. Add space for TSV chunks, temporary files, redo, undo, binary logs, server files, evidence and any recovery copy. Use measured peak consumption and a team-approved reserve. A 2 GiB pilot floor cannot establish capacity for a larger run.
- Require sufficient free space on every involved filesystem before starting and before each chunk. Set explicit input, memory, time and connection limits. Stop before consuming the reserve. Re-estimate after every checkpoint. Do not extrapolate the pilot rate into a completion promise.
- Use only a newly owned disposable instance, private socket, disabled networking and verified schema. Keep foreign keys, checks and uniqueness enabled. Keep LOCAL INFILE disabled. Restrict any approved server import to a verified private directory. Never load an existing shared or development database.
- Commit bounded chunks in foreign-key order. Record a durable checkpoint only after verifying committed ID ranges, counts and hashes. On error roll back the open transaction. Reconcile ambiguous commits before retrying. Earlier committed chunks require a verified restart or disposal of the isolated instance.
- Validate ownership, unrelated controls, default addresses, currency totals and event aggregates. Close sessions, stop only the owned child and verify workspace identity before cleanup. Retain diagnostic logs when cleanup cannot be confirmed. Archive sanitized manifests and measurements separately from temporary files.
