# Batch D · Recovery boundary and offline continuation plan

2026-12-30 UTC. The original importer exited 255 during a Windows update window. The isolated inspection completed normal crash recovery and shut down cleanly. Hiba subsequently accepted the risk of continuing with Windows Update unpaused. The earlier first-import commands do not apply to this partially populated volume.

The dedicated replica UUID is `2a538908-03bf-11f2-bf76-abd73584f53f`, server ID 8202. The seed interval is already present in both executed and purged GTIDs despite incomplete data. Do not use GTIDs as the import cursor or start replication.

| Metric | Value |
|---|---:|
| Completed tables | 8 |
| Completed rows before events | 100,228 |
| Persisted events | 7,511,984 |
| Matching INSERT prefix | 1,178 |
| Persisted rows | 7,612,212 |
| Remaining rows | 66,696,584 |
| Remaining INSERTs | 9,696 |
| Planned transactions | 1,222 |
| Largest planned batch of INSERTs in bytes | 8,333,193 |
| Total rows in the offline plan | 74,308,796 |

SHA-256 over successive lines containing table name, statement byte length and SHA-256 of the original extended INSERT including its newline, separated by spaces.
- Recovered prefix `ff8489a58bedde1cdf63d6a586f5710276f581d5a4c38f4a0a46523069e8c8c3`
- Full offline plan `ae56a31f0e7138b558327ba3584ac4a691f836610eb4701c20a58df50f8d67eb`

[Helper](../../../../infrastructure/replication/resume_d.py) is called by the [monitored launcher](../../../../infrastructure/replication/run_recovery.py). The authenticated seed was streamed through the planner without executing SQL. [Five tests](../../../../infrastructure/replication/test_resume_d.py) exercised cursor and transaction logic with a temporary SQLite store. The live measurements below supersede the offline-only checkpoint. The intended cursor is a separate local InnoDB table, committed with the corresponding inserts with session binlogging off. DDL has a separate implicit commit, so any table ahead of the cursor must be empty and match its seed definition before use. Revalidate live rows before any new write. Retain the cursor until complete validation and separate cleanup approval.

Windows Update reported WSL 3.0.5.0 pending installation and disabled the pause control. No restart was pending at inspection. No settings were changed.
## Authorized continuation · 2026-12-30 UTC

The live recovered fingerprint matched 1,178 INSERTs and 7,612,212 rows. MySQL reported resized redo capacity 4,294,967,296 bytes. Session binlogging remained disabled. No GTID_PURGED statement was replayed. The new local t08_recovery.cursor_d checkpoint updates in the same InnoDB transaction as each batch. Preserve it for recovery. A stop requires review before any further start.

First 900 seconds from 09:10:03 UTC through 09:25:03 UTC, using acknowledged COMMIT timestamps. 31 transactions added 1,590,379 rows, reaching statement 1,426 and 9,202,591 total rows. The following commit was after the cutoff. Observed rate 1,767 rows/s, equivalent to 10 h 14 min for 65,106,205 remaining rows if sustained, excluding validation. Progress samples at 893 and 925 seconds both showed zero MY-014084 warnings, zero log waits and zero buffer pool wait-free events. At 925 seconds C: had 11.12 GiB free and D: had 788.63 GiB free. Windows reported 3,666 MiB available. The monitor records ongoing samples and acknowledged batches in ~/t08-private/recovery-d-20261230.log.

At cutoff, the remaining events alone would take 4.86 hours at that rate. A hypothetical 25% throughput gain would save at most 58 minutes before any index DDL, scheduling or validation overhead. No such gain is measured. Preserve the foreign-key supporting indexes and retain the time and tenant-time indexes. Do not change the running job. No Windows changes, replication or subsequent phases.
