# P2.4 local product schema verification

The operator reported that proposals 005–007 applied successfully on local MySQL 8.0.46 and that post-migration definitions matched the proposals. The recorded post-migration suite passed all 61 assertions with zero failures and zero unexpected errors. The runner reads metadata and exercises the existing schema with fixture DML.

Run from the repository root in WSL using the same authorized local socket access as the migration:

```bash
sudo -v && python3 -B database/experiments/test-product-schema.py --sudo-mysql
```

The runner uses Python's standard library and the installed MySQL CLI. The Python process runs as your WSL user and calls `sudo -n` only for the MySQL client. If the configured `matjari-local` login path works, the same runner also supports it when invoked without `--sudo-mysql`. The socket and database are fixed to `/run/mysqld/mysqld.sock` and `matjari_dev`. Before fixture creation the runner checks the server identity, MySQL version, strict SQL mode, foreign key enforcement, and the migrated definitions. It exits on a failed prerequisite.

| Area | Expected result |
|---|---|
| Schema | Four InnoDB tables match the expected column, CHECK, index, and scoped FK metadata. Raw table definitions are captured. |
| Products | Valid SKU and exact price succeed. Invalid alphabet, whitespace, length and active values fail. A duplicate SKU fails within one store and succeeds across stores. |
| Product media | Tenant and store mismatches fail. Positions 1–5 succeed, and positions outside the range or already occupied fail. Sizes 1 and 262,144 succeed, and 0 and 262,145 fail. Incorrect MIME types, casing and trailing spaces fail. Product deletion cascades to media inside a transaction that rolls back. |
| Concurrent media | One session holds an uncommitted position-5 insert while another session attempts the same insert. Evidence includes both connection IDs, timestamps showing overlapping activity, the duplicate-key error, and the resulting single row at position 5. |
| Stock and movements | Signed deltas of ±4,294,967,295 round-trip. Zero deltas, unsigned range violations, excess reservations, reductions below reserved stock, and foreign key violations fail. Inventory and movement history restrict product deletion. |

Each run writes `docs/db102/evidence/p24-<run-id>.json` with the execution environment, SQL used, expected and actual outcomes, MySQL errors, cleanup status, and counts. A failed test, SQL setup error, or failed cleanup produces a nonzero exit code. If authentication or preflight fails, the report describes the blocker without creating fixtures.

The Ubuntu MySQL 8.0.46 client rejects `--no-login-paths`. In sudo mode the runner uses `--no-defaults`, points the login-file lookup at `/dev/null` after sudo, and clears the inherited `MYSQL_PWD` for the client process. Each rerun writes a new evidence file and preserves the failed run.

Fixture tenants, stores, and products carry a unique run marker. Most cases use uncommitted transactions, which roll back on disconnect. The runner removes committed fixture rows in dependency order in a final transaction, matching both the run marker and tenant/store slugs. Product media is removed by the scoped cascade. If cleanup fails or the process is forcibly killed, preserve the evidence and use the run marker and recorded SQL to verify the fixture rows before deleting them. Insert attempts may consume auto-increment values.

Image tests use synthetic BLOB bytes and verify database bounds, not WebP decoding. MySQL 8.4 execution is deferred.

## Measured result and completion assessment

| Item | Recorded result |
|---|---|
| Run | 8 December 2026, 21:10:12–21:10:22 UTC |
| Target | `matjari_dev` on `DESKTOP-FEQILQQ`, Unix socket reported by the server as `/var/run/mysqld/mysqld.sock` |
| Server | MySQL `8.0.46-0ubuntu0.24.04.6`, InnoDB, `REPEATABLE-READ`, `STRICT_TRANS_TABLES`, session FK checks enabled |
| Assertions | **61 passed, 0 failed, 0 unexpected errors** |
| Cleanup | The fixture-scoped delete transaction exited successfully. The post-cleanup query returned **0 tenants, 0 stores, 0 products** for this run. |

The migration applications were reported separately by the operator. The test runner executed no DDL. Review of the JSON independently reconciled all 61 distinct assertion entries against their recorded outputs, error codes and, where specified, constraint names. The result is a pass for the local post-migration database suite.

- **005** created the expected InnoDB media table, millisecond timestamps, composite product FK with cascade, and unique scope/position key. The enforced checks restrict positions to 1–5, stored size to 1–262,144 bytes, and MIME metadata to exact lowercase `image/webp`.
- **006** left a signed `BIGINT NOT NULL` delta, the original four movement types, both FKs, five BTREE indexes, and the enforced nonzero check. The two unsigned inventory quantities and the reservation check remain present.
- **007** preserved product collation, the per-store SKU unique key, nullable `image_url`, exact nonnegative pricing, and both product FKs. The new enforced checks constrain SKU format and the `active` domain.

### Concurrency and cleanup

Session **78** inserted position 5 in an open transaction and held it while session **79** began its competing statement sequence. Session 79 recorded its server timestamp at **23:10:17.465193**, before session 78's pre-commit marker at **23:10:21.382134**. Session 78 committed successfully with client exit code 0. Session 79 exited with error **1062**, SQLSTATE **23000**, on `uq_product_media_scope_position`. The subsequent query found one row at position 5 and the ordered list was exactly 1–5. The timestamps establish overlap in the session sequences. They do not measure time spent waiting on an InnoDB lock or prove fairness under load.

The cleanup count directly checks the run's tenant, store, and product fixtures. No remaining fixtures are indicated by the evidence. Committed media removal follows from the verified cascade and successful product removal. The stock and movement cases used uncommitted transactions that ended on disconnect. The runner did not independently count child rows after cleanup. Inserts can consume auto-increment values even after rollback.

### Coverage limits and follow-up

- The suite verifies insert validation and a stock update below the reserved quantity. It does not exercise SKU or active-field updates, category assignment/deletion, cart and order deletion blockers, or failures under differing SQL modes.
- The competition test covers one orchestrated same-position race. It does not inspect lock-wait instrumentation, test concurrent reordering/replacement, or cover stock races and deletion races.
- The position-5 and successful cascade outcomes are checked by queries. The valid maximum-stock test infers the preceding insert succeeded from the subsequent restrictive-FK error. A separate exact-value readback would strengthen that boundary test.
- The schema verifier checks key column sequences and FK actions, with full definitions retained in evidence. Its set comparison can collapse duplicate indexes with identical definitions, and its column assertion checks selected definitions rather than all columns. The raw local DDL shows the expected five movement indexes and two media indexes.
- Product creation with inventory, movements and audit in one transaction, SKU normalization, image decoding/transcoding, media management, seller authorization, catalog visibility, and safe application-level stock and deletion workflows have yet to be implemented or tested. Storage tests used synthetic bytes. The database does not validate that those bytes are WebP.
- The P2.4 suite did not execute on MySQL 8.4. Shared deployment remains a separate approval.

### Execution history

- [Successful P2.4 run](evidence/p24-cfc5f1e26ea64e0d8b25052e2ce4abe3.json)
- [Earlier unsuccessful run](evidence/p24-5094fbd41464404cbce400c04d57df15.json) and [earlier unsuccessful run](evidence/p24-a4e8daafb3314b998d288ce1de4a7052.json). Both stopped on the unsupported CLI flag before creating fixtures or running assertions.
- [P2.5 deployment plan](product-schema-deployment.md)
