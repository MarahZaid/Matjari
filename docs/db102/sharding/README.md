# T06 sharding lab

This isolated proof of concept routes marketplace reads by tenant parity.
On two disposable MySQL instances, 34 of 34 smoke scenarios matched the
independent baseline. The first benchmark (S5B) failed final host verification.
The [S7 isolated container lab](isolated-lab.md) later completed the equivalence
check (34/34), a benchmark and six real shard outages with recovery. No production integration or team
dataset was used.

The [S8 fair benchmark](fair-benchmark.md) separates harness cost from sharding cost. It measured
56,544 calls on 8,785 and 1,481,176 logical rows, with mixed results, and includes a [short explanation for examiners](fair-benchmark.md#for-examiners-in-two-minutes).

Start with the [evidence matrix and delivery audit](delivery.md) or the
[PR draft](pr-draft.md). The experiment is merged into `main` and not deployed. Its original base was
`38b1591c983112adf0dd81a9d496e6c75812bd47`. It is separate from the
[event partitioning experiment](../database-completion/README.md#t06-design-choice-and-proof).

**Never execute original migration 001. It targets `matjari_shared`.**
The lab uses only its standalone schema. Never point these tools at an
existing database or change a team service. Direct host runs remain blocked.
Use only the container lab for live experiments.

## Offline review

Use Linux, Python 3.12 and Node.js 22 or later with a trusted PATH. The repository
must include the checked-in schema references linked below. Use a writable
checkout for temporary journal tests. No package installation or MySQL server
is required. From the repository root run the following.

```sh
cd database/experiments/sharding
python3 -E -s -B -m unittest discover -s tests -v
node --test tests/*.test.mjs
python3 -E -s -B -c 'import bench_smoke as t; assert len(t.evidence()) == 34'
```

These are 177 Python and 42 Node.js tests, 219 in total. Node.js 22 rejects the stable `--test-isolation` flag used by earlier notes.
The default isolation works on every supported version.

The suites use in-memory fixtures, simulated processes and temporary files.
The final command checks the ten pinned S3 to S5 artifacts and ordered reference
cases. The Python suite also checks the S7 and S8 evidence. No historical evidence needs regeneration.

## Schema review

[Standalone DDL](../../../database/experiments/sharding/schema.sql) contains 25 InnoDB
tables, 25 primary keys, 29 foreign keys (13 composite) and 22 check constraints.
The first 23 definitions come from the [tested 001–011 dump](../database-completion/evidence/full-tested-schema.sql).
Only table definitions were retained. Dump directives, database selection and previous
sequence positions were removed. Parent tables precede dependents. Preserve FK checks.

Follow the [recorded release](../final/evidence/final-50m/release/README.md) and
[schema delta](../final/evidence/final-50m/release/schema-after.json) over earlier planning notes.
017 adds the users role index. Reduced 016 replaces the order store/time index with
the two reporting indexes. 018 adds daily counts and singleton rollup state, using the
same explicit charset and collation as the other tables. Full 016 and 019 are excluded.
The offline suite compares all original definitions with these exact changes and pins
the reviewed file digest. Review any drift before changing the digest. The disposable schema runs below verified this reconstruction on MySQL 8.0.46.
No deployment state is inferred for any team database.

## Ownership and consistency

Route canonical positive unsigned decimal tenant strings by BigInt parity. Even IDs
belong on shard0 and odd IDs on shard1. Retain tenant and store predicates after routing.
Use string-preserving BIGINT reads. Never infer tenant ownership from another ID's parity.

- Co-locate tenants, memberships, stores, media, catalogue categories, products, outbox,
  inventory, adjustments, movements, orders and lines. Validate outbox ownership explicitly.
- Use identical immutable synthetic users, customers, addresses and store classifications
  on both shards for local references. Count global dimensions once. A user can have
  memberships on both shards. Login, JWTs and Redis sessions stay outside this lab.
- Route payments through their parent order. Allocate synthetic IDs globally before placement
  and check global slug, email and ID uniqueness across the logical dataset.
- Route scoped events and audit logs by tenant. Place genuinely global null-tenant records
  only on shard0. Reject inconsistent store context. Rollup tables are empty in this smoke profile. Read raw events, merge complete
  responses by ownership and type, and deduplicate shopper IDs globally.
- A customer cart can span shards. Customer-scoped checkout idempotency, stock reservations
  and payments would require coordination across servers. Keep carts, cart items and
  checkout requests empty. Do not claim atomic cross-shard checkout.

## Runtime boundary for S3

The [first baseline attempt](evidence/s3a.json) failed a working-directory assertion. The launcher sets
`cwd=base` before executing the foreground server and passes an independent absolute
`--datadir=base/data`. It does not request daemonization. Starting a new session does
not change directory. The old check demanded `base/data` immediately, even before
checking the PID file and listener. A valid child can still be in `base` at that point.
The installed 8.0.46 binary references chdir, which cannot establish when or where the
previous child changed directory. The retained evidence contains no observed cwd or
startup timing, and cleanup removed the private log. No specific race was established.

The corrected check accepts only the two verified private directories. Exact argv and
the same-session SQL identity probe independently enforce the datadir. The foreground
PID and Linux start ticks are pinned after launch. Parent PID, executable, owner and
arguments are checked before connection. The socket filesystem identity and kernel
listener inode must remain stable and the child must hold the listener. Other identities
fail closed. Offline procfs fixtures exercise these checks without opening sockets.

## Verified runtime modes

The [baseline-only run](evidence/s3a2.json) passed with `--s3a-baseline-only`.
The [two-shard run](evidence/s3a3.json) passed with `--s3a-shards-only`.
The latter rejects baseline startup and checks both server sessions before creating either
database. Each session saw only its own lab database after both were created. The runner
compared sorted SHOW CREATE TABLE output byte for byte and verified all 25 tables empty
on each server. Evidence retains the matching digests. These checks cover server and schema
isolation. Populated placement and read workloads were verified separately in S3C and S4B.

Verify a non-root Linux user,
the root-owned MySQL 8.0.46 executable, procfs visibility, private storage and available
memory first. Sandbox UID translation can prevent verification. Do not relax ownership checks.
Use the main thread and the Lab context. Select the separately authorized phase only.
Data, temporary files, logs and sockets reside in separate owner-only directories under a
fresh random /tmp root. Insecure initialization is confined to this private socket-only lab.
No TCP, MySQL X, inherited credentials, option files, persisted options or replication startup.

Before any client use, revalidate the owned foreground child, executable, arguments, PID,
UUID and Unix listener inode through verified_socket. The socket-only client disables reconnect and checks session metadata before DDL.
Reconnect remains disabled through the schema checks.
Signals request cooperative interruption. Check for cancellation between future operations.
Shutdown targets tracked foreground children. An identity failure aborts the run.
A stop timeout can leave resources for investigation. Forced termination or host failure can leave resources behind.
Do not use a wildcard cleanup or stop a system service.

See [S3B offline fixture design and placement evidence](fixtures.md) for the deterministic smoke profile.

[S3C.1 populated baseline verification](baseline.md) covers the deterministic smoke load and readback.

[S3C.2 populated shards](shards.md) records placement, reconciliation and commit boundaries.

[S4A routed query contracts](queries.md) documents the offline query catalog,
merge rules, failure handling and the session verification boundary.

[S4B.1 baseline SQL answers and comparison rules](reference.md) covers all thirteen query contracts.

[S4B.2 live bridge](equivalence.md) covers the initial abort. The
[successful retry](evidence/s4b2.json) matched all 34 baseline scenarios.

[Historical benchmark design](benchmark.md) records the failed direct-host attempt and its
visibility blocker. Valid results are in [S7](isolated-lab.md#s7b-benchmark-results) and [S8](fair-benchmark.md).

[S6A failure simulation and delivery checklist](failure.md) covers offline
routing, simulated recovery and the unused direct-host plan. The
[real outage](isolated-lab.md#s7c-outage-and-recovery) is documented in S7.
