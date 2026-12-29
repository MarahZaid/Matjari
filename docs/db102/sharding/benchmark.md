# Benchmark design and failed S5B attempt

> **Update:** the same workload later passed in the [S7 container lab](isolated-lab.md).
> This page keeps the S5B design and its failed attempt. Its host gates still apply
> to direct host runs, which remain blocked. The [S8 fair benchmark](fair-benchmark.md)
> replaces this workload's unequal checks and fixed order, and ran the larger dataset that
> was disabled here. Everything below is the historical direct-host record.

This compares end-to-end business reads on one Linux host. The two verified
adapters have different verification, language and IPC costs. The result
cannot isolate database-only speedup or predict two independent machines.

## Reproduction

Run the offline checks from the repository root.

```bash
cd database/experiments/sharding
git --no-optional-locks status -sbuall
python3 -E -s -B -c 'import bench_smoke as t; assert len(t.evidence()) == 34'
python3 -E -s -B -m unittest discover -s tests
node --test tests/*.test.mjs
for f in *.mjs tests/*.mjs; do node --check "$f" || exit 1; done
```

**Stop here. Direct host runtime blocked at S5B.4.** Only after separate read-only preflight and retry approvals, confirm the reviewed revision against base
38b1591c983112adf0dd81a9d496e6c75812bd47,
unchanged pins and passing tests. Use a quiet host with no other lab.
Check Linux procfs, cgroup v2, findmnt, Node, non-root execution, private
temporary storage and the reviewed MySQL 8.0.46 binaries. Record service
and listener identities from kernel metadata without probing services.
For a separately approved future retry only, the runner handles publication
internally. Do not redirect provisional output into a success artifact.

```bash
python3 -E -s -B bench_smoke.py --approved-s5b-smoke
```

Independently recheck listener and service identities and absence of lab
processes, sockets, PID files and runtime roots after exit. Stop on any error,
timeout, identity change, partial dispatch, unexpected denial, mismatch,
resource shortfall or cleanup failure. Discard the comparison. No automatic
retry, connection fallback or partial publication.

## Resources and isolation

A uses one 1 GiB InnoDB pool. The lifecycle closes clients, waits for the
owned process and checks PID, socket, root removal and original listeners.
Only after this barrier may a fresh shards-only lab launch B with two 512 MiB
pools. Every worker checks the effective pool size. Equal pool totals do not
cap RSS. Require the same CPU affinity and quota, two or more CPU equivalents,
4 GiB available memory after visible cgroup limits and 5 GiB free on /tmp.
These are screening thresholds, not reservations. Disk rotation is a kernel
hint and may be misleading on virtual disks.

Both arms use pinned foreground processes, private Unix sockets and verified
same-session metadata. Loaders close before workers start. Each client owns
a distinct read-only repeatable-read snapshot per server. There are no writers
between snapshots. With C workers, coordinator, servers, CLI clients and
persistent Node bridges total 2+C processes for A and 3+3C for B. Workers
overlap. Each worker services its own shard messages sequentially, so a
global read does not imply parallel SQL execution within that worker.

## Workload and timing

Seed 20261229 gives 1,000 orders and 4,000 events among 8,785 logical rows.
The two shards hold 4,658 and 4,901 records including 774 extra shared copies.
Require identical schema, indexes, placement checks and post-commit readbacks.
The fixture has 70/20/10 popularity tiers. Cases include hot odd and even
stores, a less active third tenant and a cold second store. Preserve the
reference dates, currencies, cursors, status filters, IDs and limits.

Each round/client cell checks all 34 S4B.1 answers before warm-up. Three
foreign-resource denials are validation-only. Weight the remaining 31 cases
equally. The 17 local cases cover history, sales, inventory/products, order
details and tenant events. The 14 global cases cover order counts, revenue,
daily analytics, top products, customer history, distinct buyers, weighted
averages and events. Use S4B.1 baseline SQL and S4A routing with S4B.2
restricted dispatch and merging. Compare every answer and digest, including
ordering and pagination. No reader receives expected answers.

