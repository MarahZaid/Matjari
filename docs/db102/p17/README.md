# P17 · MySQL live demonstration

[T06 output](partition-run.json) · [T07 output](results.json) · [T09 counters](dashboard-run.json) · [Health dashboard](health.html) · [Rubric audit](audit.md)

From the repository root in WSL, use Python 3.12, /usr/bin/mysqlbinlog (offline reader) and local Docker Desktop with its Linux data disk on D:. Confirm Docker Desktop's active disk location before starting. The runner checks the expected VHDX path and the pinned MySQL 8.4.13 image must already be local. It never pulls an image. Use an existing D: campaign parent, or create it on a fresh workstation.

```bash
mkdir -p /mnt/d/MatjariDB102
python3 -B database/experiments/p17/run.py all
```

For a shorter live check choose just one command below. Each starts fresh. Allow time for MySQL initialization before recording. The complete campaign already runs all three.

```bash
python3 -B database/experiments/p17/run.py partition
python3 -B database/experiments/p17/run.py recovery --interval 3 --ticks 2
python3 -B database/experiments/p17/run.py dashboard --hold 20
```

Open the printed run directory on D: in Explorer. Open health.html after the first sample. It refreshes every second until the final sample. No web server, marketplace configuration, network access or extra package is needed. Only results.json and health.html belong in the submission. Keep dumps and replay SQL on D: for private review.

For a short video, print the exact queries, their plans, medians, verification checks, recovery events and dashboard timeline. The default reads the three recorded runs. Pass the path of a new full campaign’s results.json as an argument to verify fresh evidence.

```bash
python3 -B database/experiments/p17/show.py
```

## T06 · Show the partitions column

The generator puts dates in January 1–28. A week is useful for merchant catalogue activity reports. Monthly ranges would place everything in one partition. The three cases are one week, two weeks and a store's latest active listings without a date bound. EXPLAIN field four lists selected partitions. Compare the first two with the third.

