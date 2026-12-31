# Deploying proposal 020: daily order totals

**Status: proposal. Tested on private servers and on a disposable full-scale database, never on `matjari_shared`.** Design and reduced-scale results are in the [evidence](../../../docs/db102/final/evidence/advanced-report-optimization/README.md), and the full-scale results in the [evaluation](../../../docs/db102/final/evidence/full-scale-migration-020/README.md).

020 adds four small tables, three triggers on `orders`, two on `order_items`, and one function. It changes no existing table, row or index. The API answers the same with and without it, so code and schema can be deployed in either order.

## Needed

| | Role |
|---|---|
| An administrator account for `apply` and `rollback`. With binary logging, MySQL lets only such an account create triggers. It becomes their `DEFINER`: **if it is ever deleted, no order can be written** | Administrator |
| A rehearsal of all steps on a restored copy of the complete backup. On the [disposable full-scale database](../../../docs/db102/final/evidence/full-scale-migration-020/README.md) the first fill took 213.472 s. The storage and the write overhead at that size are not quantified | Operator, administrator |
| A tested backup, free disk space, and no long open transaction | Administrator |
| An account for the maintenance, with the rights in [020_grants.sql](020_grants.sql) | Administrator grants, operator runs |
| Migrations 017, reduced 016 and 018 in place. The script checks the index it needs | |

## Steps

Set `FINAL_DB_*` for the administrator and `DERIVED_DB_*` for the maintenance account, as in [RELEASE-50M.md](../../../docs/db102/final/RELEASE-50M.md#deployment). Stop the site. Go on only when a step reports success.

```sh
R=database/releases/advanced-report-optimization/release.sh
$R preflight                                   # "No blocking finding."
$R apply --approved                            # "020: applied", "totals NOT in use"
# The administrator runs 020_grants.sql with the real account names
node apps/api/scripts/derived-data.mjs rebuild --approved orders   # first fill
node apps/api/scripts/derived-data.mjs verify  --approved orders   # "ready":true, "reason":null, "differences":[]
$R status                                      # "totals in use"
```

- `apply` runs every check of `preflight` itself and stops at a blocking one, also when it is called directly. It never starts from a partial state.
- **Use only `release.sh`.** A program that sends the whole SQL file at once stores a semicolon at the end of each trigger, and `mysqldump` then writes a backup that cannot be restored. `rebuild` refuses such triggers.
- Run the first fill on the server itself or close to it: every daily row travels to the script and back.

## Interrupted steps

After a failure or a lost connection, wait 10 seconds and run `status`. The server may still finish the last statement.

| State | What to do |
|---|---|
| `absent` | Nothing is left. Start again |
| `partial` | Run `rollback --approved`. It removes the parts that exist |
| `applied` | Continue with the next step |

Orders can be written and reports are correct after every single statement of `apply` and `rollback`.

An object belongs to 020 only if it has the name **and the mark** of 020: the comment `Matjari proposal 020` on tables and the function, and the right table and target for triggers. If anything else has one of the names, `apply` and `rollback` name it, stop and change nothing. Do not run `020_rollback.sql` directly, because it does not check this.

## When does the API use the totals?

Only while all five triggers have existed without a break since the last `rebuild`. The API checks this in the snapshot of each report. Otherwise it reads `orders`, as before 020: correct, but slow.

While 020 is not deployed, each running API asks for its tables at most once a minute and remembers the answer, so that reports cause no failed statements. After `apply` and `rebuild` the reports may therefore read `orders` for up to one more minute. Switching the totals off is never delayed: once the tables exist, every report checks them.

| Situation | What happens |
|---|---|
| A trigger is dropped, replaced, or dropped and created again | The next report reads `orders` |
| `order_items` are updated or deleted, for example to delete an order | Totals are switched off in the same transaction |
| A backup is restored | The restored database reads `orders` until a `rebuild` |
| The function, the rights or the tables are missing | Reports read `orders` |
| The creator of the triggers is deleted | Orders fail with an error. Reports read `orders` |
| **`TRUNCATE` of `orders` or `order_items`** | **Not noticed: totals are wrong.** Run `invalidate` before and `rebuild` after it |
| **An item is added to an order that already exists** | **Not noticed: product sales may be wrong.** Same procedure. The application never does this |

## Maintenance

| Command, with `--approved orders` | Writes | Purpose |
|---|---|---|
| `refresh` | Daily rows | Every 15 minutes. Moves pending changes. Fails and changes nothing while the totals are not in use |
| `verify` | **Nothing** | Weekly and after every manual change. Compares all daily rows with `orders` and `order_items` |
| `rebuild` | Everything | First fill, and the only repair |
| `invalidate` | One value | Switches the totals off until the next `rebuild` |

- `verify` runs in a read-only transaction and needs no right to write. It ends with exit code 1 if rows differ, the totals are not in use, or a trigger is not the released one. `reason` says why. It does **not** switch wrong totals off: do that with `invalidate`, then `rebuild`.
- **Watch the exit code of `refresh`.** Exit code 1 usually means that reports are slow until someone runs `rebuild`. Nothing repairs itself.
- Without `refresh`, reports stay correct but become slower.

## Locks

| Situation | What happens |
|---|---|
| `apply` or `rollback` while a transaction on `orders` is open | Creating or dropping a trigger waits, and new orders wait behind it. After 10 s it gives up. See "Interrupted steps" |
| `rebuild` | One long read transaction. It takes no locks on `orders`; orders continue. Whoever updates or deletes `order_items` meanwhile waits for its end, or fails after `innodb_lock_wait_timeout`. An interrupted rebuild leaves nothing behind |
| `refresh` | Short transactions of at most 5,000 changes. Orders and reports continue |
| Bulk load of orders | Works, but every order adds a change. Orders and their items must be in the same transaction |

## Replication, shards and schema tools

- **Replication.** `apply` requires `binlog_format=ROW`. Triggers then run only on the source; the replica receives their rows. Run `release.sh` on the source only; it refuses a read-only server. If a trigger is missing on a replica, only that replica reads `orders`. After its promotion, run `rebuild` there.
- **Shards by tenant.** Every key of the daily tables starts with tenant and store. Each shard needs its own 020 and its own `refresh`. A tenant may be copied into a shard that is in use, with orders and items in one transaction. Deleting it from the old shard switches the totals there off: run `rebuild`. The admin overview must be added up over all shards, as without 020.
- **Schema tools.** `migrations.py` and `build.mjs` stop if 020 lies in `database/migrations/`. This is intended: the DDL writer does not support triggers or functions. Before moving it there, extend the DDL writer and `schema.config.json`.

## Rollback

```sh
$R rollback --approved
```

It drops the function first, so that reports read `orders`, then the triggers, then the tables. No order is changed. If it is interrupted, run it again.
