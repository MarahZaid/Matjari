# Batch E live replication and cleanup

2026-12-30 UTC. Source UUID `2dd61afe-0391-11f2-b226-00155d801291` (8201), replica UUID `9446c4a2-0482-11f2-bda9-8c5d2bc14825` (8203), channel `t08`. The observer started at 20:36:49 with the source interval 1–10972, both threads running and zero reported lag. The source script SHA-256 was `c393b926123b1afeca5cdb63e11a2545063a59126d987b383a857555e8a331a3`.

| Evidence | Observed |
|---|---|
| Live proof | First data GTID 10975, after schema and table creation. The token supplied by Alaa matched the replicated token at 20:39:18. |
| Replica protection | Both read-only settings checked throughout. The zero-match update against the test table returned MySQL error 1290. |
| Data validation | At 20:40:21 all 61 transactions through 11035 had arrived. All 12,021 rows passed sequence, size, token uniqueness and payload checks. |
| Receipt | `172ca28fd332068fe2fd1cf333919324a3321d231a6ba76c320b9846a308d124` |
| Cleanup | At 20:42:57 the observer confirmed schema absence and received coverage 10973–11037. Executed interval 1–11037. No GTIDs reset. |
| Final health | Receiver and applier Yes, IO and SQL error numbers 0, 0 seconds behind. Observer exit 0. |

Alaa confirmed marker 60 at GTID 11035, acceptance of the matching receipt, successful removal and restoration of both source read-only flags. His final source interval 1–11037 exactly matched the destination observation. Hiba's final health check required read_only and super_read_only ON. The 65 new GTIDs consist of two setup DDLs, 61 data commits and two cleanup DDLs. The synthetic schema was removed while its history remains in the binary logs.

## Measured intervals

The one proof row is excluded. Three groups of 20 transactions were paced at a target of one per second. The source binlog commit timestamps span 64.80 seconds from proof to final data transaction. The [per-transaction evidence](batch-e-timing.tsv) contains all original and replica binary log commit timestamp pairs, retrieved solely from the local replica log. Those clocks produced some negative differences. They cannot establish reliable one-way delay.

| Rows per commit | Matched local samples | Median ms | Nearest-rank p95 ms | Max ms |
|---:|---:|---:|---:|---:|
| 1 | 16/20 | 228.78 | 660.91 | 660.91 |
| 100 | 0/20 | — | — | — |
| 500 | 4/20 | 520.51 | 846.10 | 846.10 |

Intervals run from the receiver starting to queue the GTID to the worker finishing apply, both on Hiba's clock. The observer captured only matching last-event slots. Overwritten samples are missing. These small and uneven samples do not establish a workload trend. Seconds_Behind_Source was 0 at markers 5, 10, 15, 20, 50 and 60. No extra transactions were generated to replace missing measurements.

The cleanup boundary supersedes the initial activation snapshot. The original startup script pins 10972 and must be reviewed before reuse. Leave the current channel running. No failover, promotion, application traffic or shared database writes were part of this test.
