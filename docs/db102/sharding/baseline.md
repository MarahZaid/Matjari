# S3C.1 populated baseline

The [recorded run](evidence/s3c1.json) reconciled all 8,785 logical rows from the
[S3B manifest](evidence/s3b.json) on one disposable MySQL 8.0.46 instance. See the
[replay command](../../../database/experiments/sharding/README.md#s3c1-disposable-baseline-replay).
The report contains no fixture rows or connection details.

The loader pins the schema, generator and S3B evidence digests. It validates the
smoke stream before launch. The host and session identity checks precede table DDL.
The same private session verifies the empty schema, strict SQL mode, FK checks
and unique checks. Each window of at most 128 records is grouped by table in the
parent-first schema order. Server-side PREPARE uses placeholders. EXECUTE USING
binds session variables populated from hex-encoded UTF-8 or SQL NULL. Every
insert must report the expected affected count and zero warnings.

One InnoDB transaction covers all fixture inserts. Validation runs before commit
and again after commit. A pre-commit failure triggers rollback on the verified
session or rollback through disconnect. DDL precedes the transaction. The owned
runtime is removed on exit.

## Comparison rules

All 25 table counts come from COUNT(*), including 11 empty tables. Readback uses
bounded groups of primary keys, rejects missing or repeated keys and restores the
original fixture emission and field order. Every column comes from the database.
SQL NULL is distinct from an empty string. Unsigned BIGINT values remain decimal
strings. Smaller integer fields use JSON integers. Exact decimal values are formatted
to two places and timestamps to timezone-free millisecond precision, rejecting lossy
conversions. JSON event metadata is parsed and serialized in the S3B key order
without optional whitespace. Compact UTF-8 JSON lines feed per-table and aggregate
SHA-256 hashes. Raw wire formatting is outside this comparison.

The baseline matched all stored digests before and after commit. The readback
included 32,271 BIGINT field occurrences above the JavaScript safe integer limit
and 7,056 DECIMAL fields. These include repeated foreign keys. Anti-joins
checked all 29 declared foreign keys with nullable-key semantics. Additional
checks covered line amounts, subtotal, shipping, currencies and one matching
payment per order. This run establishes the baseline only. It does not verify
populated shards, restart durability or larger datasets.
