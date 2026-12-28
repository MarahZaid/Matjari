# Release on `matjari_shared`, 28 December 2026: deployment and AFTER results

**Applied: 017, reduced 016, 018.** Not applied: the original 016 and 019. `ANALYZE TABLE` was not run. All numbers: [comparison.md](../comparison.md).

## Deployment

| Step | Result |
|---|---|
| 017 / reduced 016 / 018 | 1 s / 78 s / 1 s, no error ([apply.txt](apply.txt)) |
| Fill of the daily totals | 362 days, 2025-12-31 to 2026-12-27, 40,000,000 events, 379 s |
| Verification | 2,530 totals compared with `events`, no difference, 255 s ([derived.txt](derived.txt)) |
| Schema | Only the approved indexes and tables changed; recorded settings unchanged ([schema-after.json](schema-after.json)) |

The first verification gave no result: its connection was lost, probably because the measuring computer slept. That process was stopped and only the verification was repeated.
The restore of the backup is **unverified**, and free disk space was not measured ([prerequisites.md](prerequisites.md)).

## Result

- All 48 page answers have the same SHA-256 as before.
- Event reports now read 211 to 1,269 rows instead of 6.6 to 50 million, and take 14 to 18 ms (median, one client).
- **Still above 2 s:** admin overview (sum of medians 4.7 s with one client, 13.5 s with eight) and merchant sales of the largest store (2.3 s and 5.0 s).
- T01 statement time fell by 89 to 91% with 1, 4 and 8 clients.

## The server or its environment was slower during the AFTER run

Statements with the same plan and the same rows read are a control. With one client their median time was 1.5 times the baseline; the original full scan of `events` took 41 s instead of 17 s. With eight clients the ratio was 1.3. The cause is unknown. Therefore:

- rows read, plans and answers are the firm evidence; times are not corrected;
- the slower catalogue times come with unchanged plans and rows, so they are not evidence of a regression, but they do not rule one out;
- the gain on `orders` may be larger than the times show.

## Not measured

The locking effect of 017 and the write cost of the new indexes, because the workload is read only.

## Files

`run-after.sh` and `schema-check.mjs` are copies of the scripts that ran, with their temporary paths. `after-run.log` is the complete log.
