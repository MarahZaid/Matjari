# Deploying proposal 020: daily order totals

**Status: proposal. Tested on private MySQL 8.0.46 servers only, never on `matjari_shared`.** Results and the recommendation are in the [evidence](../../../docs/db102/final/evidence/advanced-report-optimization/README.md).

020 adds four small tables and three triggers on `orders`. It changes no existing table, row or index. The API answers the same with and without it, so code and schema can be deployed in either order.

## Needed

| | Who |
|---|---|
| An administrator account for `apply` and `rollback`. With binary logging, MySQL lets only such an account create triggers. It becomes the `DEFINER`: **if it is ever deleted, no order can be written** | Alaa |
| A rehearsal of all steps on a restored copy of the complete backup. The duration of the first fill and the storage at 50M are not known yet | Marah, Alaa |
| A tested backup, free disk space, and no long open transaction | Alaa |
| An account for the maintenance, with the rights in [020_grants.sql](020_grants.sql) | Alaa grants, Marah runs |
| Migrations 017, reduced 016 and 018 in place. `preflight` checks the index it needs | |

## Steps

Set `FINAL_DB_*` for the administrator and `DERIVED_DB_*` for the maintenance account, as in [RELEASE-50M.md](../../../docs/db102/final/RELEASE-50M.md#deployment). Stop the site. Go on only when a step reports success.

```sh
R=database/releases/advanced-report-optimization/release.sh
$R preflight                                   # "No blocking finding."
$R apply --approved                            # "020: applied", "totals NOT in use"
# Alaa runs 020_grants.sql with the real account names
node apps/api/scripts/derived-data.mjs refresh --approved orders   # first fill
node apps/api/scripts/derived-data.mjs verify  --approved orders   # "ready":true and "differences":[]
$R status                                      # "totals in use"
```

Run the first fill on the server itself or close to it: every daily row travels to the script and back.

## Locks and risks

| Situation | What happens |
|---|---|
| `apply` while a transaction on `orders` is open | `CREATE TRIGGER` waits, and new orders wait behind it. After 10 s it gives up. Some objects may then exist; `rollback --approved` removes them |
| First fill or `rebuild` | One long read transaction. It takes no locks on `orders`; orders continue. Nothing is visible until it commits, and an interrupted fill leaves nothing behind |
| `refresh` | Short transactions of at most 5,000 changes. Orders and reports continue |
| `refresh` does not run | Reports stay exact but slow down as changes collect |
| A trigger is missing | Totals become wrong without a message until the next maintenance command, which then switches them off and fails. **Never drop a trigger without `rollback`** |
| `order_items` edited or deleted by hand, `TRUNCATE`, or data restored | Run `rebuild --approved orders`. The application never does this |
| Bulk load of orders | Works, but every order adds a change. Orders and their items must be in the same transaction |

## Maintenance

- `refresh --approved orders` every 15 minutes, for example with cron. It must be watched: a failure means that totals may have been switched off.
- `verify --approved orders` once a week and after every manual change. It reads `orders` and `order_items` completely.

## Rollback

```sh
$R rollback --approved
```

It switches the totals off, drops the triggers, then the tables. No order is changed. To switch the totals off without removing anything: `DELETE FROM order_totals_state`. The next `refresh` fills them again.