MySQL 8.4 [disallows InnoDB foreign keys on either side of user partitioning](https://dev.mysql.com/doc/refman/8.4/en/partitioning-limitations-storage-engines.html) and [requires the partition column in every unique key](https://dev.mysql.com/doc/refman/8.4/en/partitioning-limitations-partitioning-keys-unique-keys.html). Matjari products reference stores and categories and have dependent media and inventory. Neither the id primary key nor the store/SKU unique key contains created_at. Two independent seven-column projections therefore share the same composite key and indexes. The runner checks distinct IDs, ordered SHA-256 digests and exact query results. These copies do not enforce the application's relational rules. No application DDL runs.

The source is the seed-28102 P9 TSV for each tier, checked against its manifest or regenerated with the original generator. Each query pair alternates order within one connection. Discard four warm-ups per table. Record 30 server-clock intervals between adjacent SQL statements in microseconds, including result handling and marker overhead. P95 is observation 29 in sorted order. These warm samples do not measure browser response or guarantee a speedup.

## T07 · Show scheduled snapshots, mistake and replay

The finite timer runs two real backup jobs three seconds apart. The same scheduler can rehearse a daily cadence with `python3 -B database/experiments/p17/run.py recovery --interval 86400 --ticks 2`. This keeps the disposable source alive for two days, with the first backup after one day. Do not run this long variant for the video. No persistent scheduler is installed.

1. Verify ROW logging, sync_binlog and commit flush at 1. Rotate the binary log. With no concurrent writers, record SHOW BINARY LOG STATUS before and after each single-transaction mysqldump. Require identical coordinates, a complete dump and matching bytes. Only the dedicated three-product recovery schema is backed up.
2. Commit two valid updates and record the next event position. Commit the wrong price and verify it independently. Show the three Xid commit events. In a real incident freeze writes, preserve the full log chain and identify the exact transaction start from events, including any GTID header. The lab records the boundary just before the bad transaction.
3. Close the log and export mysqlbinlog from the last snapshot coordinate to the exclusive stop position. This small exercise requires one log file and aborts on rotation. Preserve raw logs separately for operational recovery. The lab retains the closed synthetic log, required replay stream and dumps on D:. The repo contains only measurements, checksums and the event listing. Both servers use 8.4.13. The image omits mysqlbinlog, so the installed 8.0.46 utility reads only the copied file with checksum verification. This tests the specific ROW events in this fixture, without establishing general version compatibility.
4. Remove the disposable source. On fresh MySQL verify dump SHA-256, load it, check all original prices, verify the replay checksum and apply complete good transactions. Require both intended updates and the unchanged control. If verification fails, keep the recovery target out of service and investigate from preserved artifacts. In production reconcile legitimate later transactions before a separately approved cutover.

Proposed targets are an RPO of five minutes with verified off-host log archival at least every five minutes and an RTO of 30 minutes including diagnosis, restore, replay, validation and cutover. A daily snapshot alone permits nearly a day's loss. The lab measures a known boundary on a tiny fixture, with no subsequent valid commits. Its rebuild timer starts after log extraction and includes source shutdown, fresh initialization, restore, replay and validation. It excludes investigation, archival transfer and application cutover.

## T09 · Show the alert clearing

Global Questions deltas per second include the observer. Threads_connected divided by max_connections measures connection utilization. Performance Schema events_statements_summary_by_digest deltas for the probe schema give mean completed-statement milliseconds and error counts. data_lock_waits counts live waiting edges. Raw counters in order are Questions, connected, maximum, waits, statement count, timer sum in picoseconds and errors. Each poll includes a point read of the probe row. Intervals use a monotonic clock.

A transaction holds a stock row while another tries to update it. Both roll back. One waiting edge flags blocked work immediately, one SQL error flags an unexpected lab failure, 80% connection use reserves headroom and 200 ms mean statement time flags a large share of the one-second store-page budget. These are lab thresholds. Completed long statements may briefly raise latency after release. Require an initially clean sample, an actual wait alert, a final clean interval and unchanged quantity 10. Only the contention transition is deliberately induced.

The runner uses only fresh, randomly labeled containers with networking disabled and a socket-only local account. Docker removes each anonymous data volume with its container. The runner checks absence of the label and exact volume name. Never use global Docker prune for this demonstration.

## Measured outcomes and run history

| Products | Window | Partitions | Plain median / P95 µs | Weekly median / P95 µs |
|---:|---|---|---:|---:|
| 10,000 | One week | w2 | 1,181.5 / 1,478 | 1,182 / 1,697 |
| 10,000 | Two weeks | w2,w3 | 1,878 / 2,880 | 2,095 / 2,814 |
| 10,000 | Latest 20 | All four | 495.5 / 900 | 522 / 912 |
| 100,000 | One week | w2 | 7,780 / 9,057 | 8,495.5 / 10,559 |
| 100,000 | Two weeks | w2,w3 | 15,342 / 20,503 | 16,871 / 24,252 |
| 100,000 | Latest 20 | All four | 937.5 / 2,984 | 567.5 / 1,170 |

**T06 video** — At 100k the four counts were 25,003, 25,003, 24,997 and 24,997. Both date queries used the covering dates index in both layouts. Pruning worked, yet indexed ranges were faster on the plain table. The latest listing was faster on weekly in this sample despite touching all four partitions. There is no basis here to attribute that difference to pruning or change application tables.

**T07 video** — Two scheduled 2,191-byte backups started about three seconds apart and took 1.6212 s and 0.6111 s. The second snapshot restored 125.00, 70.00 and 60.00. In p17.000004 replay from 158 through the commit ending at 792, excluding the transaction starting at 792 and ending at 1109. That transaction had committed 1.00. Verification returned 135.00, 75.00 and 60.00. Zero intended transactions lost. Restore and snapshot check took 4.9872 s, replay and verification 0.8539 s, and the rebuild including instance replacement 204.237 s.

**T09 video** — From 18:39:00 through 18:39:04 UTC five samples showed a waiting edge and 3/151 connections. When the lock cleared, the mean rose to 1,988.296 ms as the deliberate sleep and blocked update completed. By 18:39:07 UTC it was 0.748 ms, 6.73 questions/s, zero errors, 1/151 connections and zero waits. The HTML preserves the full transition.

**Provenance** — The [first startup](startup-timeout.json) exceeded the original timeout. The longer retry completed T06 before a global SQL error counter rose even at idle. The partition record predates explicit failure flags. The operations retry (`python3 -B database/experiments/p17/run.py operations`) measured probe-schema statement digests and passed the T09 lifecycle. Its raw file retains FAIL because the subsequent T07 export could not find mysqlbinlog inside the image. The recovery-only command uses the offline reader. These are separate attempts. The full combined command has not been retested end to end. Earlier completed measurements were preserved to avoid repeating them.
