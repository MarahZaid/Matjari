# Shared deployment runbook

How to run the full Matjari website on `matjari_shared`. The website, API and Redis run on the operator's computer. Only MySQL runs on the database server, which the database administrator manages.

## State of the shared server

Read on 2026-12-28 with the operator's account, before the final load. The data row comes from the [counts taken after the load](db102/database-completion/evidence/shared-final-counts.txt), and the migrations from the [record after the release](db102/final/evidence/final-50m/release/schema-after.json) of the same evening. The present state was not read again. The [full-scale performance runs](db102/final/PERFORMANCE.md) and the [replication experiment](db102/t08/T08_FINAL_REPORT.md) of 30 and 31 December used separate copies and changed nothing on this server.

| Item | Found |
| --- | --- |
| Server | `alaadere`, MySQL 8.0.46, up to 300 connections, clock on EET |
| Migrations | Applied: 001, 002, 003, 005 to 011, 017, [reduced 016](../database/releases/final-50m/016_reduced_orders_report_indexes.sql) and 018. **Not applied:** 004, the original 016, 019 and proposal 020, which was [evaluated](db102/final/evidence/full-scale-migration-020/README.md) only on a disposable database. See the [ledger](../database/migration-ledger.md) |
| Daily event totals | Filled up to 2026-12-27. **No daily refresh is scheduled**, see [below](#daily-refresh-of-the-event-totals) |
| Backup | One after the load ([record](db102/database-completion/evidence/shared-post-load-backup.txt)). Its [full isolated restore](db102/database-completion/evidence/t07-full-restore.md) matched all 24 table counts and passed all five [logical integrity checks](db102/database-completion/evidence/t07-restored-logical-verification.txt). A [daily backup](db102/database-completion/evidence/t07-recurring-backup.txt) is scheduled at 02:00 server time, and an [unattended run](db102/database-completion/evidence/t07-cron-execution.txt) succeeded on 30 December 2026. Off-site storage is not set up |
| Operator's rights on `matjari_shared` | SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES, CREATE TEMPORARY TABLES |
| Missing rights of the operator's account | PROCESS, and SELECT on `performance_schema.data_lock_waits`. The separate monitoring account has them, see [monitoring account](#monitoring-account) |
| Data | 150,003 users, 1,000 stores, 200 businesses, 12,002 products, 10,000,001 orders and 40,000,005 events. Only 200 stores have generated orders, and 12,000 products are publicly visible ([explanation](db102/final/FINAL-DATASET.md#what-the-dataset-contains)) |
| Administrators | One active `platform_admin` account |
| Redis on the database server | Not reachable, and not needed |

## Before the first start with writes

1. **Agree on a time with the team.** The site adds rows to `users`, `orders`, `events` and other tables, which can change the results of a running experiment, measurement or backup. **Keep the site stopped during any repeated [measurement](db102/final/RELEASE-50M.md#after-measurement).**
2. **Have a recent backup** of `matjari_shared`. The backup after the final load [exists](db102/database-completion/evidence/shared-post-load-backup.txt), but it was recorded before 017, reduced 016 and 018 were applied. Its full restore and integrity checks [succeeded](../README.md#backup-and-recovery). Since 30 December 2026 a daily backup is scheduled. Check that the latest one completed.
3. **Know the administrator's password**, or agree with the team which account becomes administrator.

## Start

Needs Tailscale, podman and Node. Run from the repository root.

```bash
npm --prefix apps/api ci && npm --prefix apps/web ci     # first time only
bash apps/api/scripts/run-shared.sh read
```

Open <http://127.0.0.1:15000>. In this mode people can sign in, sign out and read. Every other change answers 403.

To answer searches with Elasticsearch and open the Kibana dashboards, put `MATJARI_SEARCH=1` before either command. It only reads the shared database. Details: [bonus](db102/bonus/README.md).

After the team agrees to writes, stop it with Ctrl+C and run:

```bash
SHARED_SITE_WRITES_APPROVED=1 bash apps/api/scripts/run-shared.sh site
```

The script takes the address and account from `apps/api/.env`, starts Redis, builds the website and checks the server's identity before it starts. Secrets are kept in `~/.config/matjari-shared` and `~/.config/matjari-redis`, readable only by you.

Check it in a second terminal. `mysql` and `redis` must both be `up`:

```bash
curl -s http://127.0.0.1:15000/api/health
```

## Walk through once

1. Register a customer, sign out, sign in.
2. On `/sell`, open a business. Edit the store and upload a cover.
3. Add a category and a product with stock and a photo.
4. With another customer: add an address, fill the cart, check out.
5. As the merchant, confirm the order and open Sales.
6. As the administrator, open Overview, Audit logs and Monitoring.

After a rebuild, visitors get the new version at the next page load. Browsers keep only files whose name contains a hash of their content, and photos for an hour. A photo that is replaced under the same name can therefore look old for up to an hour.

The site allows five sign-in attempts per visitor in 15 minutes, successful ones included. Restarting the API clears the count.

## Let teammates open it (optional, not tested yet)

```bash
tailscale serve --bg --https=8443 http://127.0.0.1:15000
tailscale serve status            # shows the private address
tailscale serve --https=8443 off  # stops sharing
```

Use `serve`, not `funnel`: funnel would publish the site on the internet.

## Monitoring account

**Already done, according to the [project README](../README.md#monitoring-and-alerts):** the account `matjari_monitor` exists and the live dashboard uses it. The steps are kept for a new server. One file, about a minute, no restart:

```bash
sudo mysql < apps/api/docs/monitoring-grants.sql
```

It creates a monitoring account and prints its password once. The administrator passes it to the operator privately. The operator saves it without showing it on screen, then restarts the site:

```bash
( umask 077; read -rsp 'Monitoring password: ' p && printf %s "$p" > ~/.config/matjari-shared/monitor-password )
```

Without this account, Monitoring shows throughput, connections and lock waits with the operator's account. Deadlocks and the longest transaction stay empty.

Later, and not needed for the demonstration: a separate API account with fewer rights than the operator's. The list is `apps/api/docs/runtime-grants.sql`, with the account named `matjari_api` and the search outbox line added.

## Daily refresh of the event totals

Migration 018 is in use, so the totals need a `refresh` once a day, after 01:00 server time. Without it the admin event reports stay correct but count more days directly from `events` and become slower. Set the `DERIVED_DB_*` variables as in the [release instructions](db102/final/RELEASE-50M.md#deployment), then:

```bash
node apps/api/scripts/derived-data.mjs refresh --approved events
```

This writes to the shared database, so it needs approval. No schedule is recorded yet.

## Migration 004 (optional)

No page needs it. It adds an index to `audit_logs` and one to `stores`. The operator's account can apply it, but the recorded measurements were made without it. If it is applied, note the date in the [ledger](../database/migration-ledger.md).

```bash
mysql -h <address> -u marah -p matjari_shared < database/migrations/004_proposed_db102_query_indexes.sql
```

## When something stops

| What happens | What the site does | What to do |
| --- | --- | --- |
| Redis stops | Signed-in pages answer 503, public pages work | `infrastructure/redis/start.sh`. The API reconnects; sessions and sign-outs are kept |
| MySQL or Tailscale stops | `/api/health` answers 503 | Nothing on the operator's side. The API reconnects when MySQL is back |
| API stops | The site is offline | Start it again. Monitoring history and alerts begin again from empty |
| Times are one hour off after a clock change | | Restart the API. It reads the EET offset at the start |

**Go back to read-only:** Ctrl+C, then `run-shared.sh read`. Rows already written stay.

**No replica:** the site has no standby server. The [replicated pair of T08](db102/t08/T08_FINAL_REPORT.md) is a separate experiment and must not be used as a fallback for this site.

**Durability:** the shared server runs with `innodb_flush_log_at_trx_commit = 2`. If the database server loses power, about the last second of orders can be lost. This is a decision of the database owner.

## Check it without the shared server

```bash
bash apps/api/scripts/verify-shared-deployment.sh
```

About a minute. It starts a private MySQL 8.0.46 and Redis, runs every workflow above through the same entry point, stops and restarts both servers, and removes them. It needs podman.
