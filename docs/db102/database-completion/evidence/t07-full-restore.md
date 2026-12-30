# T07 — Full-scale backup and restore

Date: 2026-12-29

## Backup

- File: matjari-post-load-pre-merge-20261228-195457.sql.gz
- Compressed size: approximately 1.7 GiB
- Gzip integrity: PASSED
- SHA-256: cec5edf471079fc61f1fdf9d5cc872bd194e9a9daf38d0a8fe78dab7a5ee452d

## Isolated restore environment

- MySQL: 8.0.46
- Server ID: 13382
- Networking: disabled
- Separate data directory and Unix socket
- Original shared database remained untouched

## Measured results

| Metric | Result |
|---|---:|
| Restore start | 2026-12-29 22:38:31 +02:00 |
| Restore finish | 2026-12-29 23:26:14 +02:00 |
| Recorded restore duration | 2863.683 seconds |
| Count verification duration | 16.845 seconds |
| Verification finished | 23:29:33 +02:00 |
| End-to-end elapsed time | 3062 seconds |
| Tables with matching row counts | 24/24 |

The restore was temporarily suspended and resumed using shell job
control. Recorded elapsed time includes the suspension.
The end-to-end time also includes coordination between operations.

## Outcome

Full-scale logical restore completed successfully.
All 24 exact table counts matched the recorded original dataset.

Evidence:
- shared-final-counts.txt
- shared-restored-counts.txt
- shared-post-load-backup.txt
- shared-full-verification.json

The results were transcribed from the server owner's terminal output.

## Remaining verification

- Row counts alone do not prove complete logical equivalence.
- Financial aggregates and referential integrity on the restored copy
  require additional verification.
- A recurring backup schedule remains pending.
- The previous isolated PITR experiment remains valid.
- The measured elapsed time is not a production RTO guarantee.


## Post-restore logical integrity verification

Completed on 30 December 2026.

- Verified 10,000,000 generated orders.
- Verified 40,000,000 generated events.
- Verified 14,001,325 order items.
- Verified 10,000,000 payments.
- All five logical integrity error counters were zero.
- Verification duration: 522.392 seconds.
- Financial aggregates recorded separately by currency.
- Original shared database remained untouched.

The generated record counts and error counters match the original
loading verification. Financial aggregates are a newly recorded
reference, not a comparison against a previous source aggregate.

Evidence: [Logical verification](t07-restored-logical-verification.txt).
