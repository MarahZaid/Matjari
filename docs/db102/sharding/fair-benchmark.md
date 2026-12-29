# S8 · Fair benchmark: what sharding itself costs and gains

S7 showed correct routing and outage recovery, but its two arms did different amounts
of checking. S8 measures where that time went, then repeats the comparison with the same
driver, SQL, checks and merge code in both arms. S7's files are unchanged.

**Result.** The 5.7–9.7× slowdown in S7 came mostly from the test harness. With equal checks:

| Workload | Small data (8,785 rows) | Scaled data (1,481,176 rows) |
|---|---|---|
| Tenant-local reads | No clear difference | No difference with 1 client, mixed results with 4 and 8 |
| Cross-shard reads | Shards 1.6–1.8× slower (median) | Shards faster with 1 and 8 clients, about equal with 4 |

Sharding is not generally faster. It helped when one query was expensive enough for two
servers to share the work, and it hurt when queries were cheap.

## For examiners, in two minutes

**When sharding helps**

- Data, writes or load exceed what one server can hold or process.
- Most requests belong to one tenant, so they need only one shard.
- Large reports can be split and their partial results merged cheaply.

**What it costs**

- A cross-shard request waits for the slowest shard and must contact and verify all of them.
- More memory: every server has its own fixed overhead.
- Reports need merge code. Some need different SQL, for example distinct customers.
- No cross-shard foreign keys or transactions, and moving a busy tenant is extra work.
- A tenant is limited to its own shard's CPU and memory, even when the other shard is idle.

