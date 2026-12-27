# Shared integration runtime on the laptop

> For the full website on the shared database see the [shared deployment runbook](../SHARED_DEPLOYMENT_RUNBOOK.md). This page describes the earlier products and inventory setup with search.

## Preparation status

This is a separate deployment path for the laptop. Alaa's `matjari_shared` remains authoritative. Migrations 005–010 are already recorded as applied. The existing local Compose project, volumes, index, processes, and environment files are outside the shared runtime. No connection to Alaa, shared process startup, privilege change, backfill, or fixture write is part of preparation.

The shared Compose project is `matjari-search-shared`, with dedicated search and Kibana volumes and pinned 9.6.0 images. Elasticsearch binds `127.0.0.1:19200`, Kibana `127.0.0.1:15601`, and the combined website/API `127.0.0.1:15000`. All three ports had no reported listeners at preflight in WSL and Windows. Docker Engine 29.7.2 and Compose 5.3.1 were available. WSL had 7.7 GiB RAM and 5.5 GiB available, with 2 GiB swap. The engine reported about 7.7 GiB RAM and 8 CPUs. D: had about 796 GiB free and held the active Docker VHDX. C: had about 8.0 GiB free. Docker reported 9.41 GB of images, 2.125 GB of local volumes, and zero running containers at this check. Recheck memory headroom before startup, particularly if the two local 2 GiB-capped search services are later running. No host kernel setting was changed or reverified in the Docker engine during preparation.

[Shared Compose](../../infrastructure/search/compose.shared.yaml) · [Shared API entry point](../../apps/api/scripts/shared-api.mjs) · [Target checks](../../apps/api/src/search/shared-config.js) · [Shared frontend build](../../apps/web/scripts/build-shared.mjs) · [Migration ledger](../../database/migration-ledger.md)

## Gate 1 — Alaa and the team confirm the route and identities

Alaa confirms the Tailscale peer IP, DNS identity, exact port, expected `CURRENT_USER()` for each account, and shared MySQL release. Verify both the peer and the TCP route from the actual runtime. If WSL hands traffic to Windows, verify Windows' route for the pinned destination as well. Record the decision without credentials. The client pins a tailnet IPv4 destination and checks `matjari_shared`, `alaadere`, the approved release, account, port, FK state, expected session encryption, and the 009 columns before lending a connection to the application.

- **Recommended for the existing Windows-hosted Tailscale setup:** MySQL TLS on the private route. Alaa supplies an approved CA and the DNS name in the server certificate. The client uses that DNS name for certificate verification and dials the pinned IP. The team must still verify and approve the actual private route before setting `SHARED_DB_ROUTE_VERIFIED=1`.
- **Separately approved Tailscale-only alternative:** only a native Linux Tailscale runtime with an online matching peer DNS name, stable peer ID, and actual `tailscale0` route. The runner checks those before opening each socket and requires Alaa's pinned MySQL authentication RSA public key. It disables automatic public-key retrieval. This protects the supported password exchange but does not supply MySQL certificate identity or TLS. The Windows Tailscale executable is not a native WSL route. The separately verified interim WSL NAT route below is the alternative for this laptop. Stop if neither approved route can be verified.

### Database grant review for Alaa

Treat the following as the smallest **proposed role scopes** for the initial P&I website. Validate the column-level locking privileges on a disposable copy before using them on shared. Create named accounts restricted to the approved client origin, with individually generated secrets. Do not reuse the broad DBeaver account. No runtime identity needs DDL, GRANT, FILE, or schema-wide mutation privileges.

