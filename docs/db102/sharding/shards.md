# S3C.2 populated shards

[Stored results](evidence/s3c2.json) · [S3B plan](evidence/s3b.json) ·
[S3C.1 reference](evidence/s3c1.json) · [Reproduction](../../../database/experiments/sharding/README.md)

The runner pins the schema, generator, plan and baseline evidence. Before launch it
reproduces each planned stream and the baseline digest. The only allowed phase is
the shard pair. Both foreground processes, private socket listeners and SQL sessions
must pass identity checks before database creation. Each session must see only its
own laboratory database. Strict mode, FK checks and unique checks remain enabled.

The deterministic generator is replayed through the S3B destinations function for
each target. Payments follow their current order. Ten anonymous global events belong
to shard0. Each server gets the same frozen user, customer, address and classification
values. Parent-first prepared inserts use windows of at most 128 rows.

## What was compared

Before and after commit, each server underwent 25 table counts, 29 FK checks,
tenant parity and payment ownership checks, monetary checks and complete canonical
readback against its S3B manifest. A second readback reconstructed emission order
using the fixture keys and independent integer parity. It required exact agreement
of both copies of each shared row and consumed every input record. All values in
the merged digest came from MySQL. The result matched S3C.1 for every table and
the entire logical stream, including BIGINT and DECIMAL field counts.

| Measure | shard0 | shard1 | Logical |
|---|---:|---:|---:|
| All rows | 4658 | 4901 | 8785 |
| Shared references | 774 | 774 | 774 |
| Orders | 485 | 515 | 1000 |
| Events | 1945 | 2055 | 4000 |
| Global events included above | 10 | 0 | 10 |

## Transaction boundary

Each connection owns one InnoDB transaction. Both must pass verification before
shard0 commits, followed by shard1. There is no distributed atomicity. If the
second commit fails, the first may already be durable. A lost acknowledgement can
also leave commit status uncertain. Any failure aborts the experiment, attempts
rollback on still-pending verified sessions and closes both connections. The lab
removes its own disposable data after shutdown. Cleanup cannot undo a committed
transaction on another server. Commit failures were simulated offline only.

No baseline server, distributed checkout, analytical queries or benchmarks were
part of this run. The independent host cleanup observation in the saved evidence
was collected separately after the runner exited.
