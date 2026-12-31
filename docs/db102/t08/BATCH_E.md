# Batch E · Live marker and controlled replication lag

**[Authoritative T08 final report](T08_FINAL_REPORT.md)** · [G2 recovery](G2_RECOVERY.md) · Historical procedure below. Do not use for a G2 restart.

Executed on the physical candidate. See [live results and timing coverage](evidence/batch-e-live.md). The source script is single-use and must not be rerun.
The read-only observer check found the expected snapshot through 10972, an unused
test schema name, the active receiver and four workers with timing fields.

## Approval boundary and execution order

1. Obtain explicit owner approval for 65 new GTIDs, two bounded intervals with
   super_read_only off on the dedicated server and the final test schema removal.
   Keep read_only ON. Keep other administrative writers idle and the application
   unchanged. The dedicated writer's socket-authenticated admin is the only
   intended writer. The test must complete before another channel restart
   because the original activation script requires the old sealed boundary.
2. Hiba starts the observer from the project root and waits for its ready line.
   It uses the existing isolated candidate via a persistent local socket. It
   records timestamped observations under ~/t08-private/batch-e-*/observations.jsonl.

```bash
python3 -I infrastructure/replication/hiba-batch-e.py --watch
```

3. Alaa runs the checksum-pinned standalone script in a private Ubuntu terminal
   only after Hiba is watching. It checks identity and source state, creates
   t08_batch_e.markers and commits a random proof token. It writes 20 transactions
   each of 1, 100 and 500 rows at a target of one transaction per second, then
   reseals before waiting. A separate watchdog attempts to reseal on timeout
   (90 seconds per window) or loss of the parent. Source evidence is in the
   printed ~/t08-e-*.jsonl file. No new login, password, grant, route or certificate.
4. Compare the first token on both sides. Expected first data GTID is
   `2dd61afe-0391-11f2-b226-00155d801291:10975`. The observer requires
   receiver coverage, the corresponding row, both read-only flags and MySQL 1290
   on a zero-match UPDATE against only the marker table inside a rollback-only
   transaction. Verify all 12,021 rows including sequence ranges and payloads,
   with the executed set through 11035.
5. Only after matching the first token, relay the observer's printed digest to
   Alaa's waiting prompt. It binds the replica's tokens, GTIDs and sizes. The
   source verifies the receipt, contents and schema before dropping the one
   test table and empty test schema. Both sides must report the source UUID
   through 11037. Require schema absence, both read-only protections, both
   threads running, zero errors and zero seconds behind. GTID history remains.
6. On any discrepancy withhold the receipt. Press Enter at the cleanup prompt
   to preserve the sealed test state. Never rerun over a partially completed
   run. Confirm source read_only and super_read_only before investigating.
   Keep private JSONL files. Publish only redacted results and gaps.

## Measurement

Match the receiver's last queued transaction to the worker's last applied GTID.
The replica-local interval runs from queue start to apply completion. Report
observed n/20, median, nearest-rank p95 and maximum in milliseconds by workload.
The first proof is excluded. Performance Schema last-event slots can be
overwritten; never fill missing samples with zeros. Keep channel lag samples
separate. Source original commit to end-apply uses different clocks, so retain
that raw signed delta separately without claiming precise one-way latency.
This differs from the single-host commit-ack-to-read benchmark.

## Standalone source command after approval and observer readiness

Share `D:\Downloads\alaa-batch-e.py`. Alaa saves the file unchanged as
`~/alaa-batch-e.py` in Ubuntu and runs the following command once.

```bash
cd ~ && echo 'c393b926123b1afeca5cdb63e11a2545063a59126d987b383a857555e8a331a3  alaa-batch-e.py' | sha256sum --check --strict - && python3 -I alaa-batch-e.py --approved
```

A local socket-only MySQL 8.0.46 rehearsal used a synthetic identity, baseline
and schema, simulated the receipt and omitted the pacing, sudo and live
dump-thread checks. All 61 data commits, content checks and cleanup completed,
with two verified reseals and 65 new GTIDs. The rehearsal caught a 255-byte
BINARY limit before export. The final payload is VARBINARY(256). No cross-host
timings have been collected. The observer readiness check used only reads.
