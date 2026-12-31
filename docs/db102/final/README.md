# DB-102 final evidence: T01, T02, T04 and T05

**Start with the [evidence matrix](EVIDENCE-MATRIX.md)**: every requirement with its environment, result, limits and open work.

**Status, 31 December 2026.** 017, a reduced 016 and 018 were applied to the shared database on 28 December, and T01 and T02 were measured there before and after. The original 016 and 019 were not applied. The [full-scale validation](FULL-SCALE-PERFORMANCE.md) on a disposable copy is complete: 94 of 102 cases met their target. Proposal 020 was [evaluated at full scale](evidence/full-scale-migration-020/README.md) on the disposable database and is not deployed.

Other topics: [T03, T06, T07 and T09](../database-completion/README.md), [T06 sharding](../sharding/README.md) and [T08 replication](../t08/T08_FINAL_REPORT.md).

| Chapter | Local experiments (historical) | Shared 50M database |
|---|---|---|
| [T01: ten most expensive queries](T01.md) | Ten queries take 95% of statement time; after the changes the same workload needs a fifth of it | Four admin queries took 94%; the statement time fell by 89 to 91% |
| [T02: optimization](T02.md) | On 16 million rows with eight clients, 90-day event reports fell from 8 to 10 s to about 40 ms, and common searches from 5.2 s to 0.2 s | Event reports fell from 3.2 and 17.2 s to under 20 ms. **Admin overview and sales of the largest store still miss 2 s** |
| [T04: transactions](T04.md) | 126 injected failures left no trace; 0 confirmed orders lost in three crashes | Not run, on purpose |
| [T05: concurrency](T05.md) | Nothing oversold; the reproduced deadlock removed; two locking defects fixed | 017 is deployed; no locking test was run |

| Document | Purpose |
|---|---|
| [Performance overview](PERFORMANCE.md) | How the historical, reduced-scale and full-scale results relate; changes of 30 December |
| [Full-scale performance](FULL-SCALE-PERFORMANCE.md) | Deployed configuration on a disposable 50M copy: all 102 cases |
| [Migration 020 at full scale](evidence/full-scale-migration-020/README.md) | Separate dashboard comparison without and with 020 |
| [Checklist and gap analysis](CHECKLIST.md) | T01, T02, T04 and T05 point by point |
| [Dataset](FINAL-DATASET.md) | What the 50M dataset contains, and the earlier measurement plan |
| [Release of 28 December](RELEASE-50M.md) | Commands, risks and rollback; [recorded result](evidence/final-50m/release/README.md) |
| [Migration numbers](COORDINATION.md) | What was decided and what is still open |
| [Proposal 020](evidence/advanced-report-optimization/README.md) | Design and reduced-scale tests of the second optimization round, not deployed |

## Reproduce the local experiments

Requirements: Linux, MySQL 8.4 server programs, Node.js, the API dependencies (`npm ci --prefix apps/api`) and about 10 GB of free disk space. Use mains power.

```sh
database/experiments/t01-t05/run-all.sh
```

It loads the dataset (about 2 minutes) and runs every experiment, 26 minutes in total. It ran from an empty folder to the end on 28 December 2026. Results replace the files in [evidence](evidence); set `MATJARI_DB102_EVIDENCE` to write elsewhere. If the processor overheats, the result is thrown away and measured again.

The lab starts its own MySQL server with networking switched off, in its own folder (`/tmp/matjari-db102-lab`, or `MATJARI_DB102_LAB`). It never reads `.env` and cannot reach the shared database.

**Where the evidence comes from.** That complete run was on battery. The T01 ranking and the index and write measurements of T02 were then taken from runs of the same scripts on mains power, because they were less noisy. The earlier copies of the write measurements are in [repeats](evidence/repeats).

The larger dataset needs about 15 GB and its own folders:

```sh
export MATJARI_DB102_LAB=/tmp/matjari-large MATJARI_DB102_EVIDENCE=/tmp/matjari-large-evidence
node database/experiments/t01-t05/load.mjs --events=10000000 --products=1000000
node database/experiments/t01-t05/concurrent.mjs --commit=5e379d2 --name=t02-concurrent-large --inplace=yes
```

`MYSQLD` selects another server program. The files in [mysql-8.0.46](evidence/mysql-8.0.46) are a second run in a container.

The shared measurements can be repeated only with the database owner's approval: [commands](RELEASE-50M.md#after-measurement). To rehearse the release on a private server, see [rehearsal](RELEASE-50M.md#rehearsal).

## Live demonstration

These need no loaded dataset. Set `MATJARI_DB102_EVIDENCE` to a temporary folder first, so that the saved evidence stays unchanged.

| Show | Command, after `node database/experiments/t01-t05/` | Time |
|---|---|--:|
| Rollback at every step, anomalies, lost reply | `t04.mjs acid` | 30 s |
| Server killed during checkouts | `t04.mjs crash` | 50 s |
| Last 100 units, races, tenant attacks | `t05.mjs races` | 40 s |
| Deadlock, then the fixed lock order | `t05.mjs deadlocks` | 60 s |
| Daily totals always equal the events | `rollup.mjs` | 30 s |
| Word index never changes a search result | `search.mjs` | 60 s |

For T01 and T02, load the dataset beforehand with `load.mjs`, then run `rank.mjs before --commit=5e379d2` and `indexes.mjs --commit=5e379d2`.
