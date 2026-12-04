# Matjari — Multi-Tenant eCommerce Platform

**[Live Demo](https://matjari-three.vercel.app/)**

Matjari is a multi-tenant, multi-store eCommerce project for **Advanced Database Systems — Fall 2026**. It demonstrates how a shared platform can serve independent businesses. Each business is a **tenant** and can own several **stores**. Stores contain products, inventory and orders.

The frontend has two modes. Without `VITE_API_URL`, the local demo uses fictional browser data. With `VITE_API_URL`, it uses the Express/MySQL API for authentication, public stores, tenant store management, and platform administration. Guests can browse public stores. Product, inventory, order, checkout, account, analytics, and monitoring integrations remain separate work and show placeholders in API mode.

## Frontend demo features

These features use local mock data in demo mode.

| Area | Implemented features |
| --- | --- |
| Customer | Product and store browsing, search and filters, protected shopping cart, demo checkout, order history and current-status tracking, local demo accounts and profile editing |
| Seller | Tenant-scoped dashboard, multi-store switching, store creation, product management, inventory updates, order management and sales overview |
| Admin | Platform overview, tenant and store management, analytics and sample monitoring events |
| Shared | Light/Dark themes, responsive layouts, demo role-based access control (RBAC), shared mock data and localStorage persistence |

Order tracking shows the current demo status, without shipment tracking numbers or delivery estimates. Checkout collects no payment.

## Technology stack

- **Implemented frontend:** React 19, React DOM, React Router 7, Vite 8, JavaScript/JSX, CSS, Lucide React icons, React Context and browser localStorage. ESLint and Node's built-in test runner support verification.
- **API-backed scope:** Node.js, Express 5, MySQL via mysql2, bcrypt, JWT and Sharp. The API implements registration/login, tenant-scoped store operations, store media and categories, and platform administration; it does not run migrations automatically.
- **Other integrations:** product/catalog, inventory, orders/checkout, account, analytics and monitoring remain pending in API mode. Redis, Elasticsearch and Kibana are not connected by this feature.

## Repository structure

```text
Matjari/
├── apps/
│   ├── api/                 # Express authentication, store and administration API
│   └── web/                 # React/Vite frontend
│       ├── public/          # Static icons and bundled fallback store covers
│       ├── src/             # Marketplace, customer, seller, admin and shared logic
│       ├── tests/           # Node and optional browser suites
│       ├── PHASE4.md        # Historical integration report
│       ├── PHASE5.md        # Historical customer report
│       ├── DEMO_RBAC.md     # Access-control report
│       ├── PHASE6.md        # Theme and QA report
│       └── vercel.json      # SPA rewrite
├── docs/                    # Documentation index and frontend guides
├── database/                # Schema, generators and review-only SQL proposals
└── infrastructure/          # Placeholder; no deployment infrastructure yet
```

## Prerequisites

Install Git, Node.js and npm. Neither package declares a project-level `engines` or `packageManager` field. The locked frontend tools require Node **20.19+ on the 20.x line, 22.13+ on the 22.x line, or 24+**. This documentation task verified Node **22.23.2** and npm **10.9.8**. There is no explicit npm minimum in the project.

No database, API server or environment file is required for the frontend demo.

## Getting started

```bash
git clone https://github.com/MarahZaid/Matjari.git
cd Matjari
npm ci --prefix apps/web
npm run dev --prefix apps/web
```

Open the URL printed by Vite, normally `http://localhost:5173`. Vite chooses another port if the default is occupied. `npm install --prefix apps/web` is an alternative when intentionally updating dependencies; `npm ci` uses the committed lockfile for a repeatable install. There is no root npm workspace or root package script.

For API mode, configure the API and frontend locally using the [API setup](docs/MULTI_TENANCY_API.md) and the existing `.env.example` files. Never commit environment files or credentials. Check the [shared database integration guide](docs/SHARED_DATABASE_INTEGRATION.md) before manually applying any proposed schema or synthetic-data changes.

## Production build

```bash
npm run build --prefix apps/web
npm run preview --prefix apps/web
```

The build writes `apps/web/dist`. Preview normally opens at `http://localhost:4173`; use the printed URL.

## Testing

```bash
npm test --prefix apps/api
npm test --prefix apps/web
npm run lint --prefix apps/web
npm run build --prefix apps/web
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s database/tests -v
```

The API tests use a local HTTP server and fake database objects, not MySQL. Frontend Node tests use mocks/demo data. The Python tests reconstruct the seed and inspect generated proposals offline; they do not execute SQL. Optional browser suites require a running frontend plus externally supplied Playwright and Chrome. Real MySQL integration requires a separately provisioned disposable database and manual checks in the [integration guide](docs/SHARED_DATABASE_INTEGRATION.md).

## Demo access

With API mode disabled, start as a **Guest**, or open `/login` and select a **Customer Demo**, a tenant-associated **Seller Demo**, or **Platform Admin Demo**. No password is requested. `/register` creates a local customer profile using fictional details.

Customer login is required for cart, account and checkout. A guest's Add to Cart action returns to the product after customer login; press Add to Cart again. Sellers and admins receive an access-denied page for customer tools. Sign out before choosing a different role or seller tenant.

**Reset Demo Data** asks for confirmation and restores the seed, removes local edits and orders, signs out and clears the cart. Theme preference is retained. See [demo authentication and RBAC](docs/frontend/DEMO_AUTH_RBAC.md).

## Deployment

The [hosted demo](https://matjari-three.vercel.app/) is intended as a frontend demonstration. API availability depends on the deployment configuration; verify it independently.

The frontend supports Vercel deployment with `apps/web` as the Root Directory, Vite as the framework, `npm run build` as the Build Command and `dist` as the Output Directory. The repository includes a SPA rewrite for deep links. See the [deployment guide](docs/frontend/DEPLOYMENT.md).

## Project status

The demo stores records and sessions locally in the browser and is intended for one active tab. API mode provides real authentication and server-side tenant/admin checks for the implemented scope; it is not a complete commerce backend. No real payment processing, shipping integration or live telemetry is included.

Active tenant members with either `owner` or `seller` role can list, create and edit that tenant's stores and manage their covers. Platform-admin status and membership management is separate; platform admins do not implicitly receive tenant membership. The API rechecks active users and membership on protected requests.

JWTs expire after eight hours. Sign-out removes the token from the browser session but does not revoke a copied token on the server; a copied token remains usable until expiry unless the user is disabled. Login and registration have separate per-IP, per-process limits of five attempts per 15 minutes. They include successful and invalid attempts, reset on restart, and are not shared across instances. Public or multi-instance deployment needs a trusted shared/edge limiter, proxy configuration, HTTPS, XSS protections and a separate security review.

### Staging notes

Do not stage local `.env` files, credentials, build outputs or dependencies. The old generic storefront illustrations in `apps/web/public/store-covers/` are unreferenced and should not be staged: `amber.svg`, `blue.svg`, `coral.svg`, `indigo.svg`, `lavender.svg`, `ochre.svg`, `olive.svg`, `rose.svg`, `sage.svg`, `slate.svg`, `teal.svg`, and `terracotta.svg`. The 36 category WebP fallbacks and their README are used by the public directory.

## Documentation

- [Shared database integration guide](docs/SHARED_DATABASE_INTEGRATION.md)
- [Multi-tenancy and administration API](docs/MULTI_TENANCY_API.md)
- [Documentation index](docs/README.md)
- [Frontend developer guide](apps/web/README.md)
- [Architecture](docs/frontend/ARCHITECTURE.md)
- [Pages and routes](docs/frontend/PAGES_AND_ROUTES.md)
- [User flows](docs/frontend/USER_FLOWS.md)
- [Demo authentication and RBAC](docs/frontend/DEMO_AUTH_RBAC.md)
- [Multi-tenant model](docs/frontend/MULTI_TENANT.md)
- [Design system](docs/frontend/DESIGN_SYSTEM.md)
- [Deployment](docs/frontend/DEPLOYMENT.md)
- [Testing](docs/frontend/TESTING.md)

## Team members

- Alaa Dere
- Hiba Burhan
- Marah Zaid
- Shorouq Derieh

**Advanced Database Systems — Fall 2026**
