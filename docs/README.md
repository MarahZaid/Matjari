# Matjari documentation

Matjari is an integrated application: a React website, an Express API, MySQL and Redis, with optional Elasticsearch and Kibana. Start with the [project README](../README.md) for architecture and course status, and [run the integrated application](../README.md#run-the-integrated-application) for setup.

The frontend also has an optional [Demo Mode](../README.md#optional-development-and-testing-demo-mode) for interface development. It uses sample data in the browser and no database, and was not used for any database experiment or measurement.

## API, database and operations

| Guide | Contents |
| --- | --- |
| [API guide](MULTI_TENANCY_API.md) | Endpoints, authorization, limits and local verification |
| [Backend notes](../apps/api/docs/final-backend-completion.md) | Sales, onboarding, events, health and monitoring |
| [Verified API contracts](../apps/web/API_CONTRACTS_NEEDED.md) | What each page uses and how it was checked |
| [Orders and transactions](db102/orders-transactions.md) | Checkout, order lifecycle, isolation experiments |
| [Schema, ERD and DDL](../database/schema/README.md) | Submission files and how they are generated |
| [Shared database integration](SHARED_DATABASE_INTEGRATION.md) | Rules for manual changes to a shared database |
| [Shared deployment runbook](SHARED_DEPLOYMENT_RUNBOOK.md) | Starting, checking and stopping the shared site |

## Course evidence

- [Evidence matrix: every requirement, its result and what is open](db102/final/EVIDENCE-MATRIX.md)
- [Final evidence for T01, T02, T04 and T05](db102/final/README.md)
- [Performance results: historical, reduced-scale and full-scale](db102/final/PERFORMANCE.md)
- [Bonus: Elasticsearch and Kibana](db102/bonus/README.md)
- [Final dataset, partitioning, recovery and monitoring: T03, T06, T07 and T09](db102/database-completion/README.md)
- [Tenant-based sharding, isolated experiment: T06](db102/sharding/README.md)
- [Replication and controlled failover, isolated experiment: T08](db102/t08/T08_FINAL_REPORT.md)
- [Earlier demonstrations for T06, T07 and T09](db102/p17/README.md)
- [All DB-102 documents](db102/README.md)

## Frontend guides

These guides were written for the browser demo and checked on October 27, 2026. The routes and layouts also serve the connected site, but statements about sessions, storage and data describe the demo.

| Guide | Contents |
| --- | --- |
| [Architecture](frontend/ARCHITECTURE.md) | Providers, state, selectors and persistence |
| [Pages and routes](frontend/PAGES_AND_ROUTES.md) | All route definitions, layouts and roles |
| [User flows](frontend/USER_FLOWS.md) | Shopping, seller operations and administration |
| [Demo authentication and RBAC](frontend/DEMO_AUTH_RBAC.md) | Session model, access matrix and isolation |
| [Multi-tenant model](frontend/MULTI_TENANT.md) | Tenant/store ownership and visibility |
| [Design system](frontend/DESIGN_SYSTEM.md) | Themes, tokens, components and accessibility |
| [Demo Mode hosting](frontend/DEPLOYMENT.md) | Static hosting of the frontend-only demo: settings, deep links and troubleshooting |
| [Testing](frontend/TESTING.md) | Commands, coverage, current results and limits |

See also the [project overview](../README.md) and [frontend developer guide](../apps/web/README.md).

## Existing implementation reports

These reports are kept as a record of their implementation phase:

- [Phase 4: shared frontend integration](../apps/web/PHASE4.md)
- [Phase 5: customer shopping](../apps/web/PHASE5.md)
- [Phase 5.1: demo access control](../apps/web/DEMO_RBAC.md)
- [Phase 6: frontend polish and QA](../apps/web/PHASE6.md)

Phase 4's unguarded role controls, legacy cart import and customer selector were replaced by session-based guards. Phase 5's password field was removed in Phase 5.1. Use the current guides for setup and behavior; retain those older statements as historical context.