The disabled large profile targets 200,000 orders and 800,000 events.
It requires separate approval, new bounded loading and resource validation,
placement manifests and independent references. There is no large CLI option.

Each arm runs three rounds with fresh sessions for 1, 4 and 8 closed-loop
clients per round. Each cell uses five warm-up blocks and 30 measured blocks.
Each block contains all 31 cases once. Sort by SHA-256 of seed, round,
client count, stage, block and original index separated by slashes. Assign
position modulo concurrency to workers. Actual interleaving follows the
scheduler. Keep 930 measured calls per cell and 8,370 per arm. Rounds have
different schedules and fresh sessions but share warmed server state.

Use perf_counter_ns around each read including routing, identity verification,
SQL, transport, result processing and merging. Exclude startup, loading,
EXPLAIN, pool creation and post-answer comparison from individual latency.
The common throughput window spans first dispatch through last answer,
including intervening validation and scheduling gaps. Reject completions
at or beyond 30 seconds. Lower transport deadlines still apply. This threshold
cannot forcibly interrupt a blocked system call.

## Report

The closed version 1 schemas in benchmark.py retain environment, budgets,
scenario names, worker numbers, relative starts and durations in schedule
order. EXPLAIN for odd-first and orderCounts-year retains table, access,
index and row estimates per corresponding destination. No raw rows or SQL.
Summarize each scenario, contract, local/global group and full cell.
Median and sorted observation ceil(0.95 n) use successful latencies.
Divide completions by the full cell wall time. Group throughput measures
contribution to the mixed workload. Error rate is failed attempts divided
by attempts including timeouts and mismatches. Failures block publication.

Ratios divide shards by baseline for matching cells. Lower latency and higher
throughput are favorable. Show all three rounds and the median and range of
paired ratios per concurrency and workload. Avoid pooling percentiles or
assuming adjacent calls are independent. Report load averages, fixed baseline-
first order, cache carryover, scheduling noise, shard imbalance, unequal
case frequencies per contract and contention. No cache flush or tuning.
Run-order bias requires a separately approved counterbalanced experiment.

## S5B first attempt — failed after teardown

The [failure record](evidence/s5b-aborted.json) preserves the boundary checks.
Both phases returned after their workload, answer checks and owned cleanup.
The baseline barrier passed. After shard teardown the monitored TCP and Unix
listener inode sets still matched, but the combined service and socket
fingerprint differed on two independent observations. One other-user mysqld
had started during the run. The aggregate hash cannot identify the exact
prior change or its cause. No existing service was contacted or stopped.

The operator wrapped the documented phase function with an independent
metadata check before returning each phase to the comparison routine.
That historical aggregate check has since been replaced by the internal
inventory and journal gates below. The failure preceded report serialization.
No timings, EXPLAIN rows or comparative ratios survived.

## S5B.1 offline safety revision

The first attempt combined PID/start pairs for every mysqld with Unix socket
paths, kernel inodes and filesystem identities in one hash. Merely adding a
process can change that hash. The saved record cannot distinguish additions,
loss, reuse or socket replacement. Stable monitored listener inode sets did
not establish owner continuity. The foreign process remains unexplained.
The original failed record is pinned and its measurements cannot be recovered.

The runner now checks two consecutive procfs observations at preflight, after
each teardown and immediately before publication. Separate maps contain
hashed PID keys, start ticks, UID sets and executable identities, TCP endpoints
and Unix names, kernel inodes, filesystem identities and owner references.
No arguments or raw endpoint paths are stored. The inventory covers MySQL
server names, ports 3306 and 33060, mysql-named Unix listeners and additional
listeners linked to monitored processes. Unrelated processes are ignored.
Appeared, disappeared and changed keys are reported separately. Every new
MySQL process blocks publication even if previously recorded listeners match.
Unstable observations, unknown ownership, inaccessible executable or fd links
and incomplete metadata also block. Non-root visibility into other users'
procfs entries is an unresolved prerequisite. Never grant extra privileges
or bypass these checks to obtain a run. Boundary checks cannot detect every
short-lived change between observations.

