# Matjari frontend developer guide

The React/Vite frontend of the marketplace, customer, merchant and administration areas. It is one part of the integrated application: with `VITE_API_URL` set it works with the Matjari API, MySQL and Redis. Without it, the site runs in an optional Demo Mode on sample data, for interface development only. The verified status of every endpoint, and what the shared deployment still needs, is in [API_CONTRACTS_NEEDED.md](API_CONTRACTS_NEEDED.md). See the [project overview](../../README.md) and [documentation index](../../docs/README.md).

## Directory structure

```text
apps/web/
├── public/             # Favicon and icon sprite
├── src/
│   ├── admin/          # Platform layout, pages and model helpers
│   ├── auth/           # Session model and route guards
│   ├── components/     # Shared marketplace UI
│   ├── context/        # Cart context and provider
│   ├── customer/       # Demo auth, profile, checkout and orders
│   ├── data/           # Base marketplace seed
│   ├── pages/          # Public marketplace and cart pages
│   ├── platform/       # Shared state, persistence and selectors
│   ├── seller/         # Tenant-scoped workspace and mutations
│   ├── services/       # Catalog/cart helpers
│   ├── styles/         # Tokens, shared controls, shop and workspace styles
│   ├── theme/          # Theme preference and toggle
│   ├── ui/             # Shared headings, dialogs, tables, charts and workspace frame
│   └── App.jsx         # Router and provider composition
├── tests/              # Node assertions and optional Chrome suites
├── index.html          # Entry document and early theme initialization
├── vite.config.js      # Vite React plugin
└── vercel.json         # SPA deep-link rewrite
```

## Install and run

First set up MySQL, Redis and the API as described in [Run the integrated application](../../README.md#run-the-integrated-application). Commands here run from the repository root:

```bash
npm ci --prefix apps/web
cp apps/web/.env.example apps/web/.env     # sets VITE_API_URL=http://localhost:5000
npm run dev --prefix apps/web
```

Vite normally serves `http://localhost:5173` and selects another port if occupied. Open the printed URL. The API accepts only the address in its `CORS_ORIGIN`, so change that too when the port differs. To bind a specific local interface/port:

```bash
npm run dev --prefix apps/web -- --host 127.0.0.1 --port 5180
```

`npm install --prefix apps/web` is available when intentionally updating dependencies. The lockfile install is preferred for a repeatable checkout.

## Build, lint and tests

```bash
npm run build --prefix apps/web
npm run preview --prefix apps/web -- --host 127.0.0.1
npm run lint --prefix apps/web
npm test --prefix apps/web
```

Build writes `apps/web/dist`; preview normally uses port 4173. The Node test command runs every `tests/*.test.js` file. Browser scripts `test:browser` and `test:polish` check the demo and require a running frontend and externally supplied Playwright/Chrome. `test:stack` checks the connected site on a private MySQL, Redis and API that it starts and stops itself (`tests/live.stack.sh`). `test:polish` accepts `THEMES` and `WIDTHS` to split its matrix over parallel runs. `test:shopfront` checks the product page, sign-in and registration; it builds the site itself and answers every API request from the test file, so it needs only Playwright and Chrome. `test:home`, `test:pages` does the same for the home page, scroll reveals and card interactions.

`test:live` checks the connected site. It creates and changes records, so it refuses to start unless both addresses are loopback and `LIVE_DISPOSABLE=yes` is set. Never point it at a shared database:

```bash
LIVE_DISPOSABLE=yes LIVE_PASSWORD=… WEB_URL=http://127.0.0.1:5180 API_URL=http://127.0.0.1:5998 npm run test:live --prefix apps/web
```

It signs in as `customer@`, `merchant@` and `admin@example.test` (override with `LIVE_CUSTOMER_EMAIL` and so on). The API allows only a few sign-ins per 15 minutes, so restart the disposable API between runs.

See [testing](../../docs/frontend/TESTING.md) for exact commands, environment variables, results and limitations.

## Optional Demo Mode

Demo Mode is for interface development and the demo browser tests. It uses sample data and no API or database, and is not the environment of the database experiments, the performance validation or the final evaluation. The empty variable overrides `apps/web/.env`:

```bash
VITE_API_URL= npm run dev --prefix apps/web
```

### Demo login and state reset

At `/login`, select a customer, a seller for a specific tenant, or Platform Admin Demo. No password is requested. `/register` adds a local customer using fictional contact details. Guests browse publicly, but cart/account/checkout require a customer. Seller/admin branches require their exact role; wrong-role sessions see 403 UI. A guest Add to Cart redirects without changing the bag; after customer login, add explicitly again.

Sign Out clears the session, cart and selected context while preserving orders and edits. Change seller tenants by signing out and choosing another seller. Customer order URLs/references resolve only owned orders. See [demo authentication and RBAC](../../docs/frontend/DEMO_AUTH_RBAC.md).

The `matjari-demo-v1` localStorage entry holds the versioned graph and session. **Reset Demo Data** asks for confirmation. Cancel preserves data; confirm restores the seed, removes created profiles/orders/edits and signs out. `matjari-theme` is independent and retained. Invalid saved data is preserved while a seed runs in memory; confirmed reset replaces it. Storage failures allow in-memory use with a notice. Use one active tab on one origin.

### Static hosting of the demo

These settings publish only the frontend in Demo Mode, not the database-backed marketplace.

| Setting | Value |
| --- | --- |
| Framework | Vite |
| Root Directory | `apps/web` |
| Install Command | `npm ci` |
| Build Command | `npm run build` |
| Output Directory | `dist` |

[vercel.json](vercel.json) provides the SPA rewrite. Test direct visits and refreshes with each role after deployment. See the [deployment guide](../../docs/frontend/DEPLOYMENT.md) for asset checks and limitations.

## Troubleshooting

- **npm cannot find scripts:** run from the repository root with `--prefix apps/web`, or enter `apps/web` and omit the prefix.
- **Unsupported Node version:** match the locked tool requirements listed in the root prerequisites, then reinstall with `npm ci`.
- **Different demo records:** ports/domains are different origins and have separate storage.
- **Login redirect/403:** select the required role; admin does not inherit seller/customer tools.
- **Unexpected cart changes:** sign-out/new login clears the bag; availability and stock changes also revalidate it.
- **Saved-data notice:** reset only when replacing local edits is acceptable; blocked storage retains changes only in memory.
- **Browser tests cannot import Playwright:** supply an installed module path and Chrome as described in the testing guide.
- **Missing photos/fonts:** external HTTPS providers may be unavailable; check image and system-font fallbacks.

## Technical guides and reports

[Architecture](../../docs/frontend/ARCHITECTURE.md) · [Routes](../../docs/frontend/PAGES_AND_ROUTES.md) · [User flows](../../docs/frontend/USER_FLOWS.md) · [RBAC](../../docs/frontend/DEMO_AUTH_RBAC.md) · [Multi-tenant model](../../docs/frontend/MULTI_TENANT.md) · [Design system](../../docs/frontend/DESIGN_SYSTEM.md) · [Demo Mode hosting](../../docs/frontend/DEPLOYMENT.md) · [Testing](../../docs/frontend/TESTING.md)

Preserved reports: [Phase 4](PHASE4.md), [Phase 5](PHASE5.md), [RBAC implementation](DEMO_RBAC.md), [Phase 6](PHASE6.md). They record earlier states and test executions; the current guides describe the implemented session-based policies.

Designed & Developed by Alaa Dere · Hiba Burhan · Marah Zaid · Shorouq Derieh
Advanced Database Systems — Fall 2026
