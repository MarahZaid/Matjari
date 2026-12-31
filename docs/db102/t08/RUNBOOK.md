# Disposable local lab and video guide

**[Authoritative T08 final report](T08_FINAL_REPORT.md)** · [G2 recovery](G2_RECOVERY.md) · Historical procedure below. Do not use for a G2 restart.

Run from the repository root. The read-only evidence review requires Python 3 and no MySQL services. It validates the saved JSON and chart, including checksum equality, timings and routing outcomes. It cannot independently replay the original workload.

```bash
python3 database/experiments/t08/verify.py
```

## Fresh demonstration only

Use Ubuntu WSL as an unprivileged user with Node 22, installed apps/api dependencies, Ubuntu MySQL 8.0.46 server, mysql, mysqldump and both semi-sync plugins. Check headroom before starting. The [lab config](../../../infrastructure/replication/lab.cnf) limits each buffer pool to 192 MiB and connections to 32. Native processes have no hard CPU or RAM limit. Leave at least 1.5 GiB free in /dev/shm plus working memory. Do not start when either lab port is occupied.

```bash
df -h /dev/shm
free -h
ss -ltn | grep -E ':(13381|13382) ' || true
/usr/sbin/mysqld --no-defaults --version
node database/experiments/t08/run.mjs proof
```

The runner creates fresh private directories, starts without network for account setup and snapshot restore, and uses separate sockets, IDs, PID files, logs and credentials. Both servers restart super-read-only. Only the designated source becomes writable. Port 13381 maps to 8101 and 13382 to 8102. The lab-only stream user requires SSL and has REPLICATION SLAVE only. Lab TLS does not verify a production certificate identity. No .env or shared service startup is needed.

Use **one** command for the needed scope. Each invocation creates a new pair, so do not chain the full run with focused runs. Results appear under the printed evidence/runs/run-* directory. The retained evidence/local directory stays unchanged.

| Argument after run.mjs | Scope |
|---|---|
| proof | Snapshot, status, DML, write protection, checksums and interruption |
| load | Proof plus 2,000 read trials and the timed lag workload |
| lag or stale | Only that workload after setup |
| app | Actual routing tests and pool benchmark |
| routing or pool | Only that application test |
| drills | Both manual drills, reversing roles after rejoin |
| async or semi | One drill only |
| all | Full suite, interactive terminal required |

For an approved full local reproduction run `node database/experiments/t08/run.mjs all`. Verify the resulting complete directory with `python3 database/experiments/t08/verify.py PATH_TO_RUN`. A new lag chart is generated if absent. Generated UUIDs, times, checksums and workload rates vary. When diagnosing a failure, use only the relevant focused mode.

## Manual drill and rejoin

1. Run `node database/experiments/t08/run.mjs drills` in a terminal. The harness creates a test account, issues authenticated orders and records acknowledged references in the controller outside MySQL. It sends SIGKILL only to its own source child after order 20.
2. Require the child exit signal, three failed socket probes, stopped receiver, a healthy applier and execution of the complete retrieved GTID set. The controller stops the applier and displays GTIDs, losses and counters. A disconnected source alone is insufficient fencing.
3. Check the candidate ID, missing orders and expected mode. On unexpected loss, errors or doubt enter ABORT. Otherwise type the exact displayed confirmation, normally `PROMOTE 8102` first. Only after confirmation does the harness remove the disposable channel, lift read-only protection, rebuild the app against the promoted server, log in and verify checkout and order history. There is no automatic promotion.
4. The old source restarts fenced with automatic channel startup disabled. The controller subtracts the new primary's GTIDs from the old set. If anything remains, stop and inspect divergence before any real-world rejoin. The disposable run records divergence and tears down. Never discard unique orders or skip transactions. A real divergent node would require reconciliation and a fresh approved seed.
5. On an empty difference, GTID auto-position feeds the old server from the new source. Verify both threads, the new reference and equal checksums. In the second drill check semi-sync ON and acknowledgement counters before confirming the new candidate, normally `PROMOTE 8101`. Roles return to the original orientation. No service outside the lab is redirected.
6. Normal completion or a rejected promotion closes the lab children and removes only the run's unique directory. After a forced terminal exit inspect process arguments and sockets first. Never run global kill commands, stop system MySQL, prune Docker or delete wildcard paths. Keep any residual lab credentials private.

## Suggested 75-second video segment

- 0–15 s. Show the named branch and run the proof command above. Show both 8.0.46 versions, auto-position, the executed set and both running threads.
- 15–35 s. Run the offline verifier. Show equal checksums, open the lag chart, explain the two batch delays and 996 versus zero misses.
- 35–60 s. Show the recorded local drill terminal or a live drill at its manual prompt. Point to the GTID sets and fenced source before approving. Show the actual timeline, survivor count, new order and rejoin from the corresponding JSON. Label any edited waiting interval.
- 60–75 s. Show the pool and routing outputs, including the forbidden cross-tenant request and rejected stock. Explain why one host and zero observed losses cannot guarantee shared recovery.

Use commands and outputs from the same run for each claim. Never show credentials, the private data directory or a shared admin session.
