# S3B offline fixture and placement contract

[Reproduce the smoke plan](../../../database/experiments/sharding/README.md) or inspect
[the aggregate evidence](evidence/s3b.json). S3B was offline. S3C subsequently verified the [baseline](baseline.md) and [shards](shards.md).

## Reproducibility

Seed 20261229 initializes a 32-bit linear congruential generator with multiplier
1664525 and increment 1013904223. A single increasing BigInt allocator starts at
9007199254740993. The stream uses decimal strings for IDs, integer cents converted
to fixed two-place prices, fixed UTC timestamps and fictional identities with disabled
login placeholders. Each SHA-256 covers UTF-8 JSON lines of [table, row] in emission
order, including a final newline. Per-table hashes use the same encoding filtered by
table. The seed, ordering and smoke order count are part of this version's contract.

The team generator informed the hot-store distribution, status mix, one or two lines
per order and four events per order. This independent implementation uses 20 tenants,
21 stores, 250 shoppers and 12 products per store. The first shopper belongs to two
tenants and orders on both shards. The two busiest tenants contribute 702 of 1000
orders. Every hundredth order group starting at zero substitutes an anonymous global
page view for its first event. No global event carries an order reference.

## Placement and validation

The logical baseline receives each row once. Both shards receive frozen copies of
the same users, customers, customer addresses and store classifications. Compare
their counts and hashes independently. The remaining 8011 rows have one owner.
Adding two sets of 774 reference rows gives 9559 planned physical shard rows.
Parity uses the existing BigInt router. Payments inherit the current parent order's
tenant, and the ten global events go to shard0 only.

The planner pins the reviewed schema digest, reads the 29 FK definitions as text
and checks non-null references on each destination using parent key tuples.
It checks generated column values, keys, scope, inventory and money arithmetic.
This validator covers the fixture subset and does not emulate all MySQL semantics.
The 11 unused tables have zero rows. Carts, cart items and checkout requests
remain empty because a mutable cross-store checkout needs distributed coordination.
Reference snapshots assume no updates or synchronization.

Only dimension indexes, shopper and tenant summaries, incremental hashes and
one order group are needed. Fact ID uniqueness follows from strict monotonicity.
The order-count parameter permits 200000 orders and 800000 events with fixed
dimensions. S3B verified the smoke profile only. [S8](fair-benchmark.md) later verified the
maximum size, 1,481,176 logical rows, with the same fixed dimensions. The smoke loaders preserve exact strings,
parent-first order and local constraints and independently reconcile stored rows.
