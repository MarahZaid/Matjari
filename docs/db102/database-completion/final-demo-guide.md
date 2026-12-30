# Matjari — Database completion and demonstration guide

## T03 — Large-scale dataset

- 10,000,000 generated orders.
- 40,000,000 generated events.
- 14,001,325 generated order items.
- 10,000,000 generated payments.
- 200 stores with generated orders.
- Store order counts range from 6,941 to 350,706.
- Recorded loading time: 16,320.082 seconds.
- Zero violations in the loader's integrity checks.
- The final ERD and DDL are complete. All 347 expected schema objects matched the live metadata. Triggers, routines and scheduled events remain unconfirmed.

Evidence: evidence/shared-full-verification.json
and evidence/shared-final-counts.txt.

## T06 — Partitioning

An isolated experiment compared plain and monthly partitioned
analytics projections containing 800,000 events.

Partition key: event_time, using RANGE COLUMNS.

| Query | Plain median | Partitioned median |
|---|---:|---:|
| One month | 53.03 ms | 56.99 ms |
| Two months | 93.43 ms | 97.99 ms |
| Tenant/store scoped | 10.68 ms | 10.63 ms |
| Unbounded | 502.52 ms | 475.82 ms |

EXPLAIN demonstrated pruning to p06 for one month,
p06 and p07 for two months, and all partitions for
an unbounded query.

Results were equal. No general performance improvement was proven.
The canonical events table retains its foreign keys.
The projection remains experimental.

Evidence: evidence/t06-partition.json
and evidence/t06-tested-projection.sql.

## T07 — Backup and recovery

- Full shared dataset backup: approximately 1.7 GiB compressed.
- Gzip and SHA-256 verified.
- Restore on a separate MySQL 8.0.46 instance completed.
- Recorded restore elapsed time: 2863.683 seconds,
  including a temporary suspension.
- Exact row-count verification: 16.845 seconds.
- All 24 table counts matched.
- Local PITR drill: two valid commits recovered, zero lost.
- Local controlled recovery point gap: 0.835 seconds.
- Local incident-to-validated-restore time: 36.014 seconds.

Local PITR measurements are not production guarantees.
Verified on 30 December 2026, after the restore:

- All five logical integrity checks of the restored data passed.
- A daily backup is scheduled at 02:00 server time.
- An unattended run started by cron completed in 229 seconds.
  Its gzip and SHA-256 checks passed.

Operational limitations: off-site storage is not set up,
and the removal of old backups has not been tested.

Evidence: [full restore](evidence/t07-full-restore.md),
[logical checks](evidence/t07-restored-logical-verification.txt),
[scheduled run](evidence/t07-cron-execution.txt)
and [recovery drill](evidence/t07-recovery.json).

## T09 — Monitoring and alerts

| Alert | Threshold | Severity | Operator response |
|---|---|---|---|
| Lock waits | At least one lock wait for 10 s | Warning | Inspect active transactions and lock ordering |
| Deadlocks | New deadlock observed | Warning | Inspect InnoDB status and transaction retries |
| Connections | At least 85% utilization for 10 s | Warning | Inspect connection pool limits and leaks |
| Database monitoring | Configured probe fails | Critical | Check MySQL availability and monitor grants |
| Redis unavailable | Configured Redis probe fails | Critical | Check Redis service, network and memory |
| API errors | At least 5% HTTP 5xx in a sample of at least 10 requests | Warning | Check API logs and failing dependencies |

Health metrics include query throughput, transaction throughput,
latency p95, connections, lock waits, deadlocks and buffer pool hit rate.

Unavailable metrics are reported as unknown rather than zero.

Real isolated tests demonstrated firing and resolution
of lock-wait, deadlock and Redis failure alerts.

Evidence: evidence/t09-monitor.json
and evidence/t09-console.txt.

## Demonstration commands

Run from the repository root.

Read existing verified results:

    cat docs/db102/database-completion/evidence/shared-full-verification.json
    cat docs/db102/database-completion/evidence/t06-partition.json
    cat docs/db102/database-completion/evidence/t07-full-restore.md
    cat docs/db102/database-completion/evidence/t07-recovery.json
    grep 'PASS:' docs/db102/database-completion/evidence/t09-console.txt

For the final live dashboard, use the agreed shared deployment
configuration in read mode with administrator authorization.

Never induce deadlocks, outages or destructive failures
on the original shared database.

## Contributions

- Customer profiles and shipping addresses.
- Transactional shopping cart and checkout.
- Redis session revocation and logout.
- Order lifecycle and audit logging.
- Final merchant, analytics and monitoring APIs.
- Reproducible large-scale generation and resumable shared loading.
- Partition pruning and performance comparison.
- Backup, recovery, PITR and full-scale restore coordination.
- Monitoring alerts and evidence collection.
