# Team Contributions

**Matjari · Group 04 · DB-102 Advanced Database Systems**

Matjari was built by four students. Each member was responsible for one functional module and also took on database, integration and validation work as the project grew. This document describes that work up to 31 December 2026 and links it to the repository.

Members appear in alphabetical order, and every section has the same structure. Work that several members built in succession is described under [Collaborative work](#collaborative-work).

## Overview

| Member | Original functional module | Application development | Database engineering and experiments | Integration and validation |
|---|---|---|---|---|
| **Alaa Dere** | Customers, analytics and large data | Customer account page; administrator analytics API and dashboard | Initial database schema; customer and analytics experiments; tenant sharding; full-scale evaluation of migration 020 | Account and checkout integration; full-scale performance validation; database hosting |
| **Hiba Burhan** | Products and inventory | Products, categories, images, stock and public catalogue; initial Elasticsearch search and Kibana setup | Product schema migrations; catalogue and inventory experiments; partitioning and recovery demonstrations; replication and high availability | Migration rehearsal; first shared API entry point; acceptance test; failover and recovery validation |
| **Marah Zaid** | Multi-tenancy and administration | Sign-in, tenants, stores and administration; React frontend and redesign; Kibana dashboards | Query optimization; transaction and concurrency experiments; sharding validation; final ERD and DDL | Frontend and backend integration; shared deployment; Elasticsearch integration, synchronization and fallback |
| **Shorouq Derieh** | Orders and transactions | Cart, checkout, orders and payments; Redis sessions; merchant and monitoring APIs | 50-million-record load; event partitioning; backup and recovery; alert experiments | Database completion; restore and backup records; monitoring review |

## Alaa Dere

### Original functional module

Customers, analytics and large data: customer accounts and addresses, marketplace events, administrator reports and data-loading experiments.

### Application development

- Built the customer account page for viewing and editing the profile, phone number and addresses.
- Built the administrator analytics API and dashboard: overview, event activity, daily trends and date filters.

### Database engineering and experiments

- Designed the initial 17-table schema with composite tenant keys, the base for all later migrations.
- Wrote a synthetic data generator and a plan for loading large data.
- Carried out T01 to T05 experiments on 19,060 records: query plans, four candidate indexes, two loading methods, isolation levels and eight-worker lock tests.
- Implemented tenant-based sharding for T06: router, data placement, shard schema and cross-shard queries. All 34 query cases on two live shards equalled a single server.
- Evaluated migration 020 on a disposable full-scale database: dashboards without and with it, and checkout correctness for 13,772 orders.

### Integration and validation

- Connected the account page to the team's customer API and checkout.
- Tested the dashboard and account page in a real browser against a disposable database.
- Carried out the full-scale performance validation: prepared the disposable database, verified its correctness and measured 102 API, checkout and browser cases.
- Hosted the shared database server and supplied its restore and backup results. Operated the dedicated source server in the T08 experiments.

### Supporting evidence

- **Pull requests:** [#9](https://github.com/MarahZaid/Matjari/pull/9), [#15](https://github.com/MarahZaid/Matjari/pull/15), [#26](https://github.com/MarahZaid/Matjari/pull/26). Integration commit: [`558af8a`](https://github.com/MarahZaid/Matjari/commit/558af8ad5f35884eec6108f7f17c2a320f7725b6). Full-scale validation: [`2d77e1f`](https://github.com/MarahZaid/Matjari/commit/2d77e1f460a6cc6c6c40eddea8004c8465bf6c63).
- **Implementation:** [account page](apps/web/src/customer/ApiAccount.jsx), [analytics API](apps/api/src/analytics.js), [analytics dashboard](apps/web/src/admin/ApiAnalytics.jsx), [migration 001](database/migrations/001_create_matjari.sql), [schema guide](database/README_TEAM.md), [data generator](database/generators/feature4-data.mjs), [shard router](database/experiments/sharding/router.mjs), [shard placement](database/experiments/sharding/placement.mjs).
- **Experiments:** [T01 to T05 results](docs/db102/feature4/results.md), [evidence guide](docs/db102/feature4/README.md), [large-data plan](docs/db102/feature4/large-data-plan.md), [sharding equivalence](docs/db102/sharding/evidence/s4b2.json), [migration 020 at full scale](docs/db102/final/evidence/full-scale-migration-020/README.md).
- **Validation and operations:** [full-scale performance](docs/db102/final/FULL-SCALE-PERFORMANCE.md) with its [correctness checks](docs/db102/final/evidence/final-performance/correctness-summary.json), [browser test](docs/db102/feature4/dashboard-validation.md), [shared database guide](docs/db102/shared-runtime.md), [restored-data checks](docs/db102/database-completion/evidence/t07-restored-logical-verification.txt), [backup deployment](docs/db102/database-completion/evidence/t07-recurring-backup.txt), [scheduled run](docs/db102/database-completion/evidence/t07-cron-execution.txt), [T08 source workload](infrastructure/replication/alaa-batch-e.py).

## Hiba Burhan

### Original functional module

Products and inventory: categories, products, images, stock, stock movements, the public catalogue and search.

### Application development

- Built the product, category, image and stock APIs, with movement history, audit entries and protection against repeated requests.
- Built the public catalogue with filters and cursor pagination, and the merchant product and inventory pages.
- Built the initial Elasticsearch search implementation: index, transactional outbox, worker, rebuild and ranked results checked against MySQL. Carried out the initial Kibana setup.

### Database engineering and experiments

- Wrote migrations 005 to 010 for images, stock movements, constraints, the search outbox and the catalogue index.
- Carried out T01 to T03 experiments on 100,000 products: loading, query ranking, pagination, search, and the read and write cost of indexes.
- Carried out T04 and T05 experiments on stock: isolation levels, lost updates, deadlocks, retry, crash recovery and eight-worker tests.
- Demonstrated weekly partitioning (T06), timed backups with point-in-time recovery (T07) and a lock-wait alert (T09).
- Implemented replication and high availability (T08): local experiments, a physical replica of 74,308,796 rows on a second computer, and encrypted replication with GTIDs.

### Integration and validation

- Rehearsed the product migrations on a restored backup and documented their deployment.
- Prepared the first shared-database entry point for the API and its safety checks.
- Tested each product area against a real database and recorded the shared acceptance test.
- Carried out the cross-machine T08 experiments with Alaa: replication lag, controlled failover, recovery, reverse replication and failback.

### Supporting evidence

- **Pull request:** [#13](https://github.com/MarahZaid/Matjari/pull/13). Later experiments: [`279efae`](https://github.com/MarahZaid/Matjari/commit/279efae863095c23d0e17e1ed3bf1b6784b9bc7b). Replication: [`159a225`](https://github.com/MarahZaid/Matjari/commit/159a225e3f8abf42eb2766a170c3810cb8000fb7).
- **Implementation:** [products](apps/api/src/products.js), [categories](apps/api/src/product-categories.js), [images](apps/api/src/product-media.js), [inventory](apps/api/src/inventory.js), [catalogue](apps/api/src/public-catalogue.js), [search](apps/api/src/search), [product page](apps/web/src/seller/ProductWorkspace.jsx), [inventory page](apps/web/src/seller/InventoryWorkspace.jsx), migrations [005](database/migrations/005_proposed_product_media.sql) to [010](database/migrations/010_proposed_products_store_newest_index.sql).
- **Experiments:** [catalogue](docs/db102/catalogue-benchmark.md), [query ranking and index cost](docs/db102/p18/README.md), [transactions and concurrency](docs/db102/transactions-concurrency-experiments.md), [partitioning, recovery and alert](docs/db102/p17/README.md), [replication and high availability](docs/db102/t08/T08_FINAL_REPORT.md).
- **Validation and operations:** [test checklist](docs/db102/products-inventory-checklist.md), [migration rehearsal](docs/db102/shared-products-rehearsal.md), [schema deployment](docs/db102/product-schema-deployment.md), [shared entry point](apps/api/scripts/shared-api.mjs), [shared database guide](docs/db102/shared-runtime.md), [acceptance test](docs/db102/shared-products-acceptance.md), [search design](docs/db102/product-search.md), [Kibana check](docs/db102/evidence/p86-kibana-20261211T175135Z.json), [replicated workload](docs/db102/t08/evidence/batch-e-live.md), [failover and failback](docs/db102/t08/evidence/batch-f-live.md).

## Marah Zaid

### Original functional module

Multi-tenancy and administration: tenants, stores, users, roles, authorization, tenant isolation and platform administration.

### Application development

- Built registration, sign-in, role and membership checks, store management, the store directory and the administrator API.
- Built the first React application and its later redesign, including dashboards, product galleries, sign-in pages and the home page.
- Integrated Elasticsearch into the complete system, with read-only index synchronization and MySQL fallback search, and built three Kibana dashboards.

### Database engineering and experiments

- Recorded the shared-schema decision, and wrote migrations 002, 003 and 016 to 020, the transaction helper with deadlock retry and the tenant locks.
- Carried out T01 to T05 experiments on administration data, and the final T01, T02, T04 and T05 experiments.
- Released query and index improvements on the shared database, measured before and after. Tested migration 020 as an undeployed proposal.
- Validated sharding for T06 with an isolated laboratory, six real outages with recovery, and a fair benchmark on scaled data.

### Integration and validation

- Integrated the frontend, backend, database completion, performance and replication work, and prepared the shared deployment.
- Produced the final ERD and DDL and compared them with the live schema.
- Wrote the final performance measurement tools, the evidence matrix and the project guides.

### Supporting evidence

- **Pull requests:** module [#10](https://github.com/MarahZaid/Matjari/pull/10), [#11](https://github.com/MarahZaid/Matjari/pull/11), [#12](https://github.com/MarahZaid/Matjari/pull/12); frontend [#1](https://github.com/MarahZaid/Matjari/pull/1) to [#8](https://github.com/MarahZaid/Matjari/pull/8), [#17](https://github.com/MarahZaid/Matjari/pull/17), [#20](https://github.com/MarahZaid/Matjari/pull/20), [#23](https://github.com/MarahZaid/Matjari/pull/23), [#24](https://github.com/MarahZaid/Matjari/pull/24), [#27](https://github.com/MarahZaid/Matjari/pull/27); database and search [#19](https://github.com/MarahZaid/Matjari/pull/19), [#21](https://github.com/MarahZaid/Matjari/pull/21), [#22](https://github.com/MarahZaid/Matjari/pull/22), [#25](https://github.com/MarahZaid/Matjari/pull/25), [#29](https://github.com/MarahZaid/Matjari/pull/29), [#33](https://github.com/MarahZaid/Matjari/pull/33); documents [#28](https://github.com/MarahZaid/Matjari/pull/28), [#30](https://github.com/MarahZaid/Matjari/pull/30), [#32](https://github.com/MarahZaid/Matjari/pull/32). Integration commits: [`fe19c16`](https://github.com/MarahZaid/Matjari/commit/fe19c16a7abe4620bd296b7910339df062a2c688), [`5e379d2`](https://github.com/MarahZaid/Matjari/commit/5e379d2dcf1fbf4bc60b81b40bb607fb6e177463), [`b84340e`](https://github.com/MarahZaid/Matjari/commit/b84340e54d66aed05db44b6d2789b716ee50117b), [`8b4b7a8`](https://github.com/MarahZaid/Matjari/commit/8b4b7a8fe20757b9ec350004a02c0e0eacf94ca6). Final experiments: [`d0603bd`](https://github.com/MarahZaid/Matjari/commit/d0603bdd1b70ef90f82f01e0b1b5e394a5686f35).
- **Implementation:** [application](apps/api/src/app.js), [administration](apps/api/src/admin.js), [stores](apps/api/src/store-management.js), [store directory](apps/api/src/store-directory.js), [transactions](apps/api/src/transaction.js), [tenant locks](apps/api/src/tenant-lock.js), migrations [002](database/migrations/002_proposed_store_media.sql) and [003](database/migrations/003_proposed_store_categories.sql).
- **Experiments:** administration [script](database/experiments/run-db102.mjs) and [results](docs/db102/results.md), [T01](docs/db102/final/T01.md), [T02](docs/db102/final/T02.md), [T04](docs/db102/final/T04.md), [T05](docs/db102/final/T05.md), [shared release](docs/db102/final/evidence/final-50m/release/README.md), [migration 020](docs/db102/final/evidence/advanced-report-optimization/README.md), sharding [laboratory](docs/db102/sharding/isolated-lab.md) and [benchmark](docs/db102/sharding/fair-benchmark.md).
- **Validation and operations:** [schema decision](docs/db102/ADR-shared-schema.md), [ERD](database/schema/erd/matjari-erd.pdf), [DDL](database/schema/ddl/matjari-schema.sql), [live schema comparison](database/schema/live-verification.json), [search and Kibana](docs/db102/bonus/README.md), [deployment runbook](docs/SHARED_DEPLOYMENT_RUNBOOK.md), [performance record](docs/db102/final/PERFORMANCE.md), [evidence matrix](docs/db102/final/EVIDENCE-MATRIX.md), [frontend guide](docs/frontend/ARCHITECTURE.md).

## Shorouq Derieh

### Original functional module

Orders and transactions: cart, checkout, orders, order items, payments, cancellation and concurrency control.

### Application development

- Built the cart, the atomic checkout across several stores, order processing, payments and cancellation with stock restoration.
- Built the live cart, checkout and order pages for shoppers and merchants.
- Built Redis sessions and sign-out, the customer profile and address API, merchant onboarding, merchant sales, event recording and the monitoring API.

### Database engineering and experiments

- Wrote migration 011 for repeatable checkout requests, and the atomic checkout and order transactions.
- Wrote the resumable loader and recorded the load of 10 million orders and 40 million events into the shared database (T03).
- Carried out T04 and T05 experiments on orders: isolation levels, deadlock prevention and crash recovery.
- Compared monthly partitions of 800,000 events with an unpartitioned copy (T06).
- Carried out the point-in-time recovery drill (T07), and the lock-wait, deadlock and Redis alert drill (T09).

### Integration and validation

- Tested customers, cart, checkout, Redis and deadlock handling against real servers.
- Wrote the scheduled backup script and documented the full restore, its integrity checks and the unattended backup.
- Completed the final monitoring review, the database completion report and the demonstration guide.

### Supporting evidence

- **Pull requests:** [#14](https://github.com/MarahZaid/Matjari/pull/14), [#16](https://github.com/MarahZaid/Matjari/pull/16), [#31](https://github.com/MarahZaid/Matjari/pull/31). Database completion: [`576ee2a`](https://github.com/MarahZaid/Matjari/commit/576ee2a52488181f1cfbe4e0b583ae4c2248c8ec), [`a40535e`](https://github.com/MarahZaid/Matjari/commit/a40535ef8881e6ddc91a9e424f9fe7e40b904613). Integration commit: [`b3c5a4e`](https://github.com/MarahZaid/Matjari/commit/b3c5a4e9e9e5f0a70990140d5c2d59ab9f257fd0).
- **Implementation:** [cart](apps/api/src/cart.js), [checkout](apps/api/src/checkout.js), [orders](apps/api/src/orders.js), [customer pages](apps/web/src/customer/LivePages.jsx), [merchant orders](apps/web/src/seller/LiveOrders.jsx), [Redis](apps/api/src/redis.js), [customers](apps/api/src/customers.js), [addresses](apps/api/src/customer-addresses.js), [merchant API](apps/api/src/merchant.js), [events](apps/api/src/events.js), [monitoring](apps/api/src/monitoring.js), [migration 011](database/migrations/011_proposed_checkout_requests.sql), [loader](apps/api/scripts/shared-seed.mjs).
- **Experiments:** [load verification](docs/db102/database-completion/evidence/shared-full-verification.json), [orders and transactions](docs/db102/orders-transactions.md), [deadlock runbook](docs/db102/deadlock-runbook.md), [partitioning](docs/db102/database-completion/evidence/t06-partition.json), [recovery drill](docs/db102/database-completion/evidence/t07-recovery.json), [alert drill](docs/db102/database-completion/evidence/t09-monitor.json).
- **Validation and operations:** tests for [Redis](apps/api/scripts/verify-redis.mjs), [checkout](apps/api/scripts/verify-checkout.mjs) and [deadlocks](apps/api/scripts/verify-deadlocks.mjs), [full restore](docs/db102/database-completion/evidence/t07-full-restore.md), [backup script](database/completion/scheduled-backup.sh), [monitoring review](docs/db102/database-completion/evidence/t09-final-dashboard-review.txt), [completion report](docs/db102/database-completion/README.md), [demonstration guide](docs/db102/database-completion/final-demo-guide.md).

## Course objective matrix

The table shows where each member's recorded work supports a course topic.

| Topic | Alaa Dere | Hiba Burhan | Marah Zaid | Shorouq Derieh |
|---|---|---|---|---|
| **T01** Query processing | Customer and analytics plans | Catalogue plans and ranking | Administration queries; final ranking | – |
| **T02** Optimization | Four candidate indexes; full-scale performance and migration 020 evaluation | Catalogue indexes, migration 010 | Migrations 016 to 020; shared release; measurement tools | – |
| **T03** Schema and data | Initial schema, generator, loading comparison | Migrations 005 to 010, catalogue data | Tenancy decision, administration data, final ERD and DDL | Migration 011, 50-million-record load |
| **T04** Transactions | Isolation on customer data | Isolation and crash tests on stock | Administration; final atomicity and crash tests | Checkout transactions, isolation, crash recovery |
| **T05** Concurrency | Eight-worker lock tests | Stock contention and deadlocks | Retry helper; final race and deadlock tests | Deadlock prevention for orders |
| **T06** Partitioning | – | Weekly product partitions | – | Monthly event partitions |
| **T06** Sharding | Implementation and equivalence test | – | Laboratory, real outages, fair benchmark | – |
| **T07** Backup and recovery | Server operation and results | Point-in-time recovery demonstration | – | Recovery drill, backup script, restore records |
| **T08** Replication (optional) | Source server operation, workload and joint failover drill | Implementation, replica, failover, recovery and failback | – | – |
| **T09** Monitoring | – | Lock-wait alert demonstration | Monitoring page and clock handling | Monitoring API, alert drill, final review |
| **Bonus** Elasticsearch | – | Initial search implementation: index, outbox and worker | System integration, index synchronization, fallback search | – |
| **Bonus** Kibana | – | Initial setup and check | Three dashboards | – |

## Collaborative work

| Area | How the work was combined |
|---|---|
| **Tenant sharding** | Alaa implemented the router, placement and queries, and showed equal answers on live shards, with simulated failure tests. Marah added the container laboratory, [real outages](docs/db102/sharding/evidence/s7c-outage.json), the scaled benchmark and the fairness analysis |
| **Full-scale performance** | Marah wrote the [measurement tools](database/experiments/final-performance/README.md) and migration 020. Alaa prepared the disposable full-scale database, ran the validation and evaluated migration 020 on it |
| **Replication and high availability** | Hiba implemented the experiment and operated the replica. Alaa hosted and operated the dedicated source. Both carried out the [failover drill](docs/db102/t08/evidence/batch-f-live.md) together. The source was restored from the backup of the dataset loaded by Shorouq |
| **Backup and recovery** | Shorouq developed the recovery drill and backup script and documented the results. Alaa supplied the results from the shared database server |
| **Customer accounts** | Alaa and Shorouq each developed a customer API. The final version combines Shorouq's API with Alaa's account page, integrated by Alaa |
| **Administrator analytics** | Alaa built the API and dashboard. Marah added [daily event totals](apps/api/src/event-rollup.js), the proposed [order totals](apps/api/src/order-totals.js) and the measurements on large data |
| **Merchant sales** | Shorouq built the API. Marah built the page and optimized the queries |
| **Search and Kibana** | Hiba built the initial Elasticsearch search (index, outbox and worker) and set up Kibana. Marah integrated search into the complete system, added index synchronization, fallback search and the Kibana dashboards, and validated them on shared data |
| **Monitoring** | Shorouq built the metrics and alerts API. Marah built the administrator page and the metrics export |
| **Partitioning** | Hiba tested products by week, and Shorouq tested events by month |
| **Sessions** | Marah built sign-in with signed tokens. Shorouq added Redis sessions and sign-out |
| **Connected pages** | Hiba connected products and inventory, Shorouq cart and orders, and Alaa accounts and analytics. Marah integrated them in the common redesign |

Git records one author for each commit. Team discussions and joint sessions are therefore not listed separately.

## Work in progress

| Item | Status |
|---|---|
| Final report and demonstration video | In preparation by the team |
