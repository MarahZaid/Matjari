# T06 sharding experiment

[Reviewer guide](../../../docs/db102/sharding/README.md) ·
[Evidence and limitations](../../../docs/db102/sharding/delivery.md)

**Never run migration 001. It targets `matjari_shared`.**
Starting MySQL directly on the host is blocked. Use the [isolated container lab](../../../docs/db102/sharding/isolated-lab.md)
for the equivalence, benchmark and outage experiments, and the
[fair benchmark](../../../docs/db102/sharding/fair-benchmark.md) for the equal-cost comparison. The historical S3 and S4 scripts do not enforce
the later benchmark visibility gate. See [live prerequisites](../../../docs/db102/sharding/delivery.md#live-prerequisites)
before considering any separately authorized replay.

## Offline smoke tests

From this directory, run the following with Node.js 22 or later and Python 3.12.
No installation, database or external data is required.

```sh
node --test tests/*.test.mjs
python3 -B -m unittest discover -s tests
```

The fixture tests compare the deterministic stream with the recorded manifest. The generator yields
one [table, row] pair at a time. Preserve stream order when replaying it.
See [fixture design](../../../docs/db102/sharding/fixtures.md).

## S3C.1 disposable baseline replay

Historical direct-host command, blocked on the assessed machine. Prefer the container lab.
Elsewhere, run only with explicit approval on a verified Linux host, from the repository root.
The command requires Node.js, Python 3.12, MySQL 8.0.46 client and server binaries, a
non-root account and readable procfs. It starts one fresh private baseline, commits
the smoke dataset, verifies it and removes the instance. It prints a sanitized JSON
report to stdout. No shards or external connection settings are used.

```sh
cd database/experiments/sharding
python3 -E -s -B baseline.py --s3c1-baseline-only
```

[Verification and normalization](../../../docs/db102/sharding/baseline.md)

## S3C.2 two-shard smoke replay

Historical direct-host command with the same restriction and prerequisites as S3C.1. No baseline is started.

```sh
cd database/experiments/sharding
python3 -E -s -B shards.py --s3c2-shards-only
```

The command validates pinned inputs offline, starts two disposable servers, loads and
verifies the smoke stream, then prints sanitized JSON after cleanup.
See [commit boundaries and reconciliation](../../../docs/db102/sharding/shards.md).

## S4A offline query contracts

From this directory, run `node tests/queries.test.mjs` for the routed query suite
or the offline commands at the top for all tests. The tests inject fake handles,
use the smoke fixtures and inspect SQL strings. The [live bridge](../../../docs/db102/sharding/equivalence.md) is separate.
See [routing and aggregation](../../../docs/db102/sharding/queries.md).
