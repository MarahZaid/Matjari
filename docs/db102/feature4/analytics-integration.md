# Feature 4 Analytics • Local MySQL integration

This opt-in harness tests the Express API with real MySQL. It is separate from
the mocked API suite. Run it from the repository root in an interactive WSL
Bash terminal with the API's existing Node dependencies. No migration, seed
import, separate API server or frontend server is needed.

## Fixed target

| Setting | Required value |
| --- | --- |
| Socket | `/var/run/mysqld/mysqld.sock` |
| Database | `matjari_alaa_dev` |
| MySQL account | `alaa_dev_api@localhost` |
| Development preflight version | MySQL 8.0.46 |
| Tables | InnoDB tenants, users, tenant_memberships, stores, customers, orders, events |

Use an isolated local instance with no replication to other environments.
Keep schema changes and other fixture runs paused. The account must be scoped
to this development schema. The harness uses SELECT and temporary transactional
INSERT operations. It does not require administrative credentials.

The target is fixed in [the script](../../../apps/api/scripts/test-analytics-mysql.mjs).
There are no connection overrides, dotenv loading, TCP fallback or pool.
Enter the development password at the hidden terminal prompt. Do not put
credentials in commands, files, chat or logs. Use a private terminal without
tracing, request logging or diagnostic capture. The script keeps generated
passwords, the signing secret and tokens in memory. It uses a bcrypt hash in
the temporary users table.

## Independent trigger review

The local operator reported a privileged check as `root@localhost` on
`matjari_alaa_dev` with zero triggers. The application account lacks TRIGGER
privileges, so its own empty result cannot establish absence. Reconfirm
independently if the schema or instance may have changed. In an existing
privileged local session already connected to the development database, first
run these read-only checks.

```sql
START TRANSACTION READ ONLY;
SELECT DATABASE(), CURRENT_USER();
```

Stop and roll back if the database is not exactly `matjari_alaa_dev` or the
reviewer lacks full trigger visibility. Otherwise run the following.

```sql
SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, EVENT_MANIPULATION, ACTION_TIMING
FROM information_schema.TRIGGERS
WHERE TRIGGER_SCHEMA = 'matjari_alaa_dev';
ROLLBACK;
```

Do not proceed with fixtures if any trigger exists or visibility is uncertain.
Never use that administrative connection for the harness. The confirmation
flag records operator intent for this invocation only.

## 1. Read-only preflight

```bash
node apps/api/scripts/test-analytics-mysql.mjs --preflight
```

This mode uses a read-only transaction and rolls it back. Before application
table access it checks the exact selected schema and authenticated account,
foreign key enforcement and ONLY_FULL_GROUP_BY. It checks column availability,
InnoDB base tables, required foreign key column mappings, external foreign keys
on the seven tables and visible triggers. It looks for an unused interval from
January 31 through February 6 in 2001, 2002 or 2003 across customer registration,
order placement and event time. If all candidates contain data it stops.
No application server starts in this mode.

Stop on any failure. Check local socket access, identity, schema compatibility
and privileges with the database owner. Do not change the target or relax
constraints to force a pass.

## 2. Temporary fixture run

Only after successful preflight, independent trigger review and approval for
temporary writes, run the following command.

```bash
node apps/api/scripts/test-analytics-mysql.mjs --run --confirm-trigger-review
```

After the hidden password prompt, the harness repeats preflight. To authorize
the inserts, enter exactly `ROLLBACK TEST matjari_alaa_dev` at the second
prompt. Any other input stops the run. The script repeats the safety checks
and interval selection inside a repeatable-read transaction before inserting.

The 17 synthetic rows comprise two active application users, one tenant,
two stores, one customer, five orders and six events. Random email addresses,
slugs and checkout references avoid collisions. Generated IDs link customers
to users and stores to the fixture tenant. The admin needs no tenant membership.
Order headers match store currencies and carry nonnegative amounts. This tests
analytics independently of checkout, inventory, order items and payment processing.

A temporary server listens on a random loopback port. A private per-run header
and route allowlist restrict requests to login, session and the three analytics
routes. Express receives only an adapter for reviewed parameterized SELECTs
on the same transaction-bound connection. Ordinary external API processes
cannot see these uncommitted fixtures. A changed SQL shape fails closed.

## Assertions

| Check | Expected outcome |
| --- | --- |
| Real bcrypt login and JWT | Admin and customer login succeed, admin session verified |
| All three endpoints | Missing or invalid token 401, customer 403, invalid or reversed dates 400 |
| February 1–5 overview | 1 customer, 5 orders, one each pending, confirmed, shipped, delivered and cancelled |
| Sales | ILS `250.75` and USD `125.50` as strings. Excludes cancelled USD `999.00`. Includes unpaid pending orders |
| Event types | 2 add_to_cart, 3 product_view, 1 purchase |
| Daily activity | 2, 0, 3, 0, 1 with consecutive dates |
| Boundary and empty ranges | Includes midnight and final millisecond. Previous day empty, last day isolated |
| Trends windows | 30 UTC calendar days by default, 90 accepted, 91 rejected |

Expected values come from the fixture definitions. The SQL must work under
the existing SQL mode, including ENUM ordering, decimal string conversion,
DATE_ADD parameter binding and DATE_FORMAT grouping. Stored DATETIME calendar
values are used directly. Their timezone convention is unverified.

## Rollback and limitations

The server shuts down before the transaction's unconditional rollback. A new
read-only transaction on the same connection rechecks identity and looks up
each captured table and ID. A successful run must exit zero and verify all 17
rows absent. A cleanup pass after an earlier test failure still means the run
failed. Preflight alone does not verify endpoint behavior.

If rollback, connectivity or verification fails, treat cleanup as unverified.
Stop and inspect the isolated instance with the owner before retrying.
No automatic DELETE, counter reset or repair is attempted. Process termination
can bypass the final checks. InnoDB normally rolls back an open transaction
on disconnect, but auto-increment gaps may remain even after successful rollback.
This is a functional API test. Browser rendering, large-data query plans and
production performance require separate verification.