| Account | Proposed privileges on `matjari_shared` |
|---|---|
| `matjari_api` | SELECT on `users`, `tenants`, `tenant_memberships`, `stores`, `store_categories`, `store_media`, `categories`, `products`, `inventory`, `product_media`, `inventory_movements`, `inventory_adjustment_requests`, `cart_items`, `order_items`, and `product_search_outbox` for the startup projection check. INSERT on `categories`, `products`, `inventory`, `product_media`, `inventory_movements`, `inventory_adjustment_requests`, `audit_logs`, and `product_search_outbox`. UPDATE on `categories`, `products`, `inventory`, and `product_media`. DELETE on `categories`, `products`, `inventory`, and `product_media`. Review the additional locking-only requirements below. |
| `matjari_worker` | SELECT on `product_search_outbox`, SELECT on `products.search_revision` for startup, and UPDATE on outbox `state, lease_token, lease_expires_at, delivered_at, last_error_code, attempt_count, available_at`. No DELETE. |
| `matjari_rebuild` | SELECT on `products` and `product_search_outbox` only. Optionally narrow to the checked startup and rebuild projection columns after verifying the exact queries. |
| `matjari_maintenance` | Optional and separately approved. Same startup SELECT access as worker. Grant outbox UPDATE for dead-event replay or DELETE for retention only for the operation being run. Neither maintenance command is needed for first launch. |

