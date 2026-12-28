# Shared data loading — reviewed additive proposal (separate from private lab)

**Status, 28 December 2026: carried out.** Pilot, 1M and full load are complete under run ID `final2026`, and the loader's checks passed at each stage ([pilot](evidence/shared-pilot-verification.json), [1M](evidence/shared-one-million-verification.json), [50M](evidence/shared-full-verification.json)). The text below is the plan as it was approved. **Do not run `load` again**, and keep the control table `db102_shared_seed_runs`: it is the record of the load and is not part of the application schema.

Observed Alaa server: alaadere / matjari_shared / MySQL 8.0.46, 181 tenants with active stores, 846 active stores, USD/EUR/ILS. User has SELECT/INSERT/CREATE/UPDATE etc; no DROP or FILE assumption. Keep existing tenants, stores, users, memberships and all original rows. Select 200 existing active stores (one per represented tenant then fill), use actual store currency, existing IDs and auto-increment. Add 50k synthetic users/customers/addresses, 12k products and inventory, 200 store categories, and search outbox at revision 1. No actual people/passwords, mock users cannot log in. No shared changes were made in the assistant environment.

## Preconditions
1. Alaa confirms verified consistent backup, its SHA-256, adequate free space on actual datadir/backing physical drive (>=128 GiB based on conservative 1M extrapolation, not guarantee), binlog/backup headroom, compatible 8.0 schema, and approved maintenance window. Quiesce app mutation traffic, scheduled writers and search worker during shared pilot/full load; do not assume GET_LOCK blocks application writes. Review actual host capacity periodically; abort/resume if low disk. The loader has no filesystem visibility on remote host.
2. Marah and Alaa approve one additive control table `db102_shared_seed_runs` and the new synthetic data. No canonical table ALTER or data deletion; preserve prior data. Use the same run ID throughout. Never restore the lab over the shared database.
3. Use a private Tailscale connection, approved DB TLS CA if configured (`DB_CA_FILE`), account shorouq. No password output, do not store it in .env or pass as command-line argument.
4. Run the read-only plan first. The script checks actual server identity, columns, InnoDB, FK checks and max packet. Actual insert on 8.0 is not yet verified: do a small pilot first.
5. The 50M facts = 10M orders + 40M events. First 5k orders = 25k facts plus dimensions, then 200k orders = 1M cumulative, then full after evidence and review. Dates increase across target year; pilot represents earliest days (Jan 2026), not full-year trends. Synthetic catalogue price snapshots are fixed, current inventory an end-state snapshot, payments educational; no historical stock movements replayed.

## Commands (from repo with both patches and installed API dependencies)
```bash
read -rsp 'MySQL password: ' DB_PASSWORD; echo
export DB_PASSWORD DB_HOST=100.86.41.43 DB_USER=shorouq
node apps/api/scripts/shared-seed.mjs plan final2026
```
After owner confirms backup/capacity/maintenance, use actual values, not example placeholders:
```bash
export DB102_APPROVAL=APPROVED_BACKUP_AND_MAINTENANCE
read -rp 'Verified backup SHA256 from Alaa: ' DB102_BACKUP_SHA256
read -rp 'Free GiB on actual Alaa storage: ' DB102_FREE_GIB
export DB102_BACKUP_SHA256 DB102_FREE_GIB
set -o pipefail
node apps/api/scripts/shared-seed.mjs load final2026 5000 | tee ~/db102-shared-pilot.log
```
The pilot creates a control table and adds the dimensions and first 5k orders. Inserts/checkpoint in one transaction per batch; MySQL auto increments mapped through stable run-specific email/SKU/checkout reference. No manually reserved IDs, FK disabling or LOCAL INFILE. GET_LOCK prevents competing loaders only. If interrupted after commit, repeat the same command and run ID, which reads durable checkpoint. No automatic deleting or rollback of committed batches; abort, preserve evidence and coordinate with owner to remove/reconcile by run identifier if required. The checkpoint verifies batch counts, source mappings, and final SQL row counts, totals, payment counts, event count/scope. A warning or SQL error aborts. No fake verification result.
After pilot success and space recheck:
```bash
node apps/api/scripts/shared-seed.mjs load final2026 200000 | tee ~/db102-shared-1m.log
```
Then **only** after verifying 1M on this actual 8.0 server, owner real capacity recheck and explicit full approval:
```bash
export DB102_FULL_APPROVAL=APPROVED_50M
node apps/api/scripts/shared-seed.mjs load final2026 10000000 | tee ~/db102-shared-full.log
unset DB_PASSWORD DB102_APPROVAL DB102_BACKUP_SHA256 DB102_FREE_GIB DB102_FULL_APPROVAL
```
Full runtime unknown (remote 8.0, network, disk/binlog, indexed INSERT rather than private LOAD DATA). Do not extrapolate the private 62-minute estimate as actual. Record actual checkpoint throughput, disk, network, row counts, restore size. For a read-only recheck use `node apps/api/scripts/shared-seed.mjs verify final2026`. Verification JSON emitted into current directory; review and preserve evidence. Full verify scans events and aggregates order/member totals; run in maintenance window. Recheck search outbox worker and public catalogue after team approval. No changes to frontend or T01–T05.