**Failure isolation.** In [S7C](isolated-lab.md#s7c-outage-and-recovery) shard1 was really
stopped. Even tenants kept working. Odd tenants and all global reports failed explicitly, with
no partial answers. This limits the damage. It is not high availability: with no
replica, half of the tenants stay offline until the shard returns.

**Why this does not predict the shared 50M dataset.** Both "servers" here share one laptop's
CPU, memory and disk. The scaled data fits in memory, is read-only, has 20 tenants and was
generated. The 50M dataset can exceed memory, takes writes, and has its own tenant skew, indexes
and network. Any of these can reverse a result, as size and client count already did here.
The shared database was never contacted.

## Where S7's time went

`overhead.py` timed the unchanged S7 workers part by part ([evidence](evidence/s8-overhead.json)).
Mean milliseconds per call of the 31-case mix, for a fresh profiling run:

| Part of one call | Baseline, 1 client | Shards, 1 client | Share of the gap | Baseline, 8 clients | Shards, 8 clients |
|---|---|---|---|---|---|
| Process and socket identity scan | 3.86 | 26.54 | 69% | 27.9 | 319.5 |
| Identity SQL | 0.73 | 7.11 | 19% | 1.4 | 21.8 |
| Bridge to Node, including routing and merging | 0 | 3.00 | 9% | 0 | 355.8 |
| Rest of the Python controller | 0.19 | 1.06 | 3% | 0.2 | 3.2 |
| Business SQL round trip | 1.03 | 1.23 | 0.6% | 1.7 | 4.0 |
| **Total** | **5.8** | **38.9** | | **31.2** | **704.4** |

1. **Different check counts.** For `n` statements on `d` servers, the baseline made `n` full
   checks and the routed path `d × (4n + 1)`. One block of 31 calls needed 52 checks (104
   identity queries) against 309 checks (927 queries). The business statements were 52 and 66.
2. **One slow pipe.** S7 reads the bridge without a buffer, so Python fetches one byte per
   system call. A 120 KB line took 67 ms instead of 0.1 ms. Buffering only this pipe reduced
   the mean 8-client shard call from 704 to 241 ms. Its delays also slowed the other threads.
3. **One shared Python process** ran every client, so checks queued behind each other.

This also explains S7's 68× global p95. `daily-year` returns by far the largest reply and is 1 of 14 global
cases (7.1%), so the 95th percentile falls inside that one scenario. Its mean fell from 6.2 s
to 0.25 s with the buffered pipe.

## How the S7 ratios were calculated

For each client count and each round, `ratio = shards ÷ baseline` of the same statistic. The
published ratio is the **median of those three ratios**, and the brackets show the lowest and highest.
It is not the ratio of the two medians printed beside it. For all queries with 8 clients:

| | Round 0 | Round 1 | Round 2 | Median |
|---|---|---|---|---|
| Baseline median ms | 49.3 | 52.9 | 80.4 | 52.9 |
| Shards median ms | 476.2 | 543.6 | 442.2 | 476.2 |
| Ratio | 9.66 | 10.27 | 5.50 | **9.66** |

Dividing the printed medians gives 476.2 ÷ 52.9 = 9.0. Both are valid summaries. All S7
ratios were recomputed from the raw samples and are correct. Three cautions apply:

- All baseline rounds ran before all shard rounds. "Pairs" share a number, not a moment.
- S7's local and global throughput are shares of one mixed run, so their ratios are
  always identical. They are not separate measurements.
- An overall median over fast and slow query types describes the mix, not a typical query.

## S8 design

| Aspect | Both arms |
|---|---|
| Client | One Node process per client, same socket-only driver, statements prepared beforehand |
| SQL and merge code | Same routed catalog, row validation and merge functions |
| Verification | Full process, socket and SQL identity check before **and** after every statement, on every server contacted |
| Tenant security | Same membership check, scope checks, read-only snapshot and statement allowlist |
| Budget | 4 CPUs, 2 GiB, 1 GiB buffer pool in total. Each shard gets half |
| Workloads | Mixed (31 cases), local only (17) and global only (14), with 1, 4 and 8 clients |
| Order | Counterbalanced: each arm goes first in half of the rounds. Cell order is seeded and shared by the pair |
| Repetitions | Fresh servers and data every time: 6 paired rounds small, 4 paired rounds scaled |
| Warm-up | All 34 answers checked, then 3 blocks (small) or 1 block (scaled) |

S7 repeated some checks back to back. S8 removes those duplicates, but still brackets every statement
with every S7 check. A failed check, wrong answer or timeout ends the run. All 56,544 measured calls
returned the exact expected answer, and none was dropped.
Scaled answers come from an independent Python calculation, which also reproduces the 34 pinned answers.

**Scaled dataset.** 200,000 orders and 800,000 events, the largest size the generator allows:
1,481,176 logical rows. The shards hold 735,345 and 746,605, including 774 extra shared copies.
Every stored row was read back and compared with the generator by digest. The data directories used about
0.64 GB (baseline) and 0.90 GB (both shards).

### What each number means

- **End to end:** the complete call, including verification.
- **Without verification:** the same call minus its measured check time. Nothing was
  switched off. Other clients' checks still compete for CPU, so this is an estimate at 4 and 8 clients.
- **Server time:** measured by MySQL itself for each business statement. For two shards, the slower one.

## Results

Baseline / shards, median across rounds. Ratios are the median of same-round ratios, with
the range. Latency below 1 and throughput above 1 favor shards.

### Small data, 6 rounds

| Queries | Clients | Median ms | p95 ms | p99 ms | Calls/s | Median ratio | Mean ratio | Throughput ratio |
|---|---|---|---|---|---|---|---|---|
| mixed | 1 | 7.26 / 7.59 | 14.4 / 14.7 | 15.4 / 15.5 | 142 / 123 | 1.04 (1.02–1.05) | 1.16 (1.13–1.18) | 0.86 (0.85–0.89) |
| mixed | 4 | 10.1 / 10.9 | 20.1 / 21.2 | 25.3 / 27.4 | 381 / 331 | 1.07 (1.06–1.09) | 1.17 (1.15–1.24) | 0.87 (0.82–0.88) |
| mixed | 8 | 14.4 / 16.2 | 30.0 / 32.5 | 45.4 / 47.5 | 491 / 405 | 1.12 (1.10–1.15) | 1.23 (1.18–1.28) | 0.82 (0.78–0.85) |
| local | 1 | 7.69 / 7.82 | 15.0 / 15.2 | 15.8 / 16.4 | 114 / 112 | 1.02 (0.98–1.05) | 1.01 (1.01–1.03) | 0.99 (0.97–0.99) |
| local | 4 | 10.6 / 10.9 | 21.8 / 21.7 | 33.0 / 31.7 | 313 / 311 | 1.01 (0.97–1.04) | 1.01 (0.97–1.02) | 0.99 (0.98–1.02) |
| local | 8 | 15.3 / 15.5 | 32.3 / 32.7 | 52.2 / 58.2 | 413 / 409 | 1.00 (0.98–1.07) | 0.99 (0.98–1.02) | 0.99 (0.96–1.01) |
| global | 1 | 4.24 / 6.83 | 7.84 / 9.95 | 11.0 / 11.0 | 196 / 135 | 1.62 (1.55–1.78) | 1.46 (1.40–1.55) | 0.69 (0.65–0.72) |
| global | 4 | 6.07 / 10.6 | 15.0 / 18.2 | 29.1 / 30.3 | 479 / 326 | 1.75 (1.73–1.76) | 1.51 (1.49–1.52) | 0.68 (0.67–0.70) |
| global | 8 | 10.7 / 17.8 | 31.2 / 42.6 | 52.8 / 65.3 | 543 / 359 | 1.69 (1.53–1.82) | 1.53 (1.50–1.59) | 0.67 (0.61–0.68) |

Cross-shard throughput fell to 67–69% of the baseline and mixed throughput to 82–87%. Local
throughput was within about 1%. Without verification, a cross-shard call took 0.79× the
baseline's median time with 1 client, but 1.09× with 4 and 1.20× with 8.

### Scaled data, 4 rounds

| Queries | Clients | Median ms | p95 ms | p99 ms | Calls/s | Median ratio | Mean ratio | Throughput ratio |
|---|---|---|---|---|---|---|---|---|
| mixed | 1 | 8.11 / 8.61 | 1,058 / 525 | 1,072 / 574 | 6.6 / 10.8 | 1.04 (1.03–1.08) | 0.61 (0.59–0.62) | 1.65 (1.60–1.71) |
| mixed | 4 | 11.9 / 24.9 | 1,328 / 1,193 | 1,419 / 1,815 | 17.2 / 15.5 | 2.05 (1.76–2.51) | 1.24 (1.12–1.25) | 0.89 (0.86–1.01) |
| mixed | 8 | 65.8 / 63.0 | 5,449 / 3,232 | 11,542 / 5,625 | 6.4 / 11.9 | 0.93 (0.74–1.16) | 0.54 (0.41–0.57) | 1.75 (1.65–2.30) |
| local | 1 | 7.94 / 8.05 | 329 / 324 | 336 / 335 | 16.7 / 16.7 | 1.01 (0.98–1.02) | 1.00 (0.95–1.02) | 1.00 (0.98–1.06) |
| local | 4 | 11.2 / 11.6 | 487 / 538 | 521 / 991 | 38.7 / 32.9 | 1.02 (0.97–1.42) | 1.18 (1.10–1.56) | 0.85 (0.71–0.89) |
| local | 8 | 30.9 / 22.0 | 2,784 / 1,258 | 3,742 / 1,651 | 18.3 / 31.6 | 0.81 (0.65–1.00) | 0.62 (0.40–0.69) | 1.41 (1.27–2.13) |
| global | 1 | 111 / 65.9 | 1,089 / 574 | 1,114 / 589 | 3.7 / 7.4 | 0.60 (0.57–0.65) | 0.50 (0.48–0.53) | 2.00 (1.88–2.06) |
| global | 4 | 133 / 141 | 1,466 / 1,731 | 1,511 / 1,817 | 9.5 / 9.8 | 1.09 (1.01–1.23) | 1.05 (1.03–1.32) | 1.05 (0.86–1.05) |
| global | 8 | 515 / 353 | 10,589 / 5,344 | 12,036 / 9,008 | 3.8 / 5.6 | 0.76 (0.61–0.82) | 0.73 (0.54–0.88) | 1.36 (1.18–1.74) |

Medians hide the expensive reports here, because over half of the mix is still fast lookups.
Compare the mean and throughput columns too.

### Where an average cross-shard call spends its time

Mean milliseconds, baseline / shards. Each row is a median across rounds, so columns may not add up exactly.

| Data | Clients | Total | Verification | Server time | Transport | Routing and merging |
|---|---|---|---|---|---|---|
| Small | 1 | 5.10 / 7.42 | 3.70 / 6.31 | 1.05 / 0.63 | 0.12 / 0.14 | 0.24 / 0.28 |
| Small | 4 | 7.86 / 11.9 | 5.43 / 9.79 | 1.67 / 1.23 | 0.27 / 0.32 | 0.50 / 0.59 |
| Small | 8 | 13.8 / 21.2 | 8.97 / 16.1 | 3.18 / 1.93 | 0.36 / 1.70 | 1.29 / 1.42 |
| Scaled | 1 | 270 / 136 | 4.28 / 7.23 | 265 / 127 | 0.26 / 0.26 | 0.40 / 0.69 |
| Scaled | 4 | 344 / 369 | 5.85 / 14.7 | 336 / 352 | 0.55 / 1.36 | 0.97 / 1.74 |
| Scaled | 8 | 1,890 / 1,211 | 20.2 / 44.4 | 1,865 / 1,159 | 1.81 / 4.16 | 1.74 / 2.65 |

"Transport" is the driver round trip beyond server time. Routing and merging include row validation.
They stayed below 3 ms everywhere. The clearest fixed cost of fan-out is the second server's verification.

## Interpretation

- **Tenant-local reads gain nothing by themselves.** With 1 client the ratio is 1.00–1.02 on both datasets.
  Indexes already limit the work to one tenant, whichever server holds it.
- **Cheap cross-shard reads lose mainly to verification.** On small data the second server's checks add more
  time than parallel execution saves. The client scans the two server processes one after the other, and a
  production system would normally check less often. This ratio therefore reflects the lab's strict policy.
- **Expensive reports gain from parallel work.** Scaled, 1 client: server time halved
  (265 / 127 ms) because each shard scans half of the rows at the same time. Total work did not shrink much.
- **Four clients removed that gain.** Each report now runs on both shards, so two 2-CPU servers
  received up to eight queries and were throttled. The baseline had one CPU per client.
- **Eight clients favored shards, but this needs care.** The single server used about four times
  more CPU for the same local queries than with 1 client (7.3 / 28.7 s).
  [Changing one setting at a time](evidence/s8-contention.json) did not explain it: disabling the adaptive
  hash index made it slower, and disabling spin waits had no clear effect. The cause is **not
  identified**, so this gain may reflect avoidable contention in one server.
- **Identical SQL slightly favors shards.** One server could use simpler SQL for some reports. Using its native SQL,
  the scaled 1-client server-time ratio for global reports moves from 0.48 to about 0.57.
- **Two servers need more memory:** 870 against 493 MiB on small data, excluding file cache.

## Limitations

- One laptop with 4 physical cores and 8 threads. Clients and servers share it, and desktop and
  project services kept running.
- Four or six rounds show consistency, not formal significance. With four rounds, even a
  unanimous result has a two-sided sign-test p-value of 0.125.
- A scaled cell has 112–248 calls per round, so its p99 is close to its slowest call.
- Everything fits in memory. No writes, network, replication, rebalancing or disk-bound reads were tested.
- Tenant popularity is synthetic and splits almost evenly between the two shards.
- Checks at arm boundaries cannot exclude a brief change in other services in between.

## Reproduce

Same requirements as [S7](isolated-lab.md#reproduce), plus 8 GiB free in `/tmp` for the scaled
run. Run live commands one at a time on a quiet machine. Existing evidence is never
overwritten: a repeat stops when it tries to write, so first work in a scratch copy without the `s8-*` files.

```sh
cd database/experiments/sharding
node --test tests/*.test.mjs
python3 -B -m unittest discover -s tests
python3 -E -s -B overhead.py --isolated-lab        # about 2 minutes
python3 -E -s -B fair.py --isolated-lab smoke      # about 9 minutes
python3 -E -s -B fair.py --isolated-lab scaled     # about 36 minutes
python3 -E -s -B contention.py --isolated-lab      # about 3 minutes
```

| Evidence | Content |
|---|---|
| [s8-overhead.json](evidence/s8-overhead.json) | Time and check counts inside the S7 workers |
| [s8-smoke.json](evidence/s8-smoke.json), [s8-scaled.json](evidence/s8-scaled.json) | Design, dataset digests, resources and every ratio |
| [Raw small](evidence/s8-smoke-6fa395347d84/), [raw scaled](evidence/s8-scaled-f20d7ceee3f2/) | Every measured call, compressed JSON. Read with `zcat` |
| [s8-contention.json](evidence/s8-contention.json) | One-setting-at-a-time diagnosis |

`test_s8_evidence.py` checks the raw file hashes, confirms that no scheduled call is missing and
recomputes every published ratio.
