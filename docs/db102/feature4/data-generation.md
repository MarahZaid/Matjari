# Feature 4 DB102 • Synthetic data correctness

The [generator](../../../database/generators/feature4-data.mjs) is a pure
JavaScript module. It has no database driver or connection settings. The
[disposable runner](../../../database/experiments/feature4-environment.mjs)
is the only loader. This step checks correctness before any scale or timing work.

## Fixed dataset

| Table | Rows |
| --- | ---: |
| tenants | 3 |
| stores | 6 |
| users | 20 |
| customers | 20 |
| customer_addresses | 40 |
| orders | 60 |
| events | 300 |
| **Total** | **449** |

The generator uses seed 42, explicit numeric IDs, synthetic slugs,
non-login customer accounts, deterministic checkout references and fixed
calendar timestamps. Customer registration occurs in January 2026. Orders
and events occur from February through June 2026. Dates are serialized as
MySQL DATETIME strings with milliseconds using UTC calendar arithmetic.

A customer has one platform account and can shop at stores in different
tenants. Each order and event uses the tenant of its store. Each customer
has two addresses with one default. The sample models order headers only.
Event types are synthetic activity labels and do not imply a one-to-one
relationship between purchase events and orders.

## Offline checks

From the repository root, run the following without starting MySQL.

```bash
node --test --test-isolation=none database/tests/feature4-data.test.mjs
node database/experiments/feature4-environment.mjs --test-parser
```

The [tests](../../../database/tests/feature4-data.test.mjs) pin seed 42
results, check reproducibility across batch sizes, vary the seed, exercise
uneven counts, reject invalid configurations and check record relationships.

Expected values calculated offline for the default dataset include

- Ten orders in each of the six statuses.
- Non-cancelled order amounts of ILS 7947.86 and USD 5417.76. Pending orders
  contribute to these amounts. These are not confirmed payment totals.
- 59 page views, 93 product views, 55 searches, 32 cart additions,
  32 checkout starts and 29 purchases across 132 active calendar days.

The exported `batches(options)` iterator accepts overrides for the seven
table counts, `seed` and `batchSize`. Seed values are unsigned 32-bit integers.
Counts must be positive 32-bit integers. Stores must cover tenants, users
must cover customers and there must be at least one address per customer.
Batches contain at most 100 rows by default and can be configured from 1 to
1000. A seeded integer generator and direct parent-ID calculations avoid
keeping the full dataset in memory. Only small offline tests collect all rows.
Amounts are computed in integer cents and emitted as decimal strings.

## Disposable MySQL check • separate execution

After approval, follow the [environment requirements](environment.md) and run
this command in a local WSL terminal from the repository root.

```bash
node database/experiments/feature4-environment.mjs --check-data
```

This mode accepts no overrides. It creates its own empty instance using the
same private socket, network isolation, schema fingerprint and metadata checks
as the environment check. It rechecks the selected schema
`matjari_feature4_bench` and foreign key enforcement before starting one
transaction. It never accepts a connection from the command line or environment.

The runner inserts the seven tables in dependency order with bound values.
It checks exact counts across all 17 tables, parent links, store ownership,
cross-tenant shopping, default addresses, date bounds, order currency and
amounts. It compares grouped SQL results with in-memory order status and
event type counts and exact per-currency sums. The loader has no commit path.

The transaction's finally block rolls back even on assertion failure and checks
that every application table is empty. The existing environment cleanup then
stops its child process and handles its private workspace. A successful run
requires the data verification, rollback verification and cleanup confirmations
and a zero exit code. Treat an interrupted run or a connection failure as
unverified. Follow the environment recovery instructions if cleanup is uncertain.

This small transaction does not measure bulk loading throughput or establish
large-scale performance. A larger campaign needs separately reviewed limits,
transaction sizing and storage budgets.
