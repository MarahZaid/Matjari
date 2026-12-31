# Matjari T08 · Paused after Batch E

**Archived.** [Batch F completed at G2](evidence/batch-f-live.md). The resume sequence below has already been executed. Do not restart at 11037.

Resume at **Batch F preparation and approval** on `feature/t08-replication-ha`. Batch E is complete. Batch F has not been approved or executed. No services were stopped for this pause. The following is the last verified state, 2026-12-30 20:42:57 UTC.

## Topology and checkpoint

- Dedicated Alaa MySQL 8.0.46 source, ID 8201, UUID `2dd61afe-0391-11f2-b226-00155d801291` → Hiba physical replica `matjari-t08-hiba-physical-1`, ID 8203, UUID `9446c4a2-0482-11f2-bda9-8c5d2bc14825`.
- Channel `t08` uses GTID auto-positioning, Tailscale, the fixed `matjari-t08-hiba-physical-relay` to `alaa-dere.tail6c7067.ts.net:13381` and mutual TLS with hostname verification. Hiba has no published MySQL ports. Both nodes had read_only and super_read_only ON.
- Exact executed set on both nodes: `2dd61afe-0391-11f2-b226-00155d801291:1-11037`. Receiver and applier running, zero IO/SQL errors, reported lag 0 s. Cleanup replicated and `t08_batch_e` absent. Leave the forward channel running.
- Never start the stopped `-offline` container alongside its replacement. They share the physical data volume. Preserve the encrypted backups, staging volume, logical recovery checkpoint at statement 2,234, certificates and credentials. Keep the mixed server and application connections untouched.

## Evidence to reuse

[Physical restore](evidence/physical-restore.md) verified 74,308,796 rows, 24 tables, 69 indexes and 29 FKs. [Channel activation](evidence/physical-channel.md) records TLS and isolation. [Batch E](evidence/batch-e-live.md) verified 61 data commits, 12,021 rows, error 1290 on a replica write attempt and 65 GTIDs including setup and cleanup. Do not repeat these tests.

[Timing records](evidence/batch-e-timing.tsv) cover all 61 commit pairs. Clock skew prevents reliable one-way latency. Replica-local queue-to-apply median / p95 / max in ms: 1 row, 16/20 samples, 228.78 / 660.91 / 660.91. 100 rows, 0/20, unavailable. 500 rows, 4/20, 520.51 / 846.10 / 846.10. Polling missed overwritten records. No workload trend can be inferred.

## Resume sequence

1. Read [Batch F](BATCH_F.md) and obtain explicit approval for the controlled exercise before changes. Confirm operators, fencing, abort criteria and recovery ownership. No failover or promotion is authorized yet.
2. Check only current readiness via read-only status and GTID queries on the dedicated pair. Compare both GTID differences against the checkpoint, channel health, protections and retained logs. Stop on drift. **Do not run the old physical-channel.sh status/start path unchanged** as it pins 10972. Prepare boundary-aware restart checks. Restarts require tmpfs certificate reattachment and private password entry.
3. Before promotion, verify a recoverable baseline and log chain, then prepare and test a restricted reverse route. Hiba needs independent server TLS, a dedicated reverse account and narrow ingress. Lock the copied local stream account under isolation before enabling a listener. Never run both replication directions together.
4. Follow the approved plan for the final marker and drain, hard fencing of Alaa, timed Hiba test commit, reverse catch-up, verified failback and cleanup. Record RTO, missing GTIDs, markers and final protections. If fencing or reconciliation is uncertain, keep both sealed. Never reset GTIDs or skip transactions.
