# T08 · Matjari replication and high availability

**[Authoritative T08 final report](T08_FINAL_REPORT.md)** · [G2 recovery](G2_RECOVERY.md)

**Current checkpoint · Batch F passed 2026-12-31.** The isolated cross-machine channel was last verified from Alaa 8201 to Hiba 8203. Both servers were sealed. Forward lag was 0 s at final verification. Test schema removed, reverse stopped. No shared application cutover.

[Physical restore](evidence/physical-restore.md) · [Channel verification](evidence/physical-channel.md) · [Batch E workload and measurement limits](evidence/batch-e-live.md) · [Batch F measured failover and G2 evidence](evidence/batch-f-live.md) · [Runbook archive](BATCH_F_DRILL.md)

The controlled cross-machine switch measured 161.774 s writer RTO including coordination, zero observed acknowledged transaction loss, 2.198 s recovery, 2.450 s reverse catch-up and 28.071 s failback. The separate local application experiments below use different timing boundaries.

**Phase 1 completed locally on 2026-12-28 at base 1bd4dc7.** No shared deployment. The final submission rubric lists replication and high availability as an optional bonus and asks for replica lag and GTID evidence. The table covers the additional T08 lecture exercises on slides 50–51. The [cross-machine experiment](T08_FINAL_REPORT.md) followed on 30 and 31 December.

