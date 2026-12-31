<div align="center">

<img src="apps/web/public/favicon.svg" alt="Matjari logo" width="84" height="84">

# Matjari

**Multi-Tenant eCommerce Platform**

*Many stores. One marketplace.*

An-Najah National University · Faculty of Engineering and Information Technology<br>
DB-102 Advanced Database Systems (10636415) · Fall 2026 · **Group 04**

[![MySQL](https://img.shields.io/badge/MySQL-InnoDB-4479A1?logo=mysql&logoColor=white)](https://dev.mysql.com/doc/)
[![Redis](https://img.shields.io/badge/Redis-sessions%20%C2%B7%20cache-DC382D?logo=redis&logoColor=white)](https://redis.io/)
[![Node.js 22.13+](https://img.shields.io/badge/Node.js-22.13%2B-5FA04E?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Express 5](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)](https://expressjs.com/)
[![React 19](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white)](https://react.dev/)
[![Vite 8](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)](https://vite.dev/)

[Run the application](#run-the-integrated-application) · [Architecture](#system-architecture) · [ERD](database/schema/erd/matjari-erd.pdf) · [DDL](database/schema/ddl/matjari-schema.sql) · [Course evidence](#database-course-objectives)

</div>

Matjari is a marketplace in which independent businesses run their own stores on one shared MySQL database. Shoppers buy from several stores with one cart, merchants manage only their own data, and administrators oversee the platform. Tenant isolation is enforced both by the API and by composite foreign keys in the schema.

The project is the **integrated application**: the React website, the Express API, MySQL and Redis, with Elasticsearch and Kibana as optional services. [Run the integrated application](#run-the-integrated-application) starts it on one computer.

> [!NOTE]
> **Project status, 31 December 2026.** All course topics T01 to T09 are implemented and documented. The shared database holds 10 million orders and 40 million events. Migrations 017, a reduced 016 and 018 were applied to it on 28 December, and T01 and T02 were measured before and after. Event reports now take under 20 ms (median). In the [full-scale validation](docs/db102/final/FULL-SCALE-PERFORMANCE.md) on a disposable copy, 94 of 102 cases met their response-time target; administrator analytics under load is the main remaining bottleneck. Elasticsearch and Kibana were verified against the shared data. Tenant-based sharding (T06) and [replication with controlled failover](#replication-and-high-availability) (T08) are complete as isolated experiments, not deployed. The backup of the loaded data was fully restored on an isolated server: all 24 table counts matched and all five logical integrity checks passed. A daily backup is scheduled, and one unattended run succeeded. Open: off-site backup storage, a schedule for the daily totals, the report and the video. See the [evidence matrix](docs/db102/final/EVIDENCE-MATRIX.md) and [known limitations](#known-limitations-and-pending-integration).

## Table of Contents

1. [Project Overview](#project-overview)
2. [Features](#features)
3. [System Architecture](#system-architecture)
4. [Technology Stack](#technology-stack)
5. [Repository Structure](#repository-structure)
6. [Installation and Setup](#installation-and-setup)
7. [Database Design](#database-design)
8. [Database Course Objectives](#database-course-objectives)
9. [Performance and Benchmarking](#performance-and-benchmarking)
10. [Testing](#testing)
11. [Operations and Maintenance](#operations-and-maintenance)
12. [Security and Data Integrity](#security-and-data-integrity)
13. [Team Members](#team-members)
14. [Project Deliverables](#project-deliverables)
15. [Known Limitations and Pending Integration](#known-limitations-and-pending-integration)
16. [Further Documentation](#further-documentation)

## Project Overview

### Problem statement

A platform that hosts many merchants in one database must keep every merchant's data separate, never sell stock twice, and stay fast when a few large stores hold most of the orders. The course target is about 200 stores and 50 million records of deliberately uneven size.

### Objectives

- Provide complete shopper, merchant and administrator workflows on a real API and database.
- Make cross-tenant access fail in the API, and make cross-tenant references fail in MySQL.
- Keep checkout atomic, repeatable without duplicates, and correct under concurrent load.
- Answer store pages and checkout in under 1 second, and search and dashboards in under 2 seconds.
- Support every database claim with a script, a plan or a recorded measurement.

### Multi-tenant model

Matjari uses **one database and one shared schema**. A *tenant* is a business and may own several *stores*. Users are global: one account can shop everywhere and can also be an `owner` or `seller` in one or more tenants through a membership. The reasons and the alternatives are recorded in the [shared-schema decision](docs/db102/ADR-shared-schema.md).

## Features

| Area | Implemented |
|---|---|
| **Public marketplace** | Store directory with categories, storefronts, product pages, keyword search (optionally ranked, with tolerance for typing errors), filters by price, stock and category, sorting, cursor pagination |
| **Customer** | Registration and sign-in, profile, address book, cart across several stores, cash-on-delivery checkout, order history, status tracking, cancellation |
| **Merchant** | Business registration, several stores per tenant, covers, categories, products and photos, stock adjustments with a movement history, order processing, sales dashboard per store |
| **Platform administration** | Overview, tenants, stores, users and memberships, suspension and reactivation, audit log |
| **Tenant isolation** | Membership checked on every merchant request, tenant and store conditions in the queries, composite foreign keys |
| **Analytics and monitoring** | Event and trend reports, live throughput, latency, connections, lock waits and deadlocks, alerts with runbook hints |

Payments are records only: there is no payment gateway and no shipping provider. All routes are listed in [pages and routes](docs/frontend/PAGES_AND_ROUTES.md), and the verified endpoints in the [API contracts](apps/web/API_CONTRACTS_NEEDED.md).

## System Architecture

```mermaid
flowchart TB
    subgraph Client["Browser"]
        WEB["React single-page application<br/>marketplace · customer · merchant · admin"]
    end

    subgraph Server["Node.js"]
        API["Express REST API<br/>authentication · validation · tenant checks"]
        TX["Transaction layer<br/>fixed lock order · deadlock retry"]
        MON["Monitoring sampler<br/>metrics every 5 s · alerts"]
    end

    subgraph Data["Data services"]
        DB[("MySQL / InnoDB<br/>source of truth")]
        RD[("Redis<br/>sessions · cart cache")]
    end

    subgraph Optional["Optional search and dashboards, off by default"]
        WRK["Outbox worker"]
        ES[("Elasticsearch")]
        KB["Kibana"]
    end

    JOB["derived-data.mjs<br/>daily event totals of migration 018"]

    WEB -->|"HTTP, JSON, bearer token"| API
    API --> TX --> DB
    API -->|"prepared reads"| DB
    API --> RD
    MON -->|"read-only account"| DB
    MON -->|"ping"| RD
    DB -.->|"product_search_outbox"| WRK
    WRK -.-> ES
    API -.->|"relevance search"| ES
    KB -.-> ES
    DB -.->|"read-only index sync"| API
    API -.->|"index, metrics"| ES
    JOB -.->|"refresh, started by hand"| DB
```

Solid lines are the standard deployment. Dashed lines are optional or started by hand.

### Request flow

1. The browser sends JSON to `/api`, with a bearer token on protected routes.
2. The API verifies the token, then the session in Redis, then the user's current status and role in MySQL.
3. Merchant routes also check an active membership in the tenant named in the URL. Administrator routes check the platform role.
4. Reads use prepared statements with bound values. Writes run in one transaction with a fixed lock order and are retried after a deadlock.
5. After the commit, the API invalidates the cart cache and replies.

| Layer | Responsibility |
|---|---|
| React application | Interface and navigation. Its route guards are a convenience, not a security boundary |
| Express API | Authentication, authorization, validation, business rules, monitoring |
| MySQL | All permanent data, constraints, row locks and transactions |
| Redis | Eight-hour sessions, sign-out, and a ten-second cart cache. If the cache fails, carts are read from MySQL |
| Elasticsearch and Kibana | Optional ranked search with automatic MySQL fallback, and three dashboards. MySQL still checks visibility, price and stock of every result |

## Technology Stack

Versions of the application packages come from the lockfiles. The container images of Redis, Elasticsearch and Kibana are pinned in [infrastructure/](infrastructure/).

| Technology | Version | Purpose |
|---|---|---|
| MySQL, InnoDB | – | Primary database |
| Redis | – | Sessions and cart cache |
| Node.js | 22.13+ or 24+ | API, tools and tests |
| Express | 5.3 | REST API |
| mysql2 | 3.26 | Connection pool and hand-written SQL. No ORM is used |
| ioredis | 6.2 | Redis client |
| jsonwebtoken, bcryptjs | 9.0, 3.0 | Tokens and password hashing |
| sharp | 0.35 | Checks uploaded images and converts them to WebP |
| React, React Router | 19.3, 7.18 | User interface and routing |
| Vite, ESLint | 8.3, 10.12 | Development server, build and code checks |
| Elasticsearch, Kibana | – | Optional product search and dashboards |
| Python | 3.12 | Data generators and some experiments |
| Podman or Docker | – | Redis, Elasticsearch and disposable test servers |

## Repository Structure

```text
Matjari/
├── apps/
│   ├── api/
│   │   ├── src/              Express routes, transactions, monitoring, search
│   │   ├── scripts/          Shared entry point, derived data, integration checks
│   │   ├── tests/            Unit tests without a database
│   │   └── docs/             Backend notes and SQL grants
│   └── web/
│       ├── src/              React application: public, customer, seller, admin
│       ├── public/           Icons, hero images and default store covers
│       └── tests/            Unit and browser tests
├── database/
│   ├── migrations/           Numbered SQL files, 001–011 and 016–019
│   ├── releases/             Reduced 016 as deployed, and proposal 020
│   ├── schema/               ERD, consolidated DDL and design review
│   ├── experiments/          Scripts behind the course evidence
│   ├── generators/           Synthetic data
│   ├── proposals/            Reviewed data changes, never applied automatically
│   └── tests/                Offline tests for generators and experiments
├── docs/
│   ├── db102/                Course evidence; final/ holds the evidence matrix and performance, t08/ replication
│   ├── frontend/             Architecture, routes, design system, testing
│   └── *.md                  API guide, integration guide, deployment runbook
└── infrastructure/
    ├── redis/                Redis configuration and start script
    ├── replication/          Scripts and configuration of the isolated T08 experiment
    └── search/               Start script, dashboards and Compose files for Elasticsearch and Kibana
```

## Installation and Setup

The integrated application is the primary way to run Matjari. There are three separate environments; do not mix their settings.

| | Local integrated application | Shared 50-million-record environment | Frontend-only Demo Mode |
|---|---|---|---|
| **Role** | **Primary setup**, for anyone with this repository | The team's full-scale database | Optional, for interface development and testing |
| **Runs** | Website, API, MySQL, Redis | The same application on the team's MySQL server; optionally Elasticsearch and Kibana | Website only |
| **Data** | Your own private database, which starts empty | 10 million orders and 40 million events, plus users, stores and products | Sample data in the browser |
| **Access** | Open | Team members, over a private network | Open |
| **Used for** | Every customer, merchant and administrator workflow | T01 and T02 measurements before and after the release, monitoring and search checks, final demonstration | Work on the interface without a server |
| **Instructions** | [Run the integrated application](#run-the-integrated-application) | [Shared environment](#shared-50-million-record-database-environment) | [Demo Mode](#optional-development-and-testing-demo-mode) |

### Prerequisites

| Software | Version | Needed for |
|---|---|---|
| Git and npm | Any recent version | Everything. npm 10.9 was used for testing |
| Node.js | 22.13+ on the 22 line, or 24+ | API and website |
| MySQL server and client | – | The database |
| Redis, or Podman to run the included script | – | Sessions, sign-out and the cart cache |
| Podman, about 3.5 GB of disk and 3 GB of memory | – | Only for the optional Elasticsearch and Kibana |

The commands below are for Linux or WSL and run from the repository root. There is no root `package.json`.

### Clone and install

```bash
git clone https://github.com/MarahZaid/Matjari.git
cd Matjari
npm ci --prefix apps/api
npm ci --prefix apps/web
```

### Run the integrated application

These steps start the complete application on one computer: MySQL, Redis, the API and the website. Use a private MySQL server, never the shared one.

#### 1. Create the database

The consolidated DDL contains the [deployed schema](#deployed-and-proposed-schema). It creates a database named `matjari` and stops if one already exists.

```bash
mysql -u root -p < database/schema/ddl/matjari-schema.sql
```

Create the application account with a password of your own, in a MySQL session as `root`:

```sql
CREATE USER 'matjari_app'@'localhost' IDENTIFIED BY '<your-password>';
```

Then give it only the rights that the API needs:

```bash
mysql -u root -p matjari < apps/api/docs/runtime-grants.sql
```

The only rows in the new database are nine store categories. The daily event totals start empty, and these rights do not cover them; until both change, the API counts events directly.

<details>
<summary><strong>Alternative: run the migrations one by one</strong></summary>

Use this instead of the DDL, not after it. The files are not repeatable, and MySQL commits each DDL statement at once. Migration 001 creates and selects `matjari_shared`, so replace the name to get a clearly local database:

```bash
sed 's/matjari_shared/matjari/g' database/migrations/001_create_matjari.sql | mysql -u root -p
for file in database/migrations/0{02,03,04,05,06,07,08,09,10,11}_*.sql; do
  echo "$file"
  mysql -u root -p matjari < "$file" || break
done
```

Files 002 to 011 still have `proposed` in their names, but they belong to the current schema. Migrations 016 to 019 are optional for local use. The shared server has only 017, 018 and a reduced 016, see [migration order](#deployment-and-migration-order).

</details>

#### 2. Start Redis

With Podman, the included script starts a password-protected Redis on `127.0.0.1:6379`:

```bash
infrastructure/redis/start.sh
```

You can also use your own local Redis at `redis://127.0.0.1:6379`. Without Redis (empty `REDIS_URL`) the site works, but sign-out answers 503 because tokens cannot be revoked.

#### 3. Configure the environment

```bash
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
openssl rand -hex 32     # use the output as JWT_SECRET
```

Set these values in `apps/api/.env`:

| Variable | Local value |
|---|---|
| `DB_HOST`, `DB_PORT` | `127.0.0.1`, `3306` |
| `DB_NAME` | `matjari` (the example file says `matjari_dev`) |
| `DB_USER`, `DB_PASSWORD` | `matjari_app` and the password you chose |
| `DB_SERVER_PUBLIC_KEY_PATH` | Absolute path of the key file created below |
| `JWT_SECRET` | At least 32 random characters |
| `CORS_ORIGIN` | `http://localhost:5173` |
| `REDIS_URL` | `redis://127.0.0.1:6379`, or as in step 4 when you use `start.sh` |
| `DB_MONITOR_USER`, `DB_MONITOR_PASSWORD` | Optional, for [database monitoring](#monitoring-and-alerts) |

**MySQL public key.** Over plain TCP, `mysql2` refuses the first login with `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED` until it knows the server's public key. Export it from your own server:

```bash
mysql -u root -p --raw --skip-column-names -e "SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Caching_sha2_password_rsa_public_key'" > "$HOME/matjari-mysql-key.pem"
```

Alternatively, add `DB_SOCKET_PATH` with the path of the local MySQL socket; no key is needed then.

`apps/web/.env` needs only `VITE_API_URL=http://localhost:5000`, which is already in the example file. This value connects the website to the API; without it the website starts in [Demo Mode](#optional-development-and-testing-demo-mode). Git ignores `.env` files; never commit them.

#### 4. Start the API and the website

Terminal 1, with Redis from the included script:

```bash
REDIS_URL="$(infrastructure/redis/start.sh url)" npm run dev --prefix apps/api
```

With another Redis, set `REDIS_URL` in `.env` and run `npm run dev --prefix apps/api`.

Terminal 2:

```bash
npm run dev --prefix apps/web
```

| Address | Content |
|---|---|
| <http://localhost:5173> | Website, connected to the API |
| <http://localhost:5000/api/health> | API status. `mysql` and `redis` should be `up` |

If the login page offers sample accounts without a password, the website is not connected: check `VITE_API_URL` and restart Vite.

#### 5. Create the first accounts

1. Register at `/register`. Every new account is a customer.
2. To become a merchant, sign in and open `/sell`. Create the business and store, then add products with stock.
3. To get an administrator, register a separate account and promote it in your **local** database, then sign in again:

```sql
UPDATE matjari.users SET platform_role = 'platform_admin' WHERE email = '<your-admin-email>';
```

The API allows five sign-in attempts per address in 15 minutes, including successful ones. Restarting the API clears the count.

To see the application with sample accounts and records already in its database, run the [browser test of the connected site](#testing) with `KEEP=1`. It starts its own private MySQL, Redis, API and website.

<details>
<summary><strong>Production build of the website</strong></summary>

```bash
npm run build --prefix apps/web
npm run preview --prefix apps/web
```

The build goes to `apps/web/dist`. The preview normally opens at <http://localhost:4173>; to use it with the API, set `CORS_ORIGIN` to that address.

</details>

### Optional: Elasticsearch and Kibana

The local application needs neither: its search is answered by MySQL. The included script starts both services with Podman, on this computer only. The first start downloads about 1.4 GB.

```bash
infrastructure/search/stack.sh up       # Elasticsearch on port 19200, Kibana on port 15601
infrastructure/search/stack.sh status
infrastructure/search/stack.sh login    # shows the Kibana address and a read-only login
infrastructure/search/stack.sh down     # the data is kept
```

Starting the services does not connect them to the local API of the steps above. Ranked search, the index and the dashboard data come from the shared entry point, which the operator starts with `MATJARI_SEARCH=1`; without it, the Kibana dashboards stay empty. Design, results and screenshots are in the [Elasticsearch and Kibana guide](docs/db102/bonus/README.md). The [earlier local search worker](docs/db102/product-search.md) accepts only the development computer for which it was written.

### Shared 50-million-record database environment

This is the same application on the team's shared MySQL server, which holds 10 million orders and 40 million events ([contents](docs/db102/final/FINAL-DATASET.md#what-the-dataset-contains)). The website, the API and Redis run on the computer of the designated operator, and only MySQL runs on the database server. The connection uses a private network, so this environment has no public address. The results labelled "shared database" in this README were measured on it. The [full-scale response times](#full-scale-response-times) come from a disposable copy.

The address, accounts and approvals are not in this repository. The operator starts it from the repository root:

```bash
bash apps/api/scripts/run-shared.sh read                    # sign-in and reading only
MATJARI_SEARCH=1 bash apps/api/scripts/run-shared.sh read   # also with Elasticsearch and Kibana
```

Writing is a separate mode and needs explicit team approval. Follow the [shared deployment runbook](docs/SHARED_DEPLOYMENT_RUNBOOK.md); do not adapt the local steps above.

The same entry point can be tested without the shared server, on a private MySQL and Redis (needs Podman):

```bash
bash apps/api/scripts/verify-shared-deployment.sh
```

### Optional development and testing: Demo Mode

> [!IMPORTANT]
> Demo Mode runs **only the frontend, with sample data** kept in the browser. It has no API, MySQL, Redis or Elasticsearch. It was **not** used for the full-scale database experiments, the performance validation or the final evaluation, and it shows nothing about the database work of this project.

It helps when working on the interface without a server, and the demo browser tests use it. It needs only Node.js and `npm ci --prefix apps/web`:

```bash
VITE_API_URL= npm run dev --prefix apps/web
```

The empty `VITE_API_URL` selects Demo Mode even if `apps/web/.env` connects the website to the API. Open <http://localhost:5173> and choose a customer, seller or administrator at `/login`; no password is needed. **Reset Demo Data** restores the sample data. Any copy of the website built without `VITE_API_URL`, including a statically hosted one, is in this mode. Details: [demo authentication](docs/frontend/DEMO_AUTH_RBAC.md).

## Database Design

[![Conceptual overview of the Matjari schema: 26 tables in six domains and 29 foreign keys](database/schema/erd/01-conceptual-overview.svg)](database/schema/erd/matjari-erd.pdf)

> [!NOTE]
> The ERD and DDL show the deployed schema of 28 December 2026. They were reconstructed from the deployment records and then compared, read only, with the live shared server: 347 of 347 objects are equal. Triggers, routines and scheduled events were not visible to the account used. See the [live verification](database/schema/README.md#live-verification).

| File | Content |
|---|---|
| [Full ERD (PDF)](database/schema/erd/matjari-erd.pdf) | Nine diagrams: conceptual overview, complete physical model, tenant isolation, one page per domain |
| [Editable ERD (draw.io)](database/schema/erd/matjari-erd.drawio) | The same diagrams for diagrams.net |
| [Consolidated DDL](database/schema/ddl/matjari-schema.sql) | The deployed schema: 26 tables, 197 columns |
| [Migration manifest](database/schema/deployed-manifest.json) | The deployed migrations in order, with hashes and evidence |
| [Historical files](database/schema/historical/README.md) | Earlier diagrams and DDL of 001 to 011, and with proposals that were never deployed |
| [Schema guide](database/schema/README.md) · [Design review](database/schema/DESIGN-REVIEW.md) · [Validation](database/schema/validation.json) | Notation, known weaknesses, recorded checks |

### Tenant isolation in the keys

`stores` has a unique key on `(tenant_id, id)`, and `products` and `orders` have one on `(tenant_id, store_id, id)`. Child tables refer to the whole key:

```sql
-- order_items: the product must belong to the same tenant and store as the order
FOREIGN KEY (tenant_id, store_id, order_id)   REFERENCES orders   (tenant_id, store_id, id)
FOREIGN KEY (tenant_id, store_id, product_id) REFERENCES products (tenant_id, store_id, id)
```

MySQL therefore rejects an order line, cart item or stock row that points to another tenant's product, even if the API had a bug. Of the 29 foreign keys, 16 carry `tenant_id`.

Other rules in the schema:

- **Stock:** `CHECK (reserved_quantity <= quantity_on_hand)`, unsigned quantities, and no stock movement of zero.
- **History:** order lines keep the product name, SKU and price at the time of purchase. Products and stores with orders cannot be deleted.
- **Repeated requests:** the key `(customer_id, idempotency_key)` lets a checkout be repeated without a second order.
- **Uniqueness:** store addresses are unique on the platform, and SKUs within a store.

### Deployed and proposed schema

State of `matjari_shared` as recorded after the release of 28 December 2026 ([schema record](docs/db102/final/evidence/final-50m/release/schema-after.json)):

| Migration | Content | On the shared database |
|---|---|---|
| 001–003, 005–011 | The application schema | Applied |
| [004](database/migrations/004_proposed_db102_query_indexes.sql) | Two optional indexes | Not applied |
| 012–015 | Numbers never used | No files exist |
| [016, original](database/migrations/016_proposed_t02_workload_indexes.sql) | Indexes for the home page, price filter, order and event reports | **Not applied.** Tested locally |
| [016, reduced](database/releases/final-50m/016_reduced_orders_report_indexes.sql) | Two report indexes on `orders`, replacing `ix_orders_store_time` | **Applied** |
| [017](database/migrations/017_proposed_users_role_lock_index.sql) | Index that stops administrator actions from locking every user | **Applied** |
| [018](database/migrations/018_proposed_event_daily_counts.sql) | Daily event totals, two tables | **Applied** and filled |
| [019](database/migrations/019_proposed_product_search_words.sql) | Word index for product search | **Not applied.** Tested locally; no measured need |
| [020](database/releases/advanced-report-optimization/020_order_report_totals.sql) | Daily order totals | **Not applied.** [Optional proposal](docs/db102/final/evidence/advanced-report-optimization/README.md), [evaluated](docs/db102/final/evidence/full-scale-migration-020/README.md) on a disposable full-scale database |

The shared database has 25 application tables, plus `db102_shared_seed_runs`, the record of the bulk loader. Some of the applied files still have `proposed` in their names.

### Tenant-based sharding

Tenant-based horizontal sharding is a **completed isolated experiment**. It is not used by the application, and the shared 50M database was never contacted. It is separate from the [event partitioning](#proposed-event-partitioning) below: partitioning splits one table inside one server, while sharding places whole tenants on different servers.

Tenants with even IDs are on one database server and tenants with odd IDs on another. Both servers run in isolated containers on **one physical machine**.

| Check | Result | Evidence |
|---|---|---|
| Same answers as a single server | 34 of 34 query cases | [Equivalence](docs/db102/sharding/evidence/s7a-equivalence.json) |
| Real outage of one shard | 6 of 6 cycles recovered (3 clean stops, 3 kills), every stored row verified. Even tenants kept working; odd tenants and global reports failed explicitly, without partial answers | [Outage](docs/db102/sharding/isolated-lab.md#s7c-outage-and-recovery) |
| Fair benchmark | 56,544 measured calls with equal checks in both arms, all answers correct | [Benchmark](docs/db102/sharding/fair-benchmark.md) |
| Offline tests | 219 of 219 | [Commands](docs/db102/sharding/README.md#offline-review) |

**Performance depends on the workload.** Throughput of the two shards relative to one server with the same total CPU and memory; above 1 favors sharding:

| Queries | Clients | Small data, 8,785 rows | Scaled data, 1,481,176 rows |
|---|--:|--:|--:|
| One tenant | 1 | 0.99 | 1.00 |
| One tenant | 4 | 0.99 | **0.85** |
| One tenant | 8 | 0.99 | 1.41 |
| Across shards | 1 | **0.69** | 2.00 |
| Across shards | 4 | **0.68** | 1.05 |
| Across shards | 8 | **0.67** | 1.36 |

- Small queries across shards lose, mainly because the second server must also be contacted and verified.
- Large reports can gain, because each server scans half of the rows at the same time.
- The gain with 8 clients is partly unexplained and may reflect contention inside the single server.
- An [earlier benchmark](docs/db102/sharding/isolated-lab.md#s7b-benchmark-results) showed shards 5.7 to 9.7 times slower overall. Most of that came from unequal checks in the test harness, which the fair benchmark removed.

Recovery is a manual restart. The shards have no replica, automatic failover or high availability: while a shard is down, its tenants are offline. Replication was studied [separately](#replication-and-high-availability). More limits are in the [benchmark report](docs/db102/sharding/fair-benchmark.md#limitations).

### Proposed event partitioning

MySQL does not support foreign keys on partitioned InnoDB tables. The proposed design therefore **keeps the original `events` table with its foreign keys** and adds a separate, partitioned copy of the data for analytics. Its author reports a local experiment on 800,000 events, with partition pruning and before/after comparisons.

The proposal is [events-partition-proposal.sql](database/completion/events-partition-proposal.sql). It is merged and reviewed, but not deployed, and the ERD and DDL do not include it. In the experiment, pruning worked but date ranges were not faster, so the [recommendation](docs/db102/database-completion/README.md#recommendation-keep-the-projection-experimental) is to keep it experimental.

### Replication and high availability

Replication (T08, optional) is a **completed isolated experiment** between two computers. A dedicated source and a physical replica were built from a copy of the Matjari data. The shared application stayed on its existing database throughout.

| Check | Result | Evidence |
|---|---|---|
| Physical restore on the replica | 74,308,796 rows in 24 tables; all counts equal, no orphaned rows | [Restore](docs/db102/t08/evidence/physical-restore.md) |
| Replication | GTID positioning over encrypted connections with verified certificates | [Channel](docs/db102/t08/evidence/physical-channel.md) |
| Live workload | 61 commits with 12,021 experimental rows, all applied and verified | [Workload](docs/db102/t08/evidence/batch-e-live.md) |
| Controlled failover | Writer available again after 161.774 s, including operator coordination; no acknowledged transaction lost | [Drill](docs/db102/t08/evidence/batch-f-live.md) |
| Reverse replication and failback | The transaction committed on the promoted replica reached the recovered source; failback took 28.071 s | Same record |
| Final state | Both servers synchronized and read-only, reported lag 0 s | Same record |

- **Failover is manual.** Operators controlled every role change. Automatic failover and application availability were not tested.
- Replication is asynchronous. Zero loss applies to this planned drill and is not a general guarantee.
- Apply times could be matched for 20 of 60 workload transactions, and for none of those with 100 rows, so they show no trend by transaction size.

Full description: [T08 final report](docs/db102/t08/T08_FINAL_REPORT.md).

## Database Course Objectives

**Status:** *Complete* means implemented, executed and recorded in the environment that is named. *Partial* means that required work is outstanding. Limits and commands for each objective are in the [evidence matrix](docs/db102/final/EVIDENCE-MATRIX.md).

| Objective | Implementation | How it was verified | Evidence | Status |
|---|---|---|---|---|
| **T01** Query Processing | Ten most expensive queries of a mixed workload, with a root cause for each | Ranked from `performance_schema`: a read and write mix locally, a read-only mix on the shared 50M data before and after the release | [T01](docs/db102/final/T01.md) | Complete, local and shared. No writes were ranked at 50M |
| **T02** Indexing and Optimization | New indexes, daily event totals, query changes | Before and after on the same data at 5.55 and 16 million rows locally, and at 50 million on the shared server; equal answers; write cost on private servers | [T02](docs/db102/final/T02.md) | Complete, local and shared. **Two reports missed 2 s on the shared database**; [full-scale validation](#full-scale-response-times): 94 of 102 cases met their target |
| **T03** Database Design and Large-scale Data Generation | Shared schema with composite tenant keys; deterministic, skewed generators; `INSERT` and `LOAD DATA` compared | DDL and ERD rebuilt from the deployed migrations and compared with six recorded states and with the live server (347 of 347 objects equal); 16 forbidden statements rejected; integrity checks after each load | [Schema](database/schema/README.md), [dataset](docs/db102/final/FINAL-DATASET.md#what-the-dataset-contains), [load check](docs/db102/database-completion/evidence/shared-full-verification.json), [bulk loading](docs/db102/feature4/bulk-loading.md) | Completed — live schema verified; triggers, routines and scheduled events not visible |
| **T04** Transactions and ACID | Atomic checkout, cancellation, stock, onboarding and administration | 126 injected failures left no trace; 3 server kills lost no confirmed order; 2 anomalies reproduced | [T04](docs/db102/final/T04.md) | Complete (local) |
| **T05** Concurrency Control | Row locks in a fixed order, guarded updates, deadlock retry | 12 buyers for the last 100 units; 150 cross-tenant attempts under load; deadlock reproduced and removed | [T05](docs/db102/final/T05.md), [runbook](docs/db102/deadlock-runbook.md) | Complete (local). 017 is deployed; its effect was not measured on the shared server |
| **T06** Partitioning and Sharding | Range partitions on isolated copies of products and events. Separately, tenant-based horizontal sharding over two isolated database servers | `EXPLAIN` shows only the needed partitions, with equal results. For sharding: 34/34 query cases equal to one server, six real outage and recovery cycles, and a fair benchmark of 56,544 calls with mixed results | [Products](docs/db102/p17/README.md#t06--show-the-partitions-column), [800,000 events](docs/db102/database-completion/evidence/t06-partition.json), [sharding](docs/db102/sharding/README.md) | Isolated experiments. Partitioning: complete locally, [not used by the application](#proposed-event-partitioning). [Sharding](#tenant-based-sharding): complete in a container lab, **not deployed** |
| **T07** Backup and Recovery | Timed `mysqldump` snapshots and point-in-time recovery from the binary log | A wrong price was committed, then removed by restore and replay without losing the valid changes | [P17, T07](docs/db102/p17/README.md#t07--show-scheduled-snapshots-mistake-and-replay), [restore rehearsal](docs/db102/shared-products-rehearsal.md) | Completed. [Full-schema recovery drill](docs/db102/database-completion/evidence/t07-recovery.json) passed locally. A [backup after the final load](docs/db102/database-completion/evidence/shared-post-load-backup.txt) exists. Its [full isolated restore](docs/db102/database-completion/evidence/t07-full-restore.md) matched all 24 table counts and passed all five [logical integrity checks](docs/db102/database-completion/evidence/t07-restored-logical-verification.txt). A daily backup is scheduled, and an [unattended run](docs/db102/database-completion/evidence/t07-cron-execution.txt) succeeded. Operational limitations: off-site storage and expiry of old backups are not verified |
| **T08** Replication and High Availability *(optional bonus)* | Dedicated source and physical replica on two computers, GTIDs, encrypted replication, manual failover and failback | 74,308,796 restored rows checked; 61 live commits replicated; planned failover with 161.774 s writer recovery time and no acknowledged transaction lost; failback in 28.071 s | [Report](docs/db102/t08/T08_FINAL_REPORT.md), [failover record](docs/db102/t08/evidence/batch-f-live.md) | Complete as an [isolated experiment](#replication-and-high-availability), **not deployed**. No automatic failover |
| **T09** Monitoring and Operations | Health endpoint, live metrics, six alert rules, admin dashboard | A lock-wait alert fired and cleared in a lab; integration checks of the dashboard; live check on the shared server with its dedicated monitoring account | [P17, T09](docs/db102/p17/README.md#t09--show-the-alert-clearing), [backend notes](apps/api/docs/final-backend-completion.md), [runbook](docs/SHARED_DEPLOYMENT_RUNBOOK.md) | Implemented, and [sampled on the shared server](docs/db102/bonus/screenshots/matjari-system.png). [Alert drill](docs/db102/database-completion/evidence/t09-monitor.json) complete locally |

**Bonus.** [Elasticsearch search and Kibana dashboards](docs/db102/bonus/README.md) are complete: 30 of 30 checks passed against the [shared data](docs/db102/bonus/evidence/shared-verification.json) and 43 of 43 on a [private copy](docs/db102/bonus/evidence/verification.json).

The detailed gap analysis for T01, T02, T04 and T05 is in the [checklist](docs/db102/final/CHECKLIST.md). Earlier experiments are indexed in the [DB-102 evidence guide](docs/db102/README.md).

## Performance and Benchmarking

Four kinds of results follow. Do not compare times across them: the data, hardware, network and method differ.

| Result | Environment | Answers |
|---|---|---|
| [Full-scale response times](#full-scale-response-times) | Disposable copy of the 50M dataset, deployed schema | Does the application meet its time targets? |
| [Migration 020 comparison](#migration-020-at-full-scale) | The disposable database, one day later | Would order totals help the slow dashboards? |
| [Shared database](#shared-database-50-million-orders-and-events) | The team's shared server, historical | What did the release of 28 December change? |
| [Local experiments](#local-experiments) | Private servers, reduced data, historical | How do single indexes and tables behave? |

### Full-scale response times

Measured on 30 December 2026 through the real application with 1, 4 and 8 clients, on a disposable copy with 10 million orders and 40 million events. A case passes if no request fails and the 95th percentile (P95) of the complete answer is below the target.

| Group | Passed | Target |
|---|--:|---|
| Store and catalogue API | 18 of 18 | 1 s |
| Search API | 12 of 12 | 2 s |
| Checkout API | 11 of 11 | 1 s |
| Dashboard API | **38 of 45** | 2 s |
| Browser, desktop and emulated mobile | **15 of 16** | 1 or 2 s |
| **Total** | **94 of 102** | |

**Not all targets were achieved.** The eight missed cases concern latency only; no request or visit failed. Six are the administrator analytics page (P95 up to 14.8 s for 90 days with eight clients), one is the 90-day sales report of the largest store with eight clients (3.3 s), and one is the first visit of the home page on emulated mobile (1.02 s).

Database, API and clients shared one computer, so host contention and caching affect the times. A physical phone and an external network were not measured. All cases and limits: [full-scale report](docs/db102/final/FULL-SCALE-PERFORMANCE.md).

### Migration 020 at full scale

A separate experiment on 31 December 2026 measured the 45 dashboard cases again, without and with daily order totals.

| Result | Without 020 | With 020 |
|---|--:|--:|
| Dashboard cases passed | 37 of 45 | 39 of 45 |
| Largest store, 90 days, 8 clients, P95 | **3,025.67 ms** | 49.27 ms |
| Administrator analytics, 90 days, 8 clients, P95 | **17,941.35 ms** | **11,052.21 ms** |
| Checkout cases passed | not measured | 11 of 11 |

Bold values miss the target. Six administrator analytics cases still miss it with 020. The write overhead was not quantified, because no matching checkout run without 020 exists. **Migration 020 has not been deployed to the shared database.** Method and data: [evaluation](docs/db102/final/evidence/full-scale-migration-020/README.md).

### Shared database, 50 million orders and events

Measured on 28 December 2026, read only, before and after 017, reduced 016 and 018. These are **SQL times**: medians of single statements seen by the measuring computer, added up per report. They are not response times.

| Report | 1 client before | 1 client after | 8 clients before | 8 clients after | Target 2 s |
|---|--:|--:|--:|--:|---|
| Admin events by type, 90 days | 17,175 ms | 13.6 ms | not run | 16 ms | Met |
| Admin events by day, 90 days | 3,175 ms | 17.8 ms | 7,560 ms | 19.7 ms | Met |
| Admin overview, 90 days | 7,754 ms | 4,745 ms | 18,943 ms | 13,481 ms | **Missed** |
| Sales of the largest store, 90 days | 2,049 ms | 2,340 ms | 5,756 ms | 4,965 ms | **Missed** |

- The home page, searches, price filter and merchant order lists met their targets before and after.
- All 48 compared answers are identical. The statement time of the T01 workload fell by 89 to 91%.
- The server was slower during the second run: unchanged queries took about 1.5 times as long with one client. Rows read and plans are therefore the firmer evidence.
- [Proposal 020](docs/db102/final/evidence/advanced-report-optimization/README.md) brought both slow reports far below 2 s on a **private** server with 3.3 million orders. The gain for the administrator page was smaller [at full scale](#migration-020-at-full-scale).

Endpoint times, storage and write cost: [T02](docs/db102/final/T02.md#shared-database-50-million-orders-and-events). All numbers: [comparison](docs/db102/final/evidence/final-50m/comparison.md).

### Local experiments

> [!IMPORTANT]
> The rest of this section describes **local** runs on private servers with all of the original migrations 016 to 019. That combination was never deployed.

#### Test conditions

| | Small dataset | Large dataset |
|---|--:|--:|
| Total rows | 5,553,350 | 16,025,580 |
| Events | 2,500,000 | 10,000,000 |
| Products | 99,503 | 999,512 |
| Orders | 400,000 | 400,000 |
| Tenants / stores | 200 / 1,000 | 200 / 1,000 |

Client and server shared one laptop, with a private MySQL server, a 1 GB buffer pool and no Redis. The largest store holds 70,961 of the 400,000 orders. Compare the columns with each other rather than reading the times as absolute.

#### Before and after

95th percentile in milliseconds with eight clients. "After" is the new code with migrations 016 to 019. The target is 2,000 ms.

| Page | 5.55M before | 5.55M after | 16M before | 16M after |
|---|--:|--:|--:|--:|
| Admin events by type, 90 days | 1,978 | 17.6 | 8,249 | 40.5 |
| Admin events by day, 90 days | 1,134 | 23.8 | 9,987 | 42.5 |
| Admin overview, 90 days | 802 | 386 | 1,301 | 391 |
| Search, common words | 632 | 164 | 5,222 | 176 |
| Search, two words | 834 | 352 | 5,599 | 359 |
| Search, few matches | 791 | 287 | 5,194 | **2,086** |
| Search, no match | 555 | 179 | 5,527 | 872 |

Searches with few matches still miss the target slightly at one million products.

#### Rows read, indexes only

Median of one client on the small dataset, with the code changes and migration 016, but without the tables of 018 and 019.

| Query | Before, ms | After, ms | Rows read before | Rows read after |
|---|--:|--:|--:|--:|
| Home page, newest products | 54.4 | 0.37 | 99,639 | 155 |
| Price filter | 141 | 0.40 | 104,517 | 152 |
| Search, common word | 148 | 1.20 | 99,643 | 478 |
| Search, rare word | 157 | 253 | 99,507 | 99,507 |
| Merchant top products, 90 days | 514 | 80.9 | 324,096 | 99,319 |

Rare words are slower with the indexes alone, which is why migration 019 was written.

**Cost.** The original migration 016 adds a net 47.2 MB on the small dataset. Changing the status of 5,000 orders in bulk takes 97.0 ms instead of 31.7 ms, while the median checkout changed from 9.7 to 9.8 ms. All plans, write tests and limitations are in [T02](docs/db102/final/T02.md).

### Reproduce the benchmarks

<details>
<summary><strong>Commands and requirements</strong></summary>

You need Linux, the MySQL server programs, Node.js, `npm ci --prefix apps/api`, the full Git history and about 10 GB of free disk space. The recorded run took 26 minutes.

```bash
export MATJARI_DB102_EVIDENCE=/tmp/matjari-evidence    # keeps the committed evidence unchanged
database/experiments/t01-t05/run-all.sh
```

The script starts its own MySQL server without a network connection. It reads no `.env` file and cannot reach the shared database.

The large dataset needs about 15 GB and its own folders:

```bash
export MATJARI_DB102_LAB=/tmp/matjari-large MATJARI_DB102_EVIDENCE=/tmp/matjari-large-evidence
node database/experiments/t01-t05/load.mjs --events=10000000 --products=1000000
node database/experiments/t01-t05/concurrent.mjs --commit=5e379d2 --name=t02-concurrent-large --inplace=yes
```

The read-only procedure for the shared database is in [RELEASE-50M.md](docs/db102/final/RELEASE-50M.md#after-measurement). It needs the database owner's approval.

</details>

## Testing

| Suite | Command | Needs |
|---|---|---|
| API unit tests | `npm test --prefix apps/api` | Installed dependencies |
| Frontend unit tests | `npm test --prefix apps/web` | Installed dependencies |
| Lint | `npm run lint --prefix apps/web` | Installed dependencies |
| Laboratory tests | `for t in migrations generate; do PYTHONDONTWRITEBYTECODE=1 python3 database/completion/test_$t.py; done` | Python 3 |
| Bulk loader tests | `node --test apps/api/scripts/shared-seed.test.mjs` | API dependencies, Python 3 |
| Generator and proposal tests | `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s database/tests` | Python 3 |
| Experiment harness tests | `node --test database/tests/feature4-*.test.mjs` | API dependencies |
| Sharding lab, offline tests | `(cd database/experiments/sharding && python3 -E -s -B -m unittest discover -s tests && node --test tests/*.test.mjs)` | Linux, Python 3.12, Node.js 22 or later |
| Performance measurement tests | `node --test database/experiments/final-performance/measurement.test.mjs` | API dependencies |
| Replication evidence, offline checks | `python3 -B database/experiments/t08/verify.py && python3 -B database/experiments/t08/verify_submission.py && python3 -B infrastructure/replication/test_g2_offline.py` | Python 3 |
| API integration | `bash apps/api/scripts/verify-final-backend.sh` | MySQL and Redis programs, not as root |
| Shared entry point | `bash apps/api/scripts/verify-shared-deployment.sh` | Podman |
| Browser, connected site | `npm run test:stack --prefix apps/web` | MySQL and Redis programs, Chrome, Playwright |
| Browser, optional Demo Mode | `npm run test:browser --prefix apps/web` and `test:polish` | A running demo, Chrome, Playwright |

All suites above the API integration use no database. Latest recorded results: 457 API tests, 117 frontend tests with a clean lint and build and 14 measurement tests ([record](docs/frontend/TESTING.md#latest-results)) on 30 December 2026; 89 harness tests ([record](docs/db102/final/evidence/advanced-report-optimization/README.md#correctness)) on 29 December; 219 sharding tests (177 Python, 42 Node.js) on the same day; 10 laboratory, 2 bulk loader and 5 Python tests on 28 December.

The integration suites create their own private servers with invented data and never use a shared database.

<details>
<summary><strong>Browser tests and database demonstrations</strong></summary>

Playwright is not a project dependency. Pass the path of an existing installation, and set `CHROME_PATH` if Chrome is not at `/usr/bin/google-chrome`:

```bash
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs npm run test:stack --prefix apps/web
```

Add `KEEP=1` to leave the site running afterwards with sample accounts. The script prints the address and password.

For the optional [Demo Mode](#optional-development-and-testing-demo-mode), start the site on a fixed port and test it from a second terminal:

```bash
VITE_API_URL= npm run dev --prefix apps/web -- --host 127.0.0.1 --port 5180
WEB_URL=http://127.0.0.1:5180 PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs npm run test:browser --prefix apps/web
```

These database experiments need no loaded dataset, only the MySQL server programs and the API dependencies:

```bash
export MATJARI_DB102_EVIDENCE=/tmp/matjari-evidence
node database/experiments/t01-t05/t04.mjs acid        # rollback, anomalies, lost reply
node database/experiments/t01-t05/t04.mjs crash       # server killed during checkouts
node database/experiments/t01-t05/t05.mjs races       # last 100 units, tenant attacks
node database/experiments/t01-t05/t05.mjs deadlocks   # deadlock, then the fixed lock order
```

Show the recorded T06, T07 and T09 results without starting a server:

```bash
python3 -B database/experiments/p17/show.py
```

New T06, T07 and T09 runs currently work only on the WSL and Docker Desktop setup described in [P17](docs/db102/p17/README.md).

</details>

## Operations and Maintenance

### Monitoring and alerts

`GET /api/health` reports MySQL, Redis and search. Administrators see throughput, latency, connections, lock waits and deadlocks at `/admin/monitoring`, sampled every five seconds with 15 minutes of history.

| Alert | Condition |
|---|---|
| Lock waits | At least one for 10 seconds |
| Deadlocks | A new deadlock in the sample |
| Connections | 85% of the maximum for 10 seconds |
| Database monitoring | The configured probe fails |
| Redis | The configured probe fails |
| API errors | 5% server errors in a sample of 10 or more requests |

Database metrics use a separate account that cannot read or change any Matjari table; [monitoring-grants.sql](apps/api/docs/monitoring-grants.sql) creates it. On the shared server this account, `matjari_monitor`, is in place: its rights were verified, and the live dashboard showed deadlocks, lock waits and the longest transaction. Metrics and alerts are kept in memory and are lost when the API restarts.

### Backup and recovery

Point-in-time recovery was demonstrated on a small isolated dataset: restore a dump, then replay the binary log up to the wrong transaction. The proposed targets are an RPO of 5 minutes, which needs the binary log copied off the server at least that often, and an RTO of 30 minutes. A second drill on the full schema with 5,000 orders and events took 36.0 s from the mistake to the checked restore. **For the shared database,** a compressed backup of about 1.7 GiB was taken after the load ([record](docs/db102/database-completion/evidence/shared-post-load-backup.txt)). Its gzip check passed. It was recorded before the release of 28 December, so it cannot contain 017, reduced 016 or 018.

| Check of the shared backup | Result |
|---|---|
| Full restore, 29 December 2026 | Completed on an isolated server without network access. All 24 table counts matched. Recorded duration: 2,863.683 s, which includes a suspension, so it is not a clean measurement of the restore time ([record](docs/db102/database-completion/evidence/t07-full-restore.md)) |
| Logical integrity of the restored data, 30 December 2026 | All five checks passed with zero errors: order totals, order items, payments, event scope and order subtotals ([record](docs/db102/database-completion/evidence/t07-restored-logical-verification.txt)) |
| Scheduled backup | Daily at 02:00. An unattended run started by cron on 30 December completed in 229 s, and its gzip and SHA-256 checks passed ([record](docs/db102/database-completion/evidence/t07-cron-execution.txt)). The run at 02:00 itself was not observed separately |
| Not verified | Off-site storage and the automatic removal of old backups |

### Derived data

The daily event totals of migration 018 are in use on the shared database and need a refresh at least once a day. **No schedule is recorded**; the recorded fill covers the days up to 27 December 2026. Without a refresh, results stay correct but become slower. The commands take their connection from `DERIVED_DB_*` variables, not from `.env`:

```bash
node apps/api/scripts/derived-data.mjs refresh --approved events   # first fill, then daily
node apps/api/scripts/derived-data.mjs verify --approved events    # must report no differences
```

Use `rebuild` after a bulk load or manual changes, but never for events after old events were deleted. The variables and rights are listed in [RELEASE-50M.md](docs/db102/final/RELEASE-50M.md#deployment).

### Deployment and migration order

No migration runs automatically. On the shared database this was done on 28 December 2026 ([record](docs/db102/final/evidence/final-50m/release/README.md)):

1. The data was loaded and validated, and a backup was taken. Its restore was not yet tested at that time. It succeeded one day later, see [Backup and recovery](#backup-and-recovery).
2. The "before" measurement.
3. 017, reduced 016 and 018, following [RELEASE-50M.md](docs/db102/final/RELEASE-50M.md): 1 s, 78 s and 1 s.
4. The daily totals were filled (379 s) and verified without a difference.
5. The "after" measurement.

**Never apply the original 016 or 019 to the shared database.** With API code from before T02, the original 016 made the home page seven times slower. Proposal 020 has its own [procedure](database/releases/advanced-report-optimization/DEPLOYMENT.md) and conditions.

### Runbooks

| Topic | Document |
|---|---|
| Start, check and stop the shared site | [Shared deployment runbook](docs/SHARED_DEPLOYMENT_RUNBOOK.md) |
| Slow checkout, lock waits, deadlocks | [Deadlock runbook](docs/db102/deadlock-runbook.md), [concurrency runbook](docs/db102/concurrency-runbook.md) |
| Release of 017, reduced 016 and 018 | [Release and rollback](docs/db102/final/RELEASE-50M.md) |
| Migration numbers and open questions | [Migration note](docs/db102/final/COORDINATION.md) |
| Which migrations are applied | [Migration ledger](database/migration-ledger.md) |
| Restart of the isolated replication pair | [T08 recovery](docs/db102/t08/G2_RECOVERY.md) |
| Elasticsearch search and Kibana dashboards | [Bonus: design, results, demonstration](docs/db102/bonus/README.md) |
| Earlier local search index and worker | [Product search](docs/db102/product-search.md) |

## Security and Data Integrity

| Area | Implemented protection |
|---|---|
| **Passwords** | bcrypt with cost 12; 12 to 72 bytes |
| **Sessions** | Signed tokens that expire after eight hours. With Redis, sign-out revokes the token, and protected routes answer 503 if Redis is down |
| **Attempt limits** | Five registrations and five sign-ins per address in 15 minutes, counted per API process |
| **Authorization** | User status and role are read again on every request. Merchant writes check the membership again inside the transaction |
| **Tenant isolation** | Tenant and store conditions in merchant queries, plus composite foreign keys. A user who is not a member gets 403, and another tenant's record gives 404 |
| **Input** | Checks of type, length and format, prepared statements, and a 16 KB limit for JSON |
| **Images** | Only JPEG, PNG and WebP. Product photos and covers are stored as WebP of at most 256 KB |
| **Transactions** | One transaction per business action, up to three attempts after a deadlock, replies only after the commit |
| **Repeated requests** | Checkout and stock adjustments use an idempotency key |
| **Audit** | Administrator, merchant and order changes are logged in the same transaction as the change |
| **Credentials** | `.env` files are ignored by Git. Separate, restricted accounts are provided for the API and for monitoring |

Before any public use, the platform would still need HTTPS, an attempt limit shared by all API processes, and an independent security review.

## Team Members

**Group 04**

- Alaa Dere
- Hiba Burhan
- Marah Zaid
- Shorouq Derieh

What each member built, tested and documented is recorded in [Team Contributions](CONTRIBUTIONS.md).

## Project Deliverables

| Deliverable | Location | Status |
|---|---|---|
| Source code, scripts and tests | This repository | Available |
| ERD | [PDF](database/schema/erd/matjari-erd.pdf), [draw.io](database/schema/erd/matjari-erd.drawio), [overview for the report](database/schema/erd/01-conceptual-overview.pdf) | Final, deployed schema of 28 December 2026 |
| DDL | [matjari-schema.sql](database/schema/ddl/matjari-schema.sql) | Final, deployed schema of 28 December 2026 |
| Experiments and evidence | [Evidence matrix](docs/db102/final/EVIDENCE-MATRIX.md), [T01, T02, T04, T05](docs/db102/final/README.md), [T03, T06, T07, T09](docs/db102/database-completion/README.md), [T06 sharding](docs/db102/sharding/README.md), [T08](docs/db102/t08/T08_FINAL_REPORT.md), [full-scale performance](docs/db102/final/FULL-SCALE-PERFORMANCE.md), [earlier demonstrations](docs/db102/p17/README.md) | Available for T01 to T09 |
| Final report (PDF, at most 10 pages) | Not in the repository yet | Pending |
| Demonstration video (at most 15 minutes) | Not linked yet | Pending |
| Contribution table | [CONTRIBUTIONS.md](CONTRIBUTIONS.md) | Available |

## Known Limitations and Pending Integration

| Open item | Depends on | Effect |
|---|---|---|
| Off-site backup storage and removal of old backups (T07) | Database owner | The restore, its integrity checks and an unattended backup succeeded, but backups are kept only on the database server's computer |
| Triggers, routines and scheduled events on the shared server | An account that may see them | The [live verification](database/schema/README.md#live-verification) found no differences, but could not confirm that there are none of these |
| Administrator analytics and 90-day sales of the largest store | Further optimization; deployment of [020](docs/db102/final/evidence/full-scale-migration-020/README.md) would need the owner's approval | Both miss 2 s with eight clients on 50 million orders and events. In the evaluation, 020 corrected the store report but not the administrator page |
| Daily refresh of the event totals | Database owner and operator | Without a schedule, event reports slow down day by day |
| Partitioned analytics copy of `events` (T06) | Instructor | Recommended to stay experimental. If it must be used by the application, the schema gains a table |
| Automatic failover and an application on the replicated pair (T08) | Not planned | The experiment proves manual failover on isolated servers. The shared database itself has no replica |
| Final report and video | Team | Required for the submission |

**Not measured on the shared database:** response times in the browser, checkout and other writes, the write cost and exact size of the new indexes, and the locking effect of 017. The API code has also changed since those measurements. Response times of the current code, including checkout and browser, were measured on the [disposable full-scale copy](#full-scale-response-times) instead. An overview of all performance evidence is in the [performance record](docs/db102/final/PERFORMANCE.md).

**Known technical limits**

- MySQL searches with few matches grow with the number of products and are at risk above one million. The shared catalogue has 12,002.
- The admin overview reads every order in the chosen period, so it grows with the number of orders.
- In the mixed load test, 5 deadlocks remained in stock adjustments. All were retried successfully.
- The shared server uses `innodb_flush_log_at_trx_commit = 2`. A power failure could lose about the last second of confirmed orders.
- The [sharding experiment](#tenant-based-sharding) ran both servers on one laptop with generated, read-only data that fits in memory. It does not support checkout across shards, has no replica and does not predict results at 50 million rows.
- The partitioning experiment on product data showed pruning, but indexed date ranges were not faster on the partitioned table.
- Elasticsearch and Kibana are off in the shared deployment script unless it is started with `MATJARI_SEARCH=1`. They run on one laptop as a single node. See the [bonus evidence](docs/db102/bonus/README.md).

## Further Documentation

| Topic | Start here |
|---|---|
| API | [API guide](docs/MULTI_TENANCY_API.md), [backend notes](apps/api/docs/final-backend-completion.md), [verified contracts](apps/web/API_CONTRACTS_NEEDED.md) |
| Frontend | [Developer guide](apps/web/README.md), [architecture](docs/frontend/ARCHITECTURE.md), [user flows](docs/frontend/USER_FLOWS.md), [multi-tenant model](docs/frontend/MULTI_TENANT.md), [design system](docs/frontend/DESIGN_SYSTEM.md), [testing](docs/frontend/TESTING.md) |
| Database | [Schema guide](database/schema/README.md), [shared database integration](docs/SHARED_DATABASE_INTEGRATION.md), [orders and transactions](docs/db102/orders-transactions.md) |
| Course evidence | [Evidence matrix](docs/db102/final/EVIDENCE-MATRIX.md), [final evidence](docs/db102/final/README.md), [performance](docs/db102/final/PERFORMANCE.md), [replication](docs/db102/t08/T08_FINAL_REPORT.md), [all DB-102 documents](docs/db102/README.md) |
| All guides | [Documentation index](docs/README.md) |

Some of these documents record an earlier phase of the project. Where they differ, this README describes the current state.

This repository contains no open-source license.

---

<div align="center">

**Matjari** · Group 04 · DB-102 Advanced Database Systems · An-Najah National University · Fall 2026

</div>
