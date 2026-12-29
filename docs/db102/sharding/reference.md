# S4B.1 · Unsharded MySQL reference

[Canonical answers and inputs](evidence/s4b1.json) · [Baseline SQL](../../../database/experiments/sharding/reference.py) · [Independent calculation](../../../database/experiments/sharding/reference_cases.py)

One private MySQL 8.0.46 baseline accepted the pinned schema and 8,785 committed
records. The S3C.1 loader rechecked all 25 table counts, all 29 foreign keys,
money arithmetic and canonical contents before and after commit. The same verified
socket session then opened a read-only REPEATABLE READ transaction with a consistent
snapshot. No shards ran. The host process and socket fingerprint was unchanged after
shutdown. Independent inspection found zero remaining lab servers, sockets or runtime
roots, including their private PID files.

The adapter prepares only named SELECT templates with bound identifiers, dates,
statuses and integer limits. It verifies the baseline identity and session settings
before each statement. Order totals come directly from orders. Detail items and
payments use separate scoped reads. Non-cancelled orders contribute gross and average
sales, including unpaid orders. Paid sales use payment status independently. Counting
orders includes cancellations. The day filter includes the full stored calendar day.
The smoke scenarios use dates within 2026. This fixed catalog does not implement
arbitrary ranges through the maximum MySQL date.

The reference uses native unsharded COUNT(DISTINCT), AVG, GROUP BY and ordered
LIMIT/OFFSET queries. Python formats the result, assembles detail and page objects
and sums the returned status counts. Every answer was independently checked against
a separate record-level calculation with Decimal arithmetic. That check uses the same
verified synthetic input, with no S4A executor, merger or mock results. All 34 cases
agreed. The three negative cases encode scoped absence as a stable error object.
Names in product projections are synthetic item labels. Customer identifiers are
synthetic decimal strings. No shopper names, addresses, emails or credentials are saved.

## S4B.2 comparison contract

Pin the entire [JSON artifact](evidence/s4b1.json) by SHA-256 before using it.

```text
77c2e4789a501ad4bdf775d3b2c642b704aa6c776ad1b30f0b15341bc9284243
```

The digest of the ordered scenarios array is
`d5e2b25b8188840d667948cb29073e6688dd98bfa59e8f5ad70f1d5df04e1627`.
Replay each contract with its exact input only after separate approval. Compare
unique routed destinations with expected_shards. These destinations are predictions
derived from tenant parity or global scope, never baseline execution traces.
Compare the result alone with answer and answer_sha256. For the three foreign
resources, accept only the specific scope/resource rejection. Connection failures,
timeouts, identity failures and malformed responses must never count as denials.

Canonicalization uses compact UTF-8 JSON with recursively sorted object keys,
unchanged array order, no trailing newline and no ASCII escaping. Monetary strings
have two decimal places, timestamps use millisecond precision, IDs and counts remain
decimal strings and missing cursors are JSON null. The file digest covers the entire
pretty-printed artifact including its final newline. Individual answer digests exclude
routing traces and scenario metadata. The full daily answer contains 700 date/currency
groups. Top product ranks 10–12 tie at 80 units and resolve by ascending product ID.

## Reproduction

From the worktree root, the offline check requires no server.

```sh
cd database/experiments/sharding
python3 -B -m unittest discover -s tests -p test_reference.py
```

The next command starts MySQL directly on the host, which is blocked on the assessed machine.
Use the [container lab](isolated-lab.md#reproduce) equivalence run instead. Elsewhere, and only with
separate approval, the command from that directory
creates one private baseline, prints the verified reference on success and cleans
up. It takes no external SQL, credentials, target or workload parameters.

```sh
python3 -E -s -B reference.py --s4b1-baseline-only
```
