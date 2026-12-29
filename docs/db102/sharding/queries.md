# S4A · Offline routing and analytics

[Query catalog](../../../database/experiments/sharding/queries.mjs) ·
[Session routing](../../../database/experiments/sharding/routed.mjs) ·
[Merge functions](../../../database/experiments/sharding/analytics.mjs) ·
[Regression tests](../../../database/experiments/sharding/tests/queries.test.mjs)

The catalog models representative reads from `apps/api/src/orders.js`,
`merchant.js`, `products.js`, `inventory.js` and `analytics.js`. The workload
reference is `database/experiments/t01-t05/workload.mjs`. Production authentication,
HTTP response formatting, previews, media and mutable checkout remain outside the lab.
S4A has no database adapter. No SQL was executed.

## Contract

`createReader({sessions, verify, execute, timeoutMs})` returns an async
`read(name, args)` that resolves to `{result, trace}`. Trace entries contain only
shard number, statement key and returned row count. The caller supplies authenticated
actor IDs, an authorized customer ID or platform permissions as appropriate. The
experimental reader is internal and cannot validate JWTs or authorize a platform admin.

All IDs must be canonical positive decimal strings through 18446744073709551615.
The caller cannot supply SQL, identifiers, database names or a routing override.
Tenant operations use the existing BigInt router. The active user must have an owner
or seller membership in an active tenant. Store requests also check the scoped store.
Each subsequent local statement repeats tenant and applicable store predicates.
The scope check and all dependent reads require the same pinned session and should
share a consistent read snapshot. Missing resources and foreign resources both fail.

| Local name | Inputs and output |
|---|---|
| merchantHistory | tenantId, userId, storeId. Descending order IDs with optional status, exclusive cursor and limit. |
| merchantSales | Same scope and explicit from/to, 1–366 inclusive days. Currency/status groups count every order. Gross excludes cancellations. Paid uses payment_status equal to paid independently. |
| products | Same scope. Ascending product ID, optional exclusive cursor or exact productId. Scoped left inventory join preserves missing balances. Available equals on-hand minus reserved. |
| orderDetail | Same scope and orderId. Separate header, ordered items and payments avoid multiplying amounts. Payments join the scoped order. |
| tenantEvents | tenantId, userId and optional range. Raw event counts by type across that tenant's stores, including tenant-only events. |

Dates use valid YYYY-MM-DD strings and stored calendar days without zone conversion.
The lower bound is inclusive and the upper bound is midnight after the last day,
omitted for 9999-12-31. Merchant sales requires explicit dates for reproducibility.
Other dated reads permit either bound independently. Histories use cursor and status
instead of date filters. Page sizes are integers from 1 to 100, default 20.

## Two-shard reads

| Global name | Exact merge |
|---|---|
| orderCounts | Sum counts including cancelled orders by status and overall. Use schema enum ordering. |
| revenue | Sum non-cancelled order totals including shipping per currency. Pending and unpaid orders still contribute. |
| daily | Group by placement day and currency. Count all orders and sum non-cancelled amounts. Preserve zero gross for cancellation-only groups. |
| averageOrder | Per currency, add non-cancelled gross cents and eligible counts across shards. Divide once, rounding half up to two places. Omit currencies with no eligible orders. |
| topProducts | Non-cancelled line quantities and line sales by product and currency with the current product name. Sort units descending, numeric product ID ascending, currency ascending. Default ten. |
| customerHistory | Authorized customerId plus optional status, cursor and limit. Merge orders by numeric ID descending. |
| distinctBuyers | Union distinct customer IDs from non-cancelled orders. This experiment defines purchasing consistently with gross sales. Count each shopper once. |
| eventCounts | Sum by ownership and event type on stored event days. Reject global event groups from shard1. Use raw events because platform rollups lack ownership. |

Revenue is a sales metric and does not imply collected funds. Monetary values use
two decimal places throughout the approved schema. All aggregate counts and amounts
are returned as strings. BigInt arithmetic avoids floating-point conversions. For
example, 100 orders totaling 10000.00 and 10 totaling 2000.00 yield 109.09 per order.
No cross-currency total is formed. Replicated reference tables contribute no global counts.

Products have one tenant owner and globally unique IDs under S3C.2, so each product
and currency group is complete on one shard. Fetch the first offset + limit groups
from each, then sort and slice once globally. Offset is bounded to 100000. Duplicate
product/currency candidates fail. Histories fetch limit + 1 per shard, then apply one
global cut. A non-null nextCursor is the last returned ID. Stable paging assumes a
fixed dataset. Distinct buyer sets require memory proportional to unique customers.
The smoke data uses ASCII currency and event labels. Broader collation and changing
dataset semantics require separate validation.

## Session boundary and failures

The trusted bridge owns opaque handles in a Map keyed by 0 and 1. The reader copies
that registry. It never opens a connection, reads configuration or uses a baseline.
For each handle `verify(handle, signal)` must independently revalidate the S3C.2
private process, listener and same SQL session. Its receipt contains verified=true,
transport=private-unix, shard, database (t06_lab_even or t06_lab_odd) and a stable
unique identity string tied to the server and session. Attestations are checked
before and after each dispatch. A plain session description is insufficient.
The injected verifier and executor are trusted code. Tests simulate this boundary.
A live bridge must never take attestations from request data.

`execute(handle, statement, signal)` must bind the frozen statement's params, preserve
IDs, counts and decimals as text, and return all columns using the exact aliases.
Every cell is a string except nullable inventory fields. Return
`{identity, shard, key, complete, rowCount, rows}` only after consuming the full
result. Numeric limits must bind as integers. The bridge must report errors and
truncation honestly. A legitimate empty result is valid. Missing rows cannot be
detected if a faulty adapter falsely certifies a truncated result as complete.

Both global responses must succeed. Missing handles, unexpected identities, SQL
errors, incomplete frames and malformed rows reject the operation. Each bridge call
has a 10-second default deadline. Timeout aborts the signal and prevents further use
of that shard by the reader. A live adapter must tear down expired sessions. Use one
reader per isolated session pair and serialize operations on each connection.

## Completed S4B verification

The [independent baseline](reference.md) and [real routed replay](equivalence.md)
verified the fixed smoke scenarios using separate read-only snapshots on
committed data. [Failure simulations](failure.md) use fake sessions.
