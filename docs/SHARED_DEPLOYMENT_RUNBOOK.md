# Shared deployment runbook

How to run the full Matjari website on `matjari_shared`. The website, API and Redis run on Marah's computer. Only MySQL is on Alaa's.

## State of the shared server

Read on 2026-12-28 with Marah's account, before the final load. The data row was updated from the [counts taken after the load](db102/database-completion/evidence/shared-final-counts.txt).

| Item | Found |
| --- | --- |
| Server | `alaadere`, MySQL 8.0.46, up to 300 connections, clock on EET |
| Migrations | 001, 002, 003 and 005 to 011 are applied and match the repository files. 004 (two indexes) is missing |
| Marah's rights on `matjari_shared` | SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES, CREATE TEMPORARY TABLES |
| Missing rights of Marah's account | PROCESS, and SELECT on `performance_schema.data_lock_waits`. The separate monitoring account has them, see [For Alaa](#for-alaa) |
| Data | 150,003 users, 1,000 stores, 200 businesses, 12,002 products, 10,000,001 orders and 40,000,005 events |
| Administrators | One active `platform_admin` account |
| Redis on Alaa's computer | Not reachable, and not needed |

## Before the first start with writes

1. **Agree on a time with Shorouq.** The site adds rows to `users`, `orders`, `events` and other tables, which can change the results of a running experiment, measurement or backup. **Keep the site in `read` mode, or stopped, during the [final measurements](db102/final/FINAL-DATASET.md).**
2. **Have a recent backup** of `matjari_shared`. The backup after the final load was still pending when the [storage record](db102/database-completion/evidence/shared-storage.txt) was written.
3. **Know the administrator's password**, or agree with the team which account becomes administrator.

## Start (Marah)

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

The site allows five sign-in attempts per visitor in 15 minutes, successful ones included. Restarting the API clears the count.

## Let teammates open it (optional, not tested yet)

```bash
tailscale serve --bg --https=8443 http://127.0.0.1:15000
tailscale serve status            # shows the private address
tailscale serve --https=8443 off  # stops sharing
```

Use `serve`, not `funnel`: funnel would publish the site on the internet.

## For Alaa

**Already done, according to the [project README](../README.md#monitoring-and-alerts):** the account `matjari_monitor` exists and the live dashboard uses it. The steps are kept for a new server. One file, about a minute, no restart:

```bash
sudo mysql < apps/api/docs/monitoring-grants.sql
```

It creates a monitoring account and prints its password once. Alaa sends that password to Marah privately. Marah saves it without showing it on screen, then restarts the site:

```bash
( umask 077; read -rsp 'Monitoring password: ' p && printf %s "$p" > ~/.config/matjari-shared/monitor-password )
```

Without this account, Monitoring shows throughput, connections and lock waits with Marah's account. Deadlocks and the longest transaction stay empty.

Later, and not needed for the demonstration: a separate API account with fewer rights than Marah's. The list is `apps/api/docs/runtime-grants.sql`, with the account named `matjari_api` and the search outbox line added.

## Migration 004 (optional)

No page needs it. It adds an index to `audit_logs` and one to `stores`. Marah's account can apply it, but it changes what the final measurements compare, so apply it either before the baseline or after the last measurement.

```bash
mysql -h <address> -u marah -p matjari_shared < database/migrations/004_proposed_db102_query_indexes.sql
```

## When something stops

| What happens | What the site does | What to do |
| --- | --- | --- |
| Redis stops | Signed-in pages answer 503, public pages work | `infrastructure/redis/start.sh`. The API reconnects; sessions and sign-outs are kept |
| MySQL or Tailscale stops | `/api/health` answers 503 | Nothing on Marah's side. The API reconnects when MySQL is back |
| API stops | The site is offline | Start it again. Monitoring history and alerts begin again from empty |
| Times are one hour off after a clock change | | Restart the API. It reads the EET offset at the start |

**Go back to read-only:** Ctrl+C, then `run-shared.sh read`. Rows already written stay.

**Durability:** the shared server runs with `innodb_flush_log_at_trx_commit = 2`. If Alaa's computer loses power, about the last second of orders can be lost. That is Alaa's and Shorouq's decision.

## Check it without the shared server

```bash
bash apps/api/scripts/verify-shared-deployment.sh
```

About a minute. It starts a private MySQL 8.0.46 and Redis, runs every workflow above through the same entry point, stops and restarts both servers, and removes them. It needs podman.
