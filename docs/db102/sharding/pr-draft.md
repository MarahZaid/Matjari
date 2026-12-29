# T06 — Demonstrate tenant-based MySQL sharding in an isolated lab

> **Merged.** This text is kept as a record. Current status: [delivery audit](delivery.md).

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
- [Isolated container lab](isolated-lab.md): 34/34 again on MySQL 8.0.46, a valid
  benchmark and six real shard1 outages with verified recovery.
- [Fair benchmark](fair-benchmark.md): 56,544 measured calls with equal checks in both arms, on
  8,785 and 1,481,176 logical rows. Every answer was correct.
- [Offline reproduction](README.md#offline-review) passed 177 Python and
  42 JavaScript tests, 219 in total. See the [evidence matrix and safety review](delivery.md).

## Limitations

Sharding was [slower in every S7 cell](isolated-lab.md#s7b-benchmark-results), mostly because
of harness checks. With equal checks, S8 results were mixed. Small cross-shard reads
were 1.6–1.8× slower. Scaled ones were faster with 1 and 8 clients and about equal with 4. Local
reads were unchanged with 1 client, but scaled local throughput fell to 0.85× with 4. Part of
the 8-client gain is unexplained. One laptop cannot establish capacity for separate machines.
Shard restart is manual. No automatic recovery, high availability, distributed
checkout, production rollout or run against the team's 50M dataset is claimed.
Review needs only the offline suites. Never run migration 001 against the shared database.