[Operator and demo guide](RUNBOOK.md) · [Alaa's checklist](FOR_ALAA.md) · [T07 and persistent replica](SHARED_DEPLOYMENT.md) · [Experiment source](../../../database/experiments/t08/)

## Evidence checklist

| Lecture step | Observed result | Local records |
|---|---|---|
| 1. Build | Two MySQL 8.0.46 servers. Restored 1,792,238-byte dump with matching GTID set. Auto-position 1, both threads Yes, zero IO/SQL errors. | [Setup and health](evidence/local/proof.json) |
| 2. Prove | CHECKSUM TABLE matched for orders 2925000794 and products 2010289614. INSERT, UPDATE, DELETE, blocked direct write and stop/resume passed. | [Checksums and probes](evidence/local/proof.json) |
| 3. Lag | 2,675 background order inserts plus 60 markers in 60.011 s. Median 4.42 ms, nearest-rank p95 7.09 ms, max 9.48 ms. | [Samples](evidence/local/lag.json) |
| 4. Stale reads | 996 misses in 1,000 immediate replica reads. Zero in 1,000 primary-after-write reads. | [Missing order IDs](evidence/local/stale.json) |
| 5. Manual promotion | Killed only the lab source, verified GTID drain, manually authorized promotion, changed app pool, logged in and completed a new order in both runs. | [Async](evidence/local/async.json) · [Semi-sync](evidence/local/semi.json) |
| 6. RPO and RTO | 0 of 20 acknowledged orders missing per run. Kill to first successful new checkout 26.242 s async and 41.013 s semi-sync. Both old sources safely rejoined. | [Async timeline](evidence/local/async.json) · [Semi-sync timeline](evidence/local/semi.json) |
| 7. Pool | 312.42, 464.39, 539.52 and 645.90 HTTP requests/s for unpooled, 1, 4 and 8 connections. | [Timings](evidence/local/pool.json) |
| 8. Routing | Two eligible detail reads on replica, one lag fallback, six transaction acquisitions. Guest 401, own store 200, other tenant 403, stale stock rejected 409, checkout 201 and immediate order visible. | [HTTP assertions](evidence/local/routing.json) |

![One-second markers measuring elapsed time from commit acknowledgement to a successful replica read](evidence/local/lag.svg)

### Method and limits

Two independent native lab builds produced the proof/load group and the application/drill group. The Docker engine was unavailable and its service restart risks could not be inspected. The fallback used private tmpfs directories, loopback replication with TLS, socket-only admin and app clients, and no shared credentials. A disk-backed initialization timed out. The measurements cover a single host and volatile storage. They exclude network distance, host loss and durable media recovery.

The runner applied migrations 001–011 on a fresh schema with 2 tenants, 2 stores, 10,000 products, 10,000 inventory rows and 1,000 initial order headers. Synthetic lag and stale-read writes use order headers. The routing and failover tests use actual Matjari HTTP checkout transactions. Fixtures do not model 50 million rows or final team schema changes.

```mermaid
flowchart LR
  H[Loopback HTTP harness] --> A[Matjari createApp]
  A -->|default and transactions| P[Writer pool · primary 8101]
  A -->|anonymous product detail with GTID fence| R[SELECT-only pool · replica 8102]
  P -->|ROW binlog · GTID auto-position| R
  R -. lag or connection failure .-> P
```

### Lag and batching

Seconds_Behind_Source varied between 0 and 1 second. The finer measure starts after the client receives commit acknowledgement and stops when the order is first observed. It includes query and polling overhead. The 1,000 immediate-read trials queried without waiting. These are separate tests. Neither the miss rate nor lag represents a production forecast.

| Same 10,000 product rows | Time through final commit | Catch-up after final commit | Total |
|---|---:|---:|---:|
| One transaction | 210.76 ms | 289.98 ms | 500.75 ms |
| 20 batches of 500 | 275.67 ms | 49.46 ms | 325.14 ms |

Catch-up includes fetching the watermark and waiting for its execution. Each strategy ran once, sequentially. Batches allow overlap but expose intermediate states. They are unsuitable if the entire change must commit atomically.

### Recovery timeline in seconds after SIGKILL

| Mode | Fenced | Detected | Drained | Manual wait | Promoted | First new order | Observed loss |
|---|---:|---:|---:|---:|---:|---:|---|
| Async | 0.111 | 0.322 | 0.346 | 25.266 | 25.617 | 26.242 | 0/20 |
| Semi-sync | 0.100 | 0.306 | 0.312 | 40.120 | 40.438 | 41.013 | 0/20 |

The full RTO includes the terminal confirmation delay and opening a fresh application session. Subtracting the recorded manual interval gives 0.976 s and 0.893 s of other elapsed work. These derived values are not automatic-failover benchmarks. The semi-sync counter sample just before the last checkout reported one client, 40 acknowledged transactions and zero unacknowledged transactions. The sample does not cover the final checkout. Post-rejoin status captured a 2-second lag indication in both drills even after GTID wait and matching orders, products and inventory checksums.

The workload stopped at the twentieth confirmed checkout with no request in flight. Observed RPO is expressed as lost confirmed orders. A time-based bound cannot be inferred. Async can lose a commit that has not reached the replica. Semi-sync waits for receipt, not application, and can fall back to async on timeout. No network partition, ambiguous commit, split-site crash or forced semi-sync timeout was tested. A replica also propagates mistakes and cannot replace T07 backups.

### Pool and routing decision

Eight concurrent clients issued 200 measured requests per configuration after eight warm-ups on the actual public product detail route. The unpooled version opened a new socket connection per query. Size 8 was fastest in this short fixed-order benchmark and is the local choice for this workload. Functional tests used four primary and two reader connections. Production sizing needs the shared connection budget, concurrency and repeated measurements.

The isolated [adapter](../../../database/experiments/t08/application.mjs) accepts only an anonymous GET for a numeric product detail path and the known public SELECT shape. Existing active-store and product predicates remain intact. The reader has SELECT only. The adapter obtains the primary GTID watermark and waits up to 100 ms for execution before dispatch. A lag timeout or handled connection failure uses the primary. Unknown SQL, authenticated or cookie-bearing requests, categories, stock decisions, user and membership checks, orders, event writes, transactions and locking reads stay on the primary. No backend routes were changed.

The test stalled the applier, renamed a product and depleted stock on the primary. The public response reflected the new name via fallback, and adding stale stock was denied. The harness disables public events, external search and Redis. It manually replaces pools at promotion. The watermark adds primary work and cannot fence concurrent writes after capture. The adapter is a scoped demonstration, pending team review before integration.
