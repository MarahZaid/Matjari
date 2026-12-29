# S7 · Isolated container lab, benchmark and real shard outage

The earlier live runs started MySQL directly on the host. On the Rocky Linux
10.3 machine that route is still blocked, correctly: the installed server is
MySQL 8.4.13 rather than the reviewed 8.0.46, and another user's active
`mysqld` cannot be fully inspected without privileges. S7 keeps those checks
unchanged and runs each server in its own rootless Podman container instead.

| Experiment | Evidence | Result |
|---|---|---|
| S7A equivalence | [s7a-equivalence.json](evidence/s7a-equivalence.json) | 34/34 on a fresh baseline and 34/34 on two shards |
| S7B benchmark | [s7b-summary.json](evidence/s7b-summary.json) | Completed, all answers correct. Shards were [slower](#s7b-benchmark-results) |
| S7C outage | [s7c-outage.json](evidence/s7c-outage.json) | 6/6 real stop and recovery cycles |

## Reproduce

Requirements: Linux with cgroup v2, rootless Podman, Python 3.12, Node.js 22 or
later, a root-owned `/usr/bin/mysql` client, 4 GiB available memory and 5 GiB
free in `/tmp`. The `mysql:8.0.46` image must already be present with the
complete ID pinned in `podlab.py`. Nothing is pulled and `sudo` is never used.

```sh
cd database/experiments/sharding
node --test tests/*.test.mjs
python3 -B -m unittest discover -s tests
python3 -E -s -B podrun.py --isolated-lab equivalence
python3 -E -s -B podrun.py --isolated-lab outage
python3 -E -s -B podrun.py --isolated-lab benchmark
```

Run the last three one at a time on a quiet machine. Evidence files are created
exclusively and never replaced, so a repeat stops with `FileExistsError` when it
tries to write. To repeat a run, move your own earlier `s7*` output elsewhere first.

## Resource detection

`resources.py` replaces the assumption that this process's limits are at
`/sys/fs/cgroup`. It reads the process's path from `/proc/self/cgroup`, finds the
cgroup v2 mount in `/proc/self/mountinfo` and evaluates every level up to the
kernel root. The smallest memory headroom and the smallest CPU quota win.

- `max` means unlimited only when it is actually read from the kernel.
- A missing file is an error, unless `cgroup.controllers` and the parent's
  `cgroup.subtree_control` both state that the controller is not enabled there.
  This is the case for `cpu.max` in the desktop session's own cgroup.
- Hybrid hierarchies, ambiguous mounts, hidden ancestors, malformed values and
  a process that moves during the check all stop the run.

## Isolation

| Resource | Baseline | Each shard |
|---|---|---|
| CPU quota | 4 | 2 |
| Memory limit, no swap | 2 GiB | 1 GiB |
| InnoDB buffer pool | 1 GiB | 512 MiB |

Baseline and shards never run together, and their total budgets are equal.
Each server has private network, PID, mount, IPC, UTS and cgroup namespaces. It
has only a loopback device, no routes, no published ports, no capabilities, a
read-only image and one writable mount: its own new directory under `/tmp`.

The lab reads this from the kernel for each started server rather than trusting
the Podman settings. It also keeps the original checks: exact arguments, start
time, PID file, socket owner, listener inode, server UUID and SQL identity.

Before every start, signal or removal, the lab re-inspects the container by its
complete ID and requires its random label, image, arguments and mount to match.
Containers that existed before the run are explicitly excluded. Unrelated
containers, database processes, listeners and socket files are compared before
and after each run, and any change invalidates it.

## S7C outage and recovery

Each cycle uses real servers and the unchanged routing and merge code (`routed.mjs`).

1. All 34 cases match with both shards healthy.
2. A global query starts and shard0 returns its rows. Only then is shard1
   stopped. The query reports `unavailable` and the rows already read are discarded.
3. The old connection is dead and a new one is refused with MySQL error 2002.
4. All 34 cases are replayed: 6 even-tenant cases match, 14 odd-tenant and
   14 global cases fail explicitly. None returns a partial answer.
5. The same container and data directory are restarted without reloading.
6. Every stored row is read back and compared, then all 34 cases match again.
   The shard0 process never changes.

Three cycles stop shard1 gracefully and three kill it with SIGKILL.
Times are measured from the restart command, in milliseconds, median (range).

| Milestone | Graceful stop | SIGKILL |
|---|---|---|
| Server accepts connections | 603 (579–808) | 1,200 (1,192–1,212) |
| Verified SQL session | 632 (620–881) | 1,227 (1,219–1,240) |
| First correct odd-tenant answer | 772 (769–1,087) | 1,368 (1,364–1,389) |
| All rows verified | 2,285 (2,270–3,572) | 2,917 (2,914–3,029) |
| All 34 cases verified | 3,647 (3,626–5,757) | 4,344 (4,269–4,426) |

Recovery time excludes detection: the experiment controller restarts the shard.
**There is no automatic failover, replica or high availability.** While shard1 is
down, odd tenants and all global analytics are unavailable. No writes were in
flight, so the crash cycles show that committed data survives SIGKILL. They do
not test power loss or interrupted transactions.

## S7B benchmark results

> **S8 update:** the two arms below did different amounts of checking. The
> [fair benchmark](fair-benchmark.md) measures that overhead, explains the ratios and
> the global p95, and repeats the comparison with equal checks. S7's figures are unchanged.

**On this workload the sharded arm was slower in every cell.** Overall median
latency was 5.7 to 9.7 times the baseline and throughput fell to 10–16% of it.
Every one of the 8,370 measured calls per arm returned the pinned answer, with
no errors, timeouts or misroutes.

Each figure is baseline / shards, the median of three rounds. The last column is
the paired latency ratio with its range. The workload mixes 17 local cases and 14
global cases, so per-group throughput is that group's share of the mix.

| Queries | Clients | Median ms | p95 ms | Calls/s | Median latency ratio |
|---|---|---|---|---|---|
| all | 1 | 6.2 / 35.4 | 12.2 / 63.2 | 161.5 / 26.0 | 5.7× (5.6–6.0) |
| all | 4 | 16.7 / 108.2 | 37.0 / 202.9 | 225.4 / 30.9 | 6.5× (6.3–6.7) |
| all | 8 | 52.9 / 476.2 | 130.4 / 1096.5 | 119.3 / 12.8 | 9.7× (5.5–10.3) |
| local | 1 | 6.7 / 33.1 | 12.6 / 62.2 | 88.6 / 14.2 | 4.9× (4.9–5.2) |
| local | 4 | 19.5 / 105.1 | 40.5 / 197.0 | 123.6 / 17.0 | 5.4× (5.0–5.5) |
| local | 8 | 80.0 / 476.3 | 196.5 / 901.3 | 65.4 / 7.0 | 6.2× (3.6–6.8) |
| global | 1 | 3.7 / 37.2 | 7.3 / 73.7 | 72.9 / 11.7 | 10.1× (10.0–10.6) |
| global | 4 | 10.5 / 111.9 | 17.2 / 565.4 | 101.8 / 14.0 | 10.6× (10.0–10.8) |
| global | 8 | 33.2 / 475.9 | 73.8 / 4906.2 | 53.9 / 5.8 | 15.0× (7.2–16.4) |

Resource use per measured batch of 930 calls, baseline / shards, median of rounds:

| Clients | SQL execution s | Server CPU s | Client and harness CPU s | Elapsed s |
|---|---|---|---|---|
| 1 | 0.69 / 0.72 | 1.5 / 6.0 | 4.3 / 30.1 | 5.8 / 35.8 |
| 4 | 0.93 / 0.94 | 1.9 / 7.3 | 7.4 / 59.9 | 4.1 / 30.1 |
| 8 | 1.57 / 1.73 | 3.2 / 13.9 | 15.2 / 159.0 | 7.8 / 72.6 |

Peak container memory was about 514 MiB for the baseline and 895 MiB for the two
shards together. No server reached its CPU quota.

### Interpretation

- **The regression is mostly not SQL execution.** Time spent executing the
  business statements was similar in both arms. With one client it was about 12%
  of the baseline's client time and 2% of the shards'. Most of the rest is
  identity checks, the Python and Node processes and their pipes. The routed
  reader performs far more checks per statement than the baseline reader.
- **Server CPU rose about four times** because those checks also run SQL on the shards.
- **Two servers cost more memory.** Each has its own fixed overhead.
- **Eight clients were slower than four in both arms.** The servers had spare CPU,
  which points to the shared Python harness as the limit.
- **Global p95 degraded most**, 68 times (median) with eight clients, probably because a
  global answer needs both shards and many serialized messages.

These results do not show that sharding speeds up Matjari. They also do not measure
the database capacity of either design. That needs a larger dataset, separate
machines and a lightweight driver that is identical in both arms. What S7 does
establish is correct routing and results, and isolation of a failed shard.

The complete timings are in the [raw run folder](evidence/s7b-aa48dafc676fc069ea9bce64/).
Only `PASSED.json` there is authoritative. The numbered `INVALID` files are its
checkpoints, labelled that way by design so that a partial run is never published.
After these runs, `resources.py` was changed to read `memory.current` only when a
finite memory limit exists. No limit exists on this host, so results are unaffected.

## Limitations

- One laptop, one disk and a small dataset of 8,785 logical rows, which fits in
  memory. This cannot show the benefit of separate machines or larger data.
- The desktop, the active database service and the project's Redis, Elasticsearch
  and Kibana containers kept running and add noise.
- The baseline always runs first, so order effects are not controlled.
- Clients are not CPU-limited and share the same eight logical CPUs.
- The two readers do different amounts of checking and process communication, so
  end-to-end figures include that harness cost.
- The client is the host's MySQL 8.4.13 command-line tool in both arms. The
  servers are 8.0.46, confirmed over SQL.
- All rootless containers of one user share a user namespace. Separation from the
  other containers rests on the other namespaces, zero capabilities and SELinux.
- Another user's `mysqld` can be tracked only by process ID, start time, cgroup,
  listeners and socket files. Its executable and descriptors are recorded as unverifiable.
- Checks at run boundaries cannot exclude a brief change in between.
- If the runner itself is killed, its containers can remain. They carry the label
  `matjari.t06.lab`. Inspect them before removing them by complete ID.

## Demonstration, about five minutes

1. Show the [architecture](README.md#ownership-and-consistency): even tenants on
   shard0, odd tenants on shard1.
2. Run the two offline test commands.
3. Record `podman ps -a`, run the `equivalence` command in a scratch copy of the
   worktree, then show `podman ps -a` again. The project's containers are unchanged.
4. Open `s7c-outage.json`. For one cycle show `degraded`, `rows_discarded` and
   `recovery_ns`. To run it live allow about 80 seconds.
5. Show the benchmark table, including the regressions, and explain them.
6. State the limits: no failover, no distributed transactions, one machine.
