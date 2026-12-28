# DB-102 final evidence: T01, T02, T04 and T05

| Chapter | Main result on the local lab |
|---|---|
| [T01: ten most expensive queries](T01.md) | Ten queries take 95% of statement time; after the changes the same workload needs a fifth of it |
| [T02: optimization](T02.md) | On 16 million rows with eight clients, 90-day event reports fell from 8 to 10 s to about 40 ms, and common searches from 5.2 s to 0.2 s |
| [T04: transactions](T04.md) | 126 injected failures left no trace; 0 confirmed orders lost in three crashes |
| [T05: concurrency](T05.md) | Nothing oversold; the reproduced deadlock removed; two locking defects fixed |

- [Checklist and gap analysis](CHECKLIST.md)
- [How to measure the final dataset](FINAL-DATASET.md)
- [Note for Shorouq and Alaa: migrations 016 to 019](COORDINATION.md)

**Scale.** T01 was measured on 5.55 million rows and T02 on 5.55 and 16 million, not on the required 50 million. The final dataset is now loaded, but nothing has been measured on it, so full-scale performance is not claimed. One kind of search still misses 2 seconds slightly on the larger dataset. Migrations 016 to 019 are proposals and have not been applied to the shared database.

## Reproduce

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

`MYSQLD` selects another server program. The files in [mysql-8.0.46](evidence/mysql-8.0.46) were made with the shared server's version in a container.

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