MySQL `FOR UPDATE` additionally requires an eligible write or lock privilege. The API uses locking reads on authorization rows (`users`, `tenants`, `tenant_memberships`, `stores`), history checks (`inventory_movements`, `cart_items`, `order_items`), and receipts (`inventory_adjustment_requests`). Review whether a narrowly granted column-level UPDATE on each inspected table meets the server's check. Validate the exact statements with that identity before opening writes. Column grants still confer real write power. Do not grant table-wide UPDATE or DELETE on identity or history tables as a shortcut. The P&I entry point blocks registration and non-catalogue mutations. Administration, account provisioning, and Orders use their owners' approved workflows. The lock and grant details follow the [MySQL locking-read rules](https://dev.mysql.com/doc/refman/8.0/en/innodb-locking-reads.html).

## Gate 2 — Laptop operator provisions the separate search stack

After approval to provision these resources, open a new WSL shell at the repository root. First check that the shared Compose project, volumes and private directory are unused, and recheck the three ports, RAM, disk, Docker kernel requirements, and current Tailscale Serve configuration. Keep the local stack and local credential directory separate. For subsequent restarts reuse the matching shared private directory and volume.

```bash
set -euo pipefail
set +x
umask 077
export MATJARI_SHARED_SEARCH_DIR="$(mktemp -d "$HOME/matjari-shared.XXXXXXXX")"
mkdir "$MATJARI_SHARED_SEARCH_DIR/tls"
(
  cd "$MATJARI_SHARED_SEARCH_DIR"
  openssl req -x509 -newkey rsa:3072 -nodes -days 30 -sha256 \
    -subj '/CN=Matjari shared search CA' -keyout ca.key -out tls/ca.crt
  openssl req -new -newkey rsa:2048 -nodes -subj '/CN=localhost' \
    -keyout tls/search.key -out search.csr
  printf 'subjectAltName=DNS:localhost,DNS:elasticsearch,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' > search.ext
  openssl x509 -req -in search.csr -CA tls/ca.crt -CAkey ca.key \
    -CAcreateserial -out tls/search.crt -days 30 -sha256 -extfile search.ext
  printf '%s' "$(openssl rand -hex 32)" > elastic-password
)
docker compose -f infrastructure/search/compose.shared.yaml config --quiet
docker compose -f infrastructure/search/compose.shared.yaml up -d --wait elasticsearch
curl --fail --silent --show-error --cacert "$MATJARI_SHARED_SEARCH_DIR/tls/ca.crt" \
  --user elastic https://localhost:19200/
```

The final command prompts for the bootstrap password. Access it locally through your private secret store, without echoing it in a shared terminal or report. Verify cluster `matjari-search-shared` and version `9.6.0`. UID 1000 on this laptop matches the UID used by the image mounts. Keep private keys and token files at mode 600. The CA private key stays outside the mounted TLS dir. Use the same protected directory when booting Kibana.

Issue the Kibana service token only after the cluster identity check. The response is piped into a restricted new file. Do not print the encoded token.

```bash
curl --fail --silent --show-error --cacert "$MATJARI_SHARED_SEARCH_DIR/tls/ca.crt" \
  --user elastic -X POST \
  https://localhost:19200/_security/service/elastic/kibana/credential/token/matjari-shared-kibana |
  python3 -c 'import json,sys; token=json.load(sys.stdin)["token"]["value"]; open(sys.argv[1],"x").write(token)' \
  "$MATJARI_SHARED_SEARCH_DIR/kibana-token"
docker compose -f infrastructure/search/compose.shared.yaml --profile kibana up -d --wait kibana
```

Use Kibana at `https://localhost:15601` with the trusted shared CA and named user access. Keep it local for the first demo. If another teammate needs Kibana, use a separately approved authenticated tunnel that preserves TLS verification. Do not expose 19200 or 15601 to the tailnet or internet directly.

### Elasticsearch credential scope

Issue distinct short-lived API keys on the **verified shared cluster** using the existing [search credential procedure](product-search.md#local-elasticsearch-and-optional-kibana). Use the new TLS path and port 19200. In the API-key request, substitute the exact verified generation for `matjari-products-v001` if it differs. Keep the resulting encoded keys in the private operator secret store or enter them without echo. Proposed role descriptors:

| Key | Required scope |
|---|---|
| Rebuild | Cluster `monitor`. Index `manage`, `read`, `write` on `matjari-products-*` for creation, scanning tombstones, populating, refreshing and alias promotion. Short lifetime and revoke after verification. |
| Worker | Cluster `monitor`. `write` on `matjari-products-write`. `view_index_metadata` on both aliases and the exact active generation for startup alias inspection. |
| Relevance API | Cluster `monitor`. `read` and `view_index_metadata` on the read alias and exact active generation for PIT queries. Metadata-only access to the write alias for startup verification. Rotate for a new generation before switching the serving API. |
| Kibana | Dedicated `elastic/kibana` service token. Give team users separate UI identities with only their needed monitoring and read access. |

For example, issue a one-hour rebuild key after approval. Run with the private umask from Gate 2. The response goes through a pipe into a new restricted file. Use the role table above when issuing the worker or API keys.

```bash
curl --fail --silent --show-error --cacert "$MATJARI_SHARED_SEARCH_DIR/tls/ca.crt" \
  --user elastic -H 'Content-Type: application/json' -X POST \
  https://localhost:19200/_security/api_key --data-binary @- <<'JSON' |
{"name":"matjari-shared-rebuild","expiration":"1h","role_descriptors":{"matjari_shared_rebuild":{"cluster":["monitor"],"indices":[{"names":["matjari-products-*"],"privileges":["manage","read","write"]}]}}}
JSON
python3 -c 'import json,sys; key=json.load(sys.stdin)["encoded"]; open(sys.argv[1],"x").write(key)' \
  "$MATJARI_SHARED_SEARCH_DIR/rebuild-key"
```

## Gate 3 — Initialise shared search and start the services

Prepare separate foreground service shells. Both launchers bypass dotenv. Build the frontend in a fresh private release directory and use the matching build mode for the API relevance setting. The builder ignores the local Vite environment files and uses the same-origin API.

```bash
release="$(mktemp -d "$HOME/matjari-shared-release.XXXXXXXX")"
node apps/web/scripts/build-shared.mjs "$release/dist-shared" relevance
export SHARED_WEB_ROOT="$release/dist-shared"
```

Use `mysql` instead of `relevance` for a new fallback build. In each approved service shell, substitute the values from Alaa and the private path from Gate 2. The runtime uses a pinned IP for the socket and the supplied DNS hostname for TLS verification. Keep shell tracing off.

```bash
set +x
export MATJARI_SHARED_APPROVED=1 SHARED_DB_ROUTE_VERIFIED=1
export SHARED_DB_NAME=matjari_shared SHARED_DB_VERSION=8.0.46
export SHARED_DB_IP='<approved Alaa Tailscale IPv4>' SHARED_DB_PORT=3306
export SHARED_DB_TRANSPORT=tls
export SHARED_DB_TLS_NAME='<certificate DNS hostname>' SHARED_DB_CA_FILE='<trusted CA PEM path>'
export SHARED_DB_ACCOUNT='<exact CURRENT_USER() for this service>'
export SHARED_SEARCH_URL=https://localhost:19200
export SHARED_SEARCH_CA_FILE="$MATJARI_SHARED_SEARCH_DIR/tls/ca.crt"
IFS= read -r -s -p 'Service MySQL password: ' SHARED_DB_PASSWORD; printf '\n'
IFS= read -r -s -p 'Service Elasticsearch key: ' SHARED_SEARCH_API_KEY; printf '\n'
export SHARED_DB_PASSWORD SHARED_SEARCH_API_KEY
```

The optional native no-TLS gate uses `SHARED_DB_TRANSPORT=tailscale`, `SHARED_DB_TAILSCALE_ONLY_APPROVED=1`, `SHARED_DB_PEER_DNS`, `SHARED_DB_PEER_ID`, and `SHARED_DB_RSA_FILE` instead of the MySQL TLS name and CA. For the Windows-routed WSL setup use only the interim route mode documented below. No secret is needed for the other HTTPS service if the API runs in MySQL-only mode.

1. **Alaa and owners:** approve a fresh preflight and coordinate a writer pause. Confirm that the outbox has no pending, leased or dead events, and that prior catalogue changes done without emissions will be included in this authoritative build. Verify the initial aliases are absent or deliberately in the expected previous state. Apply no migrations.
2. **Backfill operator:** use `matjari_rebuild` and the rebuild key. Review the target and run exactly one build after separate approval:

   ```bash
   SHARED_REBUILD_APPROVED=1 SEARCH_REBUILD_QUIESCED=1 \
     node apps/api/scripts/product-search.mjs --shared rebuild matjari-products-v001
   ```

   Use a fresh version suffix for subsequent rebuilds. Compare the reported active projection count against MySQL, and inspect both aliases. The write target must be marked writable. Tenant and store public eligibility is enforced separately during MySQL hydration.
3. **Worker operator:** use `matjari_worker` and its worker key, with separate approval:

   ```bash
   SHARED_WORKER_APPROVED=1 node apps/api/scripts/product-search.mjs --shared work
   ```

4. **Website operator:** use `matjari_api`, the relevance key, and the absolute `SHARED_WEB_ROOT` from the build. Supply dedicated stable JWT and cursor secrets through protected inputs. Start in read-only website mode:

   ```bash
   export SHARED_PRODUCT_SEARCH_ENABLED=1 SHARED_CATALOGUE_WRITES_APPROVED=0
   IFS= read -r -s -p 'Shared JWT secret: ' SHARED_JWT_SECRET; printf '\n'
   IFS= read -r -s -p 'Shared search cursor secret: ' SHARED_SEARCH_CURSOR_SECRET; printf '\n'
   export SHARED_JWT_SECRET SHARED_SEARCH_CURSOR_SECRET
   node apps/api/scripts/shared-api.mjs
   ```

   With the fallback build use `SHARED_PRODUCT_SEARCH_ENABLED=0`. The API continues to emit transactional outbox records whenever approved catalogue writes run. The API allows sign-in and reads with the write switch off. Registration and non-catalogue mutations stay unavailable on this entry point. For the separately approved fixture walkthrough, set `SHARED_CATALOGUE_WRITES_APPROVED=1` together with the exact `SHARED_CATALOGUE_WRITE_TENANT_ID` and `SHARED_CATALOGUE_WRITE_STORE_ID`. Startup checks that this store and tenant are active. Other catalogue scopes remain read-only.
5. **Publish the website only after access approval.** Verify `http://127.0.0.1:15000/api/health` from the OS that hosts Tailscale Serve, including WSL forwarding if applicable. Check `tailscale serve status` and the team ACL before using a free team port. In the approved Tailscale host terminal run `tailscale serve --bg --https=8443 http://127.0.0.1:15000`. Share only the resulting private HTTPS URL. Use Serve, not Funnel. Remove only this mapping using `tailscale serve --https=8443 off` after the demo if required. [Tailscale Serve flags](https://tailscale.com/docs/reference/tailscale-cli/serve)

## Acceptance, restart, and recovery

Use the agreed staged browser checklist and approved fixture retention. Verify categories, product writes and image handling, inventory balance and rejection, MySQL public visibility, relevance search and update delivery, and wrong-tenant/store denial. Reconcile the disposable fixture's outbox and MySQL state before recording the result. Retain movement and receipt history. Record actual outcomes separately from fake-DB preparation evidence.

Quiesce product writes and stop the shared worker with SIGTERM to finish the current batch. Then stop the shared website and use `docker compose -f infrastructure/search/compose.shared.yaml --profile kibana stop` as needed. Keep the volumes and private secrets. On restart check identities and aliases before running the same commands. A regular restart needs no backfill. If Elasticsearch is unavailable, use the MySQL build and set the API relevance flag to zero while retaining outbox emission for approved writes. Pause writes if queue growth cannot be managed. For failed builds inspect aliases, unfinished generations and queue state before retry. Keep the previous index for reconciliation and forward recovery. Do not silently repoint aliases to a stale projection. The optional `replay` and `retain` operations require the maintenance account and the separate `SHARED_OUTBOX_MAINTENANCE_APPROVED=1` switch. Do not purge the queue as a recovery shortcut.

Live grants, tailnet connectivity, DB/Elasticsearch handshake, service-key access and shared browser acceptance remain unverified. The course's shared 8.4 target and Orders/Checkout work remain separate. Review the [operator deployment plan](product-schema-deployment.md) and [existing search recovery evidence](product-search.md) before activation.

### Offline preparation checks

`node --test apps/api/tests/shared-deployment.test.js` passed 7 tests using fake database and Elasticsearch dependencies and an ephemeral loopback HTTP listener. The tests cover target and alias rejection, transport controls, separate approval switches, default catalogue write blocking, and an atomic API outbox append with relevance disabled. Both shared frontend modes built into fresh temporary directories. Compose rendered the separate project names and loopback mappings without creating containers or volumes. Syntax and whitespace checks passed. These checks do not exercise the live shared route or service credentials.


## Interim Gate 3 handoff using heba

The laptop verified the approved peer metadata and the route for Alaa's host. WSL uses NAT through its Windows gateway, and Windows selects the exact destination host route on the Tailscale adapter, with a matching local Tailscale source address. The peer answered over DERP. An unauthenticated MySQL TCP greeting returned 8.0.46 on port 3306. No MySQL login, schema query, or write occurred during this network check. The greeting is a reachability check, not authenticated database identity.

Team approval of the existing broad `heba` privilege scope is required. The interim flag permits only `heba` for rebuild, worker, and API. Outbox replay/retention maintenance remains blocked for that account. Each new socket rechecks the WSL NAT route, the online peer's DNS name and stable ID, and Windows' exact Tailscale route. The driver pins the destination address, rejects cleartext authentication, and will not retrieve an untrusted RSA key. If full authentication requires RSA, obtain Alaa's MySQL **public authentication key** over the team's trusted handoff and set `SHARED_DB_RSA_FILE` to that file. The guarded path can attempt the existing authenticated connection without this key, but stops if fast authentication is unavailable. Tailscale encrypts this verified peer route. It does not supply a MySQL certificate identity.

Use the exact account from Alaa or the approved DBeaver `SELECT CURRENT_USER()` result. Supply the password only through a hidden prompt into a mode-600 WSL file. From the repo root, set the approved values for the verified peer and run only the read-only preflight until live operation approval:

```bash
set +x
umask 077
export MATJARI_SHARED_APPROVED=1 SHARED_DB_ROUTE_VERIFIED=1
export SHARED_DB_NAME=matjari_shared SHARED_DB_VERSION=8.0.46 SHARED_DB_PORT=3306
export SHARED_DB_TRANSPORT=tailscale SHARED_DB_ROUTE_MODE=wsl-nat
export SHARED_DB_TAILSCALE_ONLY_APPROVED=1 SHARED_DB_INTERIM_HEBA_APPROVED=1
export SHARED_DB_IP='<verified peer IPv4>' SHARED_DB_PEER_DNS='<verified peer DNS>' SHARED_DB_PEER_ID='<verified stable peer ID>'
export SHARED_DB_ACCOUNT='<exact heba@host from CURRENT_USER()>'
export SHARED_DB_PASSWORD_FILE="$(mktemp /dev/shm/matjari-heba.XXXXXXXX)"
unset SHARED_DB_PASSWORD
IFS= read -r -s -p 'Existing MySQL password: ' shared_password; printf '\n'
printf '%s' "$shared_password" > "$SHARED_DB_PASSWORD_FILE"
unset shared_password
node apps/api/scripts/check-shared-db.mjs
```

The read-only check verifies target identity and required schema, then reads the catalogue and outbox counts in a read-only transaction. It does not start an API, worker, or backfill. Close and remove the temporary password file when the handoff is complete. The authenticated shared search stack check passed with catalogue aliases still absent. A separate private relevance build and signing secrets are prepared. No product index has been initialized. After credential and privilege verification, obtain one consolidated approval for backfill and alias promotion, worker activation, website/API startup, and the exact fixture scope and retention plan.

### Interim pinned-key preflight result

The operator exported the server's RSA public authentication key from an existing DBeaver session to `matjari_shared`. It parsed as an RSA public key. The preflight used that file as a pin over the previously verified Tailscale peer and WSL NAT route. This trusts the established DBeaver session and the destination host. Alaa did not independently confirm the fingerprint, and MySQL TLS certificate identity was not verified. The RSA pin protects the password exchange without supplying MySQL TLS for the session.

The initial attempt without a pin stopped with `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`. The retry with the pin reached MySQL authentication and returned `ER_ACCESS_DENIED_ERROR`. No authenticated identity, migration metadata, product count, or queue query ran. The password file metadata was valid. No database writes or privilege or server changes occurred. The next check is to confirm the key fingerprint and account/password provenance through the team's trusted channel before another attempt.

After the operator refreshed the protected password file, authentication passed using the same pinned key and verified Tailscale route. The first authenticated metadata check tripped on comma spacing in MySQL's rendered foreign-key definition. After normalizing that formatting, the read-only preflight verified `matjari_shared` on `alaadere`, MySQL 8.0.46, `CURRENT_USER() = heba@%`, enabled foreign-key checks, the expected non-TLS MySQL session over Tailscale, and migration signatures 005–010. It returned zero products and no outbox rows. MySQL reported `USER() = heba@localhost`. This differs from the authenticated grant identity. Confirm the destination-side local connection handling with Alaa before activation. The peer and route checks still passed on the laptop. The RSA key fingerprint has no independent confirmation in this record. Backfill and services were outside this preflight.

### Gate 3 activation results

Read-only connection metadata reported `@@bind_address = 127.0.0.1`, a session source of `localhost` with an ephemeral port, and no MySQL proxy user. Together with the pinned Tailscale peer, exact Windows route, pinned authentication key, and authenticated identity, this supports a loopback handoff at Alaa's host. The exact forwarding service was not identified. MySQL-level TLS was not used.

The standard initializer created `matjari-products-v001` and exited before alias assignment without a specific failure code. The operator checks then verified strict mappings, expected shard settings, zero Elasticsearch documents, zero authoritative products, zero outbox rows and absent aliases. The verified empty generation was promoted in one atomic alias operation, with `matjari-products-write` marked writable. No index was dropped and the one-time rebuild key was revoked.

The worker and combined API/frontend were started with scoped search credentials and catalogue writes disabled. Loopback verification returned HTTP 200 for the website, health endpoint, MySQL catalogue, and Elasticsearch relevance search. Both catalogue reads returned empty lists. A catalogue POST was rejected by the write gate with HTTP 403 before database access. No business data or fixture was written. Worker delivery with shared fixtures remains untested because the outbox was empty. No tailnet website publication was configured.

Website for testing on the laptop: `http://127.0.0.1:15000/`. The API and worker were started as detached processes, with PID metadata and private logs in the existing Gate 3 runtime directory. Their search keys expire after 24 hours. Use the restart procedure for credential renewal, and keep write approval off until the fixture and retention plan is accepted.


### Manual acceptance write scope

Use the approved store's existing seller or owner account at the loopback website. Account registration and unrelated writes remain disabled. Mark new category names, product names, and SKUs with a unique acceptance-run prefix. After testing, deactivate history-bearing products and leave their inventory movements, audit records, and adjustment receipts intact. Restore the API write gate to disabled when acceptance ends. Do not use SQL cleanup or delete shared fixtures to empty the store.

### Shared browser acceptance

The operator completed the Products & Inventory walkthrough. See the [acceptance and release record](shared-products-acceptance.md) for browser outcomes, independent fixture and search checks, and the remaining authenticated API isolation checks. The inactive fixture and history remain in place. The inventory feedback fix was built separately from the live browser bundle.