Under the approved evidence directory each attempt exclusively creates a
private s5b-<random> directory. A complete round saves three client cells,
raw timings, environment and EXPLAIN projections before teardown. Each
numbered INVALID.json record has publishable=false and comparison=null.
A same-directory temporary inode is flushed and fsynced, linked exclusively
and the directory synced. On interruption inspect only the numbered complete
records. Ignore hidden temporary files. No timing checkpoint is replayed,
resumed or merged into a later attempt. A failure before a round finishes
can lose that round. A failed boundary records its delta and stops the run.

Only PASSED.json with status PASSED and publishable=true is authoritative.
Its report member holds the version 1 report. It requires all six rounds,
verified checkpoint hashes, matching raw measurements, complete schedules,
valid answers, both cleanup barriers, unchanged evidence and final inventory.
Retained INVALID files never become publishable. On failure there is no
performance claim. The checks run inside the harness and replace the prior
external aggregate assertion.

Run the offline commands above or isolate the new tests from the same
directory with the following commands. They use temporary evidence folders,
fabricated procfs trees, fake sessions and synthetic timestamps only.

```sh
python3 -E -s -B -m unittest discover -s tests -p test_inventory.py
python3 -E -s -B -m unittest discover -s tests -p test_benchmark.py
```

## S5B.3 offline visibility requirements

Matching scans establish stability only within the observer's scope. A PID
namespace can hide processes, a network namespace can hide listeners and
a restricted procfs mount can omit metadata. The filesystem may still expose
socket nodes. S5B.2 saw two such nodes with no visible server or listener.
A stale node and a hidden live server cannot be distinguished from the
node alone. Both require reconciliation before launching the lab.

The host gate uses a conservative Linux policy. It requires a procfs root
without visibility restrictions or process/network overmounts, matching
self PID, the normal self/net link and readable kernel socket tables.
It checks PID 2 for the kthreadd name, kernel-thread flag and parent zero.
PID 1, that kernel thread and the observer must show matching PID, network
and mount namespace links. An isolated PID 1 alone is insufficient.
This policy assumes genuine kernel procfs. It can reject legitimate hosts
where kernel-thread namespace links are inaccessible to an unprivileged
user or where namespace layouts differ. Never change privileges, mounts or
namespaces to force acceptance.

Every monitored server needs verifiable process metadata, matching network
scope and a listener. Every protected listener needs one verified owner.
An independent metadata-only scan checks socket nodes directly under
/run/mysqld and /tmp/mysql.sock. Path tokens and filesystem device, inode
and owner tokens must agree with the Unix listener observation. The check
does not search data directories, discover arbitrary custom socket locations
or connect to sockets. A verified empty observation requires positive scope
checks and no monitored server, listener or independent node. Missing proof,
ambiguous or unstable observations, conflicting identities or changed scope
block both startup and report promotion. No disposable process identity
check substitutes for host completeness.

The preflight and post-baseline journal gates must pass before their
respective phases. A rejected gate preserves INVALID diagnostics and cannot
authorize the next phase. The previous restricted environment is blocked
on the evidence already collected. This revision did not inspect live state.

Reproduce offline from database/experiments/sharding using the commands
at the top of this guide. For focused coverage run the following.

```sh
python3 -E -s -B -m unittest discover -s tests -p test_inventory.py
python3 -E -s -B -m unittest discover -s tests -p test_benchmark.py
```

Only a separately approved read-only inspection may call host_inventory.inventory()
on the actual host. Evaluate complete() and blocked(changes(first, second))
on independent inventories from the intended execution environment. Require
both complete and no blocking delta. Do not call the benchmark entry point
during that inspection. A pass applies only to those observation boundaries.

## S5B.4 read-only reassessment

The recorded operator observation found two matching but incomplete scans.
The procfs root had two mount entries and PID 2 did not establish the required
kernel-thread identity. Two foreign-owned socket nodes could not be reconciled
with any visible monitored process or listener. Both scans failed completeness.
No separate JSON artifact was retained for this observation. The
restriction applies to servers started directly on the host, not to the container lab.
