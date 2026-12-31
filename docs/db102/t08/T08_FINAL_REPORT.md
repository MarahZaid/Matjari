# Matjari · DB102 T08 — Replication and high availability

**Final result — PASS for the controlled, isolated two-machine exercise.** At 11:02:35 UTC on 31 December 2026, Alaa's dedicated source and Hiba's physical replica agreed on both GTID intervals. Hiba had applied the cleanup, both forward threads were running, lag read 0 seconds, and both servers had both read-only protections enabled. Reverse replication was stopped and its listener closed. This is the last recorded state. The submission review did not query live systems.

**What was demonstrated.** A physical restore of 74,308,796 rows, authenticated cross-machine replication, a real promoted commit after hard fencing, reverse application of that commit, and a return to the original direction. One planned exercise lost zero acknowledged transactions at the measured boundary. Operators controlled every role change. The shared application stayed on its existing database throughout. Neither automatic failover nor application-level availability was established.

[Architecture](#architecture) · [Local experiments](#local-experiments) · [Batches A–D](#batches-a-through-d) · [Batch E](#batch-e) · [Batch F](#batch-f) · [Recovery](#recovery) · [Reproducibility](#reproducibility) · [Video](#video) · [Group report](#group-report)

## Architecture

The original mixed instance hosted other databases, logged unfiltered ROW events and had GTID mode off. A replica-side filter acts after receipt and could expose unrelated binlog data. Changing source filters or GTIDs would also affect the shared server's recovery history. The operators instead restored an approved Matjari-only post-load, pre-merge snapshot into an independent source. Later changes to the mixed writer are outside this evidence. See the [isolation decision](FOR_ALAA.md) and [future deployment proposal](SHARED_DEPLOYMENT.md).

```mermaid
flowchart TB
    subgraph Existing["Existing application boundary"]
        API["Matjari API"] --> M["Mixed MySQL instance"]
    end
    subgraph A["Alaa · Ubuntu WSL2"]
        S["Dedicated MySQL 8.0.46 · 8201"]
        SF["Loopback + Tailscale Serve · TCP 13381"]
        S --> SF
        S --> P["XtraBackup → xbstream → zstd → age"]
    end
    subgraph H["Hiba · Windows + WSL2 + Docker Desktop"]
        Q["Outbound-only forward relay"]
        R["Physical MySQL 8.0.46 · 8203"]
        B["Encrypted parts → staging → prepared copy"]
        X["Temporary Windows relay · TCP 13383"]
        B --> R
        Q -->|t08 events| R
        R -.->|Only during reverse phase| X
    end
    M -.->|One approved schema export| S
    P -->|Eight encrypted parts| B
    SF -->|GTID stream over Tailscale and mutual TLS| Q
    X -.->|t08_reverse events to Alaa| S
```

Arrows depict **data flow**. Hiba initiates the forward connection. Alaa initiates the temporary reverse connection. The directions were mutually exclusive. The temporary Windows relay was closed after the reverse phase. Staging, the logical fallback and the active data volume are separate. The two physical container configurations **share one data volume** and must never run together.

| Role | ID | UUID shorthand used below | Storage and access |
|---|---:|---|---|
| Alaa, dedicated source | 8201 | A = `2dd61afe-0391-11f2-b226-00155d801291` | Existing dedicated datadir, transient systemd unit, loopback TLS, local socket administration |
| Hiba, physical replica | 8203 | H = `9446c4a2-0482-11f2-bda9-8c5d2bc14825` | D-backed Docker volume, internal quarantine network, no published MySQL port, socket-only normal service |
| Hiba, incomplete logical fallback | 8202 | Excluded from replication | Preserved volume, encrypted seed and transactional cursor. Never use its GTIDs as proof of data completeness |

**Why GTIDs.** A transaction retains its originating server UUID and sequence number across replicas. Auto-position requests missing transactions independently of binlog rotation. After promotion, equality requires both A and H intervals. We checked set differences in both directions and matched application-level proof rows. A zero lag counter alone cannot show that a write arrived. Asynchronous replication can lose an acknowledged transaction that has not reached the survivor.

## Local experiments

The [disposable lab](RUNBOOK.md) on 28 December used two MySQL 8.0.46 processes, IDs 8101 and 8102, isolated loopback traffic and temporary storage. Docker was unavailable for that phase and disk-backed initialization timed out. The native lab used its own credentials and a separate application harness. The proof/load group and application/drill group were independent builds. These measurements describe one host.

| Question | Recorded result | Evidence |
|---|---|---|
| Can a seeded replica apply changes? | 1,792,238-byte dump, matching order and product checksums, INSERT/UPDATE/DELETE observed, direct write denied and stop/resume passed | [Proof](evidence/local/proof.json) |
| How soon was a committed order visible? | 2,675 background inserts plus 60 markers in 60.011 s. Client acknowledgement to first successful replica read, median 4.42 ms, nearest-rank p95 7.09 ms, maximum 9.48 ms | [Samples](evidence/local/lag.json) |
| How did batching affect catch-up? | Same 10,000 products. One commit took 289.98 ms to catch up after commit, 500.75 ms overall. Twenty batches of 500 took 49.46 ms and 325.14 ms respectively. One run per strategy. Intermediate states are visible with batching | [Lab analysis](README.md) |
| Did immediate replica reads miss new orders? | 996 misses in 1,000 immediate replica reads and zero in 1,000 primary-after-write reads | [Trials](evidence/local/stale.json) |
| Could the lab recover after killing its own source? | Manual asynchronous drill, 26.242 s to new checkout, 0/20 confirmed orders lost. Semi-sync, 41.013 s, 0/20 lost. Both sources rejoined | [Async](evidence/local/async.json) · [Semi-sync](evidence/local/semi.json) |
| Did pooling help this workload? | Eight clients, 200 measured requests per configuration. Unpooled, 1, 4 and 8 connections yielded 312.42, 464.39, 539.52 and 645.90 requests/s in that order | [Pool](evidence/local/pool.json) |
| Was read routing bounded? | Two eligible anonymous detail reads reached the replica, one lag fallback and six transaction acquisitions. Unauthorized and wrong-tenant access remained denied. Stale stock rejected, checkout succeeded | [Routing](evidence/local/routing.json) · [Adapter](../../../database/experiments/t08/application.mjs) |

![Local commit acknowledgement to replica visibility, 60 markers](evidence/local/lag.svg)

The local adapter waited up to 100 ms on a primary GTID watermark for the approved public query and fell back to the primary. Transactions, locking reads and authenticated requests stayed on the writer. This adds primary work and cannot exclude writes after watermark capture. It was never deployed to the shared application. The lab TLS test did not establish production identity verification. Local failover timings included 25.266 s and 40.120 s of manual wait respectively. There was no in-flight request at the kill. Semi-sync can acknowledge receipt before application or fall back on timeout. The observed runs do not establish a production pool size, an HA guarantee or superiority of either replication mode.

## Batches A through D

### A · Build an isolated source

Alaa used the [dedicated configuration](../../../infrastructure/replication/alaa.cnf) and [bootstrap script](../../../infrastructure/replication/alaa-a.sh). The source used its own datadir, socket, log prefix, process and resource limits. Initial networking and X Protocol were disabled. GTID consistency, ROW logging, full row images, durable commit settings and replica auto-start suppression were enabled. The event scheduler was disabled. Administration used socket authentication. The first observed dedicated transaction was A:1. The [A/B execution card](../../../infrastructure/replication/ALAA.md) and [snapshot reconciliation](SNAPSHOT.md) preserve the original setup. There is no separate public raw bootstrap transcript.

### B · Restore and reconcile the accepted source snapshot

The [importer](../../../infrastructure/replication/alaa-b.py) checked the pinned gzip archive (1,762,458,681 bytes). The original export used a consistent transaction and excluded the mixed server's GTID history. Restoring on 8201 created an independent history ending at A:1–10972, primary.000010 position 1,008,080,396. All 24 table counts matched the [paired baseline](../../../infrastructure/replication/expected-counts.tsv). All 29 FK checks found zero orphans. The [reconciliation tool](../../../infrastructure/replication/reconcile-b.py) compared the private capture with the original pinned reports.

The loader's 50 million generated order and event facts are a subset of the database. Full counts include earlier records and related tables. Two proposed lab indexes were absent from the accepted snapshot and were left alone. The available reports do not independently establish live migration parity, per-currency sums or byte-for-byte equality.

### C · Establish the secure route

A dedicated CA signed distinct server and client identities. Tailscale Serve forwarded the dedicated source port to loopback. MySQL saw the local forwarded peer, so a host restriction alone could not distinguish devices. The [approved Option B](BATCH_CD.md) allowed other tailnet members to reach the greeting on TCP 13381. Risks include attempted logins and connection exhaustion. The stream login required its own password, the pinned certificate issuer and subject, and only the global replication-stream privilege. That privilege can read the dedicated binary logs. No access to the mixed server was granted.

The [peer record](evidence/batch-c-peer.md) and [authentication output](evidence/batch-c-verify.txt) show identity verification with the pinned CA, TLS_AES_256_GCM_SHA384 on the authenticated probe, and error 1045 with a missing client certificate or incorrect password. The [exchange helper](../../../infrastructure/replication/hiba-exchange.sh) checked the public materials. The private keys stayed with their owners. The authorized network exception remained specific to this exercise.

### D · From a logical checkpoint to a physical replica

The [logical receipt](evidence/batch-d-receipt.md) passed authenticated CMS decryption, manifest, compressed digest, gzip and header checks at A:1–10972, primary.000011 position 197. A Windows update window coincided with importer exit 255. The [recovery record](evidence/batch-d-recovery.md) documents a recovered prefix of 1,178 inserts and 7,612,212 rows. The [continuation helper](../../../infrastructure/replication/resume_d.py) coupled cursor updates and inserts in one InnoDB transaction. At 900 s it reached 9,202,591 rows, about 1,767 additional rows/s. The operator's later graceful stop (exit 0) was at statement 2,234 and 14,358,092 rows. The earlier recovery note ends before this final operator checkpoint. The partial import had already recorded the seed GTID set. Starting replication from it would have mistaken incomplete data for a complete restore.

Windows disk and memory pressure and the measured import rate motivated a physical copy. The source reported Linux x86-64 MySQL 8.0.46, a 16 KiB page size, compatible case settings, about 20.35 GiB allocated and unencrypted tablespaces. The apparent external paths were internal undo and system paths. The active keyring proxy had no loaded keyring component or keys in the supplied inventory. These facts apply to this snapshot only.

**Backup path.** Native Ubuntu tools were extracted privately from pinned packages without replacing the MySQL installation. XtraBackup 8.0.35-36 streamed xbstream into Zstandard and recipient-encrypted age output in bounded parts. The first [backup script](../../../infrastructure/replication/alaa-physical.sh) reported an invalid archive size at the downstream writer. The [targeted retry](../../../infrastructure/replication/alaa-physical-retry.sh) checked for prior staging and logs, verified the existing tool tree, handled internal space-zero ibdata1 explicitly, and separated pipeline status from archive errors. No version-check bypass or large plaintext transfer archive was needed. The original private failure log is outside this submission.

**Receipt and restoration.** All eight parts matched the independently pinned manifest. The [receipt verifier](../../../infrastructure/replication/hiba-physical-receipt.sh), [restore driver](../../../infrastructure/replication/hiba-physical.sh) and [pinned options](../../../infrastructure/replication/physical-options.bash) kept the encrypted input, stage and new replica storage separate. The stream decoded to 21,291,420,584 bytes from 3,977,973,339 encrypted bytes. Prepare completed at LSN 24097058233. Prepare and copy-back both matched primary.000012 position 197. The sys_config warning was also seen in the disposable test. The replica acquired a fresh identity with the same executed GTID set. Its purged set contained the snapshot interval while the source's purged set was empty. No GTIDs were injected or reset.

| Destination phase, 30 December UTC | Elapsed |
|---|---:|
| Receipt recheck and extraction | 10 min 58 s |
| XtraBackup prepare | 18 s |
| Copy-back and ownership | 9 min 7 s |
| Isolated launch | 6 s |
| Validation through temporary-space failure | 1 h 00 min 28 s |
| Streaming subtotal comparison and final checks | 1 min 13 s |
| **Extraction start to validation finish including gaps** | **1 h 29 min 35 s** |

The total includes monitoring and the interval between attempts. It excludes source backup and transfer. No measured end-to-end transfer duration is claimed. The original SQL subtotal aggregation exhausted the 256 MiB temporary filesystem. The [validator](../../../infrastructure/replication/physical-validate.py) used bounded integer-cent aggregation over all items and checked generated orders without restarting MySQL. Minimum sampled available Windows memory was 833 MiB, an operational reason to monitor resources during future restores.

| Offline validation | Result |
|---|---|
| Full dataset | **74,308,796 rows across 24 InnoDB tables** |
| Structure | 23 normalized application definitions plus loader definition and primary key, 69 indexes, 29 FK checks, zero detected orphans |
| Orders / items / payments / events | 10,000,001 / 14,001,326 / 10,000,001 / 40,000,005 total rows respectively |
| Generated subset | 10,000,000 orders, 14,001,325 items, 10,000,000 payments and 40,000,000 events. 400,525 cancellations |
| Loader and domain checks | Verified through order 10,000,000. Zero detected invalid totals, item/scope, payment, event scope or subtotal discrepancies |

See [all 24 exact counts and resource samples](evidence/physical-restore.md) and the [restore procedure](PHYSICAL_RESTORE.md). Only after validation did the [channel driver](../../../infrastructure/replication/physical-channel.sh) attach the outbound relay and activate t08 with GTID auto-position, TLS 1.2/1.3 and source hostname verification. The [activation record](evidence/physical-channel.md) shows both threads, four workers, zero errors and a heartbeat. The empty initial retrieved set reflected an idle source. Batch E then demonstrated delivery.

### Full physical row inventory

Exact snapshot counts, paired alphabetically to keep the table compact. These are the validated restore counts before the temporary experiments.

| Table | Rows | Table | Rows |
|---|---:|---|---:|
| `audit_logs` | 22 | `order_items` | 14,001,326 |
| `cart_items` | 0 | `orders` | 10,000,001 |
| `carts` | 1 | `payments` | 10,000,001 |
| `categories` | 201 | `product_media` | 2 |
| `checkout_requests` | 1 | `product_search_outbox` | 12,003 |
| `customer_addresses` | 50,001 | `products` | 12,002 |
| `customers` | 50,001 | `store_categories` | 9 |
| `db102_shared_seed_runs` | 1 | `store_media` | 0 |
| `events` | 40,000,005 | `stores` | 1,000 |
| `inventory` | 12,002 | `tenant_memberships` | 20,001 |
| `inventory_adjustment_requests` | 5 | `tenants` | 200 |
| `inventory_movements` | 8 | `users` | 150,003 |

## Batch E

[Source workload](../../../infrastructure/replication/alaa-batch-e.py) · [Observer](../../../infrastructure/replication/hiba-batch-e.py) · [Procedure](BATCH_E.md) · [Results](evidence/batch-e-live.md) · [Timing TSV](evidence/batch-e-timing.tsv)

The observer started first. A unique one-row marker at A:10975 followed two setup DDLs. Three groups of 20 transactions were paced at roughly one per second. The observer matched all 61 commits and 12,021 rows through A:11035, checked payloads, sequence, sizes and unique tokens, and observed error 1290 for a rollback-only, zero-match update on the replica. Receipt confirmation preceded two cleanup DDLs. Both nodes reached A:1–11037 with the test schema absent and zero reported lag. The interval advanced by 65 GTIDs.

| Rows per commit | Matched timings / attempts | Median ms | Nearest-rank p95 ms | Maximum ms |
|---:|---:|---:|---:|---:|
| 1 | 16 / 20 | 228.78 | 660.91 | 660.91 |
| 100 | 0 / 20 | Unavailable | Unavailable | Unavailable |
| 500 | 4 / 20 | 520.51 | 846.10 | 846.10 |

The table excludes the initial proof row. It measures queue start to worker apply completion on Hiba's own clock. Some source-to-replica timestamp differences were negative, so the 61 timestamp pairs cannot establish one-way network delay. Polling missed overwritten last-event records. Only 20 of 60 workload transactions had matched local timings. With four samples, the nearest-rank p95 is the maximum. No trend by workload size can be established. The 0-second status samples are a separate, coarse indicator.

## Batch F

[Preparation and recovery history](BATCH_F.md) · [Firewall evidence](evidence/batch-f-firewall.md) · [Direction check](evidence/batch-f-direction.md) · [Executed runbook](BATCH_F_DRILL.md) · [Live evidence](evidence/batch-f-live.md)

**Preparation.** After a laptop shutdown, the original replica had exited and the disposable forward relay was absent. The saved volume, identity, protections and GTIDs survived. The team restored the forward path, locked the copied stream login locally and provisioned a distinct certificate-restricted reverse account. Only local account DDL used a session without binary logging. The subsequent experiment transactions were logged normally.

The shared tailnet policy was broad. Windows Firewall explicitly blocked other IPv4 sources for Hiba's specific address and TCP 13383 and allowed Alaa on the Tailscale interface. Alaa connected, timed out under a temporary explicit deny and reconnected after removal. The first reconnect window expired, so the final positive observation used a new disposable listener. No independent third-peer rejection test was performed. The [firewall helper](../../../infrastructure/replication/t08-f-firewall.ps1) and [temporary relay](../../../infrastructure/replication/hiba-f-relay.ps1) added effective-rule checks, an exact peer-IP check, an isolated loopback target and mutual TLS. No reverse MySQL port was published by Docker.

The first verification script suppressed field labels needed by its parser. The retry proved both threads ran but used the wrong heartbeat column. The corrected [reverse checker](../../../infrastructure/replication/alaa-f-reverse.sh) uses COUNT_RECEIVED_HEARTBEATS. The later transaction exercise collected an actual reverse heartbeat increase. No extra verification run was counted as transaction proof.

### Controlled direction change

```mermaid
sequenceDiagram
    participant A as Alaa 8201
    participant O as Operators
    participant H as Hiba 8203
    A->>H: Forward schema, table and marker 1
    H->>O: G0 equal, marker 1 verified
    O->>A: Timed GO, stop dedicated service
    A-->>O: PID gone, unit inactive, socket and listener absent
    O->>H: Confirm fence, stop t08 and recheck G0
    H->>H: Commit marker 2 as H:1, reseal and read back
    H-->>O: G1 proof, stop RTO clock
    O->>H: Switch sealed owner and open restricted TLS relay
    O->>A: Recover sealed at G0, start t08_reverse only
    H->>A: Apply H:1 and receive heartbeat
    A-->>O: Both tokens, G1 equal, reverse stopped
    O->>H: Close relay, restore original owner, start t08
    H-->>O: Forward healthy at G1
    O->>A: Authorize scoped cleanup
    A->>H: Drop proof table and empty schema
    H-->>O: G2 equal, schema absent, forward healthy
```

Operators froze other administrative activity. Alaa's dedicated service used Restart=no. The timed GO began only after Hiba had received the last acknowledged marker. Alaa confirmed PID removal, an unloaded inactive unit and absence of the socket, PID file and dedicated listener. Network silence alone would have been insufficient. Hiba stopped its forward channel and checked both GTID differences and the original marker again before accepting write authority.

For this test, promotion authorized one privileged local insert. Ordinary sessions remained read-only. The designated administrator briefly lifted super_read_only during each authorized write window and immediately resealed. A fresh session checked both rows. Alaa restarted sealed at G0 with no auto-started channel. The recovered server then applied the H-originated transaction and matched both random tokens. A heartbeat count increase was required after the row check. Reverse stopped before the original forward channel resumed. Cleanup was restricted to the uniquely named proof schema after checking both rows and excluding additional objects.

| Boundary | Exact executed set in shorthand | Proof |
|---|---|---|
| Entry | A:1–11037 | Forward healthy and sealed |
| G0 | A:1–11040 | Two DDLs and first marker. Both differences empty before promotion |
| G1 | A:1–11040, H:1 | Hiba's logged insert. Alaa recovered from G0, applied H:1 and verified both rows |
| G2 | A:1–11042, H:1 | Two logged drops replicated. No missing or extra transactions, test schema absent |

| Measurement | Observed | Clock and interpretation |
|---|---:|---|
| Planned writer RTO | **161.774 s** | Hiba monotonic time from GO at 10:50:08 UTC through commit, reseal and independent read at 10:52:50. Includes operator handoffs |
| Observed RPO | **0 acknowledged transactions lost** | G0 on both servers and marker 1 present at fencing. No general bound for another incident |
| Alaa recovery | 2.198 s | Dedicated service startup through sealed G0 validation |
| Reverse catch-up | 2.450 s | Reverse START through G1 and both row checks. Heartbeat wait followed this interval |
| Reverse heartbeat | Count reached 2 | Alaa's operator summary confirmed the result. Exact timestamp and initial count were not retained in that summary |
| Failback | 28.071 s | After port closure check through container switch, forward restart and verification at 10:59:53 UTC |

These separate intervals exclude different coordination gaps and should not be added as a downtime measure. The trial used a deliberate drain and hard stop. It did not simulate a split network, an unresolved commit, unplanned loss of both hosts or a production application switchover.

### Final checkpoint

Alaa reported sealed cleanup at 11:01:28 UTC. Hiba verified the following full executed set at 11:02:35 UTC on 31 December 2026. Both differences were empty.

```text
2dd61afe-0391-11f2-b226-00155d801291:1-11042,
9446c4a2-0482-11f2-bda9-8c5d2bc14825:1
```

| Signal | Final recorded value |
|---|---|
| Direction | Alaa 8201 → Hiba 8203, channel t08. Reverse configured and stopped |
| Source read and executed position | primary.000013, 1151 on both counters. Hiba local physical-bin.000009, 816 |
| Replication | Receiver Yes, applier Yes, lag 0 s, IO and SQL errors 0, no worker errors |
| Authentication | Auto-position 1, TLS and server certificate verification Yes |
| Liveness | Six forward heartbeats, last 11:02:28.505864 UTC |
| Safety | Both flags ON at both ends, test objects removed, reverse container exited 0 and TCP 13383 closed |

## Recovery

The [G2 operator procedure](G2_RECOVERY.md) is the current restart reference. The original [snapshot](SNAPSHOT.md), [logical fallback](evidence/batch-d-recovery.md), [physical restore](PHYSICAL_RESTORE.md) and [exercise steps](BATCH_F_DRILL.md) describe earlier states. Never substitute a pre-promotion interval for G2. The physical backup alone ends at A:10972. Recovering G2 from a backup requires a separately verified retained history including H:1. A missing interval, uncertain source ownership or a different UUID requires investigation before starting any channel.

The service and relay are transient. Container restarts lose tmpfs TLS files and session-supplied passwords. Check Alaa's source identity, both protections, reverse OFF and the approved route before deciding if startup is needed. On Hiba require exclusive volume ownership, the original container, no reverse listener, both protections, exact G2 and pinned TLS. Use only the G2 paths. They reject drift even if the change is legitimate. Keep backups, staging, logs and the logical fallback. No GTID reset, forged transaction, skipped event or automatic reseed is part of recovery.

### How to read a G2 comparison

The following read-only SQL illustrates the guard on each **dedicated** MySQL socket during an authorized inspection. For submission review use the archived output instead. The two difference columns must both be empty. Use the current server UUID to distinguish the peers. Check thread states and purged history separately.

```sql
WITH checkpoint AS (
  SELECT CONCAT('2dd61afe-0391-11f2-b226-00155d801291:1-11042,',
                '9446c4a2-0482-11f2-bda9-8c5d2bc14825:1') AS wanted
)
SELECT @@server_uuid AS node_uuid,
       GTID_SUBTRACT(wanted, @@GLOBAL.gtid_executed) AS missing,
       GTID_SUBTRACT(@@GLOBAL.gtid_executed, wanted) AS unexpected,
       @@GLOBAL.read_only AS read_only_flag,
       @@GLOBAL.super_read_only AS super_read_only_flag
FROM checkpoint;
```

## Reproducibility

### Safe offline review

From the repository root with Python 3, run the following against the saved files. No service, private key, shared data or external connection is required. The original local verifier checks the saved lag chart when present. The submission check also compares counts, recomputes timing summaries, checks G2 and resolves report links.

```bash
python3 -B database/experiments/t08/verify.py
python3 -B database/experiments/t08/verify_submission.py
python3 -B infrastructure/replication/test_g2_offline.py -v
```

| Review objective | Starting point |
|---|---|
| Evaluate saved local experiments | [Local method](README.md), [harness](../../../database/experiments/t08/run.mjs), [offline assertions](../../../database/experiments/t08/verify.py) |
| Reconcile original seed and source design | [A/B card](../../../infrastructure/replication/ALAA.md), [baseline](../../../infrastructure/replication/expected-counts.tsv), [snapshot decision](SNAPSHOT.md) |
| Trace authentication, logical import and physical replacement | [C/D card](BATCH_CD.md), [recovery planning](evidence/batch-d-recovery.md), [physical record](evidence/physical-restore.md) |
| Recalculate lag and inspect failover | [Timing TSV](evidence/batch-e-timing.tsv), [drill implementation](../../../infrastructure/replication/batch-f-drill.sh), [measured results](evidence/batch-f-live.md) |
| Recover an existing pair after a shutdown | [G2 runbook](G2_RECOVERY.md), [source guard](../../../infrastructure/replication/alaa-g2.sh), [G2 policy](../../../infrastructure/replication/g2.bash), [forward channel](../../../infrastructure/replication/physical-channel.sh) |

The [G2 fixture tests](../../../infrastructure/replication/test_g2_offline.py) require Bash and Python with SQLite. They exercise command selection, a small model of GTID equality and the stopped-container validator using synthetic metadata. The new restart modes have not been run on the live pair. WSL service recreation, Docker behavior and actual TLS reconnection still require a separately authorized operational window.

**Submission scope.** Include this report, the relative supporting documents, redacted evidence and reviewed source files. The [physical forward relay helper](../../../infrastructure/replication/hiba-f-forward.sh) and [switch helper](../../../infrastructure/replication/hiba-f-switch.sh) illustrate how the operators separated directions. Historical scripts and logs contain machine-specific identifiers and paths. Use the report alone for public presentation. Keep private operator directories, raw database backups, configuration secrets, key files, host logs and command history out of the submission.

### Rebuilding under separate authorization

A reproducible method requires equivalent isolated hosts and new identities. Raw dumps, binlogs, private captures, personal machine paths, network identities, certificates and credentials are outside the public report. Some historical helpers contain machine-specific pins. A fresh deployment must issue its own keys, use unique server IDs and UUIDs, select empty storage, review all pins and digests, and re-establish trusted handoffs. Do not run project-specific historical commands against this pair. Times, GTIDs and file offsets will differ.

1. For a fresh **disposable local** reproduction, follow the [lab guide](RUNBOOK.md) on a separate host with free ports, MySQL 8.0.46, Node 22, API dependencies and adequate tmpfs. The historical command was `node database/experiments/t08/run.mjs all`. This creates databases and runs destructive lab-only drills. Verify a new result directory separately. Never use a live T08 port or volume.
2. For the **cross-machine** path, obtain an authorized, schema-scoped consistent export. Audit its SQL and digest. The original sequence in the replication directory included `python3 alaa-b.py check`, `bash alaa-a.sh` and `python3 alaa-b.py restore`. Validate counts, constraints, source-only GTIDs, storage limits and sealed startup before granting replication privileges.
3. Establish CA trust and validate hostnames, client identity and failure cases. The original verifier was `bash infrastructure/replication/hiba-exchange.sh verify`. Stream only the dedicated datadir with the verified physical toolchain. Independently authenticate the encrypted manifest, then use `bash infrastructure/replication/hiba-physical.sh receipt` with reviewed pins. On fresh volumes the historical phase arguments were `--approved-extract`, `--approved-prepare`, `--approved-copy`, `--approved-boot` and `--approved-validate`. Inspect each phase separately. Do not chain past failed evidence.
4. Start forward replication only after identity separation and offline validation. Compare full GTID sets, thread state, channel direction, TLS and markers. In the historical E run, `python3 -I infrastructure/replication/hiba-batch-e.py --watch` preceded the [single-use source script](../../../infrastructure/replication/alaa-batch-e.py). The observer's receipt gated cleanup.
5. Use the [drill record](BATCH_F_DRILL.md) to review the exact marker, fence, promote, recover, reverse, failback, cleanup and final commands. For a new run regenerate all boundaries and bind receipts to that run. Never replay old confirmations. Collect source and destination times separately, preserve raw samples, and fail closed on uncertainty. The [submission verifier](../../../database/experiments/t08/verify_submission.py) checks recorded values offline. It cannot prove live availability or replace operator attestations.

## Video

Suggested 75-second T08 segment for the DB102 group recording. The timing is editorial guidance. Show the replication, GTID and lag evidence explicitly. Use saved files, with credentials, hostnames, private paths, network addresses and unrelated windows out of frame.

| Time | Show | Explain |
|---|---|---|
| 0–10 s | Architecture diagram | Why mixed binlogs required an independent source and how the replica stays isolated |
| 10–23 s | Restore totals and G2 table | 24 tables, 74,308,796 restored rows, two origin UUIDs, TLS, forward threads and matching positions |
| 23–38 s | Batch E table and timing TSV | 61 commits and 12,021 rows. Distinguish status lag from measured local queue-to-apply time and explain missing samples |
| 38–57 s | Failover sequence and G0/G1 table | Hard fence, one Hiba commit, its verification on recovered Alaa and the reverse heartbeat |
| 57–70 s | RTO/RPO table and G2 cleanup | State 161.774 s including people, zero observed acknowledged losses in this drill, and verified failback |
| 70–75 s | Offline verifier result | Close with the scope and limitations. No live promotion or credential entry on camera |

## Group report

Matjari demonstrated manual high availability on an isolated MySQL 8.0.46 pair. A recipient-encrypted physical backup restored **74,308,796 rows across 24 tables**. GTID auto-position and certificate-verified TLS supported cross-machine replication. The team verified 61 live commits and 12,021 test rows. Incomplete timing coverage limited lag comparisons. After fencing the original source, the replica committed a new marker and replicated it back to the recovered source. The planned writer recovery took **161.774 seconds** including coordination, with **zero acknowledged transactions missing** at the measured boundary. Failback took **28.071 seconds**. Both UUID histories matched after cleanup and both servers were read-only. The shared application stayed unchanged. The exercise provides evidence of controlled database recovery, without an automatic-failover or application-uptime guarantee.
