# T06 — Demonstrate tenant-based MySQL sharding in an isolated lab

## Purpose and design

This proof of concept routes unsigned tenant IDs by BigInt parity. Orders,
lines and payments stay together. Two shards hold identical read-only copies
of users, customers, addresses and store categories. The 9,559 physical smoke
rows include 774 extra reference copies and reconstruct the [8,785 logical rows](shards.md).
The change is confined to the experiment and its documentation. It changes
no existing databases, marketplace connection settings or application services.

## Verification

- [Real MySQL 8.0.46 comparison](equivalence.md) matched 34/34 independent
  baseline answers across five local and eight global contracts, including
  three expected denials. There were no wrong routes or partial global results.
- [Eight offline outage simulations](failure.md) checked even-tenant continuity,
  explicit odd-tenant rejection, rejection of partial analytics and exact results
  after restoring simulated sessions.
- [Offline reproduction](README.md#offline-review) passed 115 Python and
  34 JavaScript tests. See the [evidence matrix and safety review](delivery.md).

## Limitations

The [benchmark](benchmark.md) failed its final host check. No speedup or
regression is established. Host visibility currently blocks live exercises.
No live shard restart, automatic recovery, high availability, distributed
checkout, production rollout or run against the team's 50M dataset is claimed.
Review offline only. Never run migration 001 against the shared database.
