# Prerequisites as they stood before the deployment, 28 December 2026

| Prerequisite | State |
|---|---|
| Restore test of the post-load backup | **UNVERIFIED. Not completed.** Marah explicitly accepted this remaining risk and approved going ahead without it. The backup file is recorded with a passed gzip integrity check and a SHA-256 checksum ([record](../../../../database-completion/evidence/shared-post-load-backup.txt)); neither shows that it can be restored |
| Free disk space for the data and `/tmp` | **Not measured now**: the account `marah` cannot see it. The latest [record](../../../../database-completion/evidence/shared-storage.txt) shows 121.7 GiB free on the Windows drive after the load. That `/tmp` is on the same drive is an assumption |
| Open transactions of other accounts | **Not visible** to `marah` (no PROCESS right). `release.sh` limits every lock wait to 10 s |
| Approval by Alaa | Not obtained. Marah stated that it is not required from their side |
| Everything that `marah` can check | [preflight.txt](preflight.txt), [prerequisite-checks.txt](prerequisite-checks.txt) |
