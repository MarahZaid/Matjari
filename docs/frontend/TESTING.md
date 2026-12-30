# Testing and verification

[Documentation index](../README.md)

## Commands

Run from the repository root after installing dependencies:

```bash
npm run build --prefix apps/web
npm run lint --prefix apps/web
npm test --prefix apps/web
```

Build runs Vite and writes `apps/web/dist`. Lint runs `eslint .` inside the frontend. Test runs `node --test tests/*.test.js`. There is no root test script, coverage script or type-check script.

The API has its own tests, which use no database: `npm test --prefix apps/api`. The [project README](../../README.md#testing) lists every suite, including the integration tests with a private MySQL and Redis.

## Existing automated checks

| File | Main checks |
| --- | --- |
| `seller.test.js` | Tenant/store scope, product validation, inventory, sales and order rules |
| `admin.test.js` | Platform aggregates, filters, pagination, statuses and sample events |
| `integration.test.js` | Shared graph, public visibility, cart, persistence/recovery/reset and separate currencies |
| `customer.test.js` | Contact validation, ownership, atomic checkout, duplicate references, stock and order snapshots |
| `rbac.test.js` | Access matrix, sessions, safe redirects, protected cart and tenant/customer isolation |
| `theme.test.js` | Default preference, persistence, blocked storage and independence from demo reset |
| `api.test.js` | Bearer credentials, errors, filters, registration, tenant scope and cover upload |
| `live-products.test.js` | Exact IDs and decimals, cursors, remembered result pages, aborted requests, stock adjustments and retries |
| `customer-account.test.js` | Profile, addresses, defaults, authorization errors and superseded sessions |
| `analytics.test.js` | Date ranges, isolated failures, late results and rendering |
| `audit-details.test.js` | Only allowlisted audit details are shown |
| `cover-file.test.js`, `store-cover.test.js`, `store-brand.test.js` | Cover limits, default gallery and store initials |
| `home.test.js` | Home page photos, credits and links, grid layouts, reveal delays and scroll memory |
| `ui-labels.test.js` | Reporting periods, missing days and status texts |

The first six files test the browser demo; most of the others test the connected site with a simulated API. No coverage percentage is measured.

## Browser suite for the connected site

`test:stack` starts a private MySQL, Redis, API and website, fills them with invented data, runs `live.browser.mjs` and stops everything again. It needs the MySQL and Redis programs, Chrome and Playwright, and it never uses an existing database:

```bash
PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs npm run test:stack --prefix apps/web
```

`test:live` runs the same checks against a stack that is already running. It changes records, so it accepts only loopback addresses and `LIVE_DISPOSABLE=yes`. See the [frontend developer guide](../../apps/web/README.md#build-lint-and-tests).

## Browser suites without a server

`test:shopfront` checks the product page, sign-in and registration. `test:home` checks the home page, scroll reveals, Back, card interactions, request counts and layout shift. `test:pages` checks the return to a page of results: filters, scroll position, Back, Forward, reload, ended searches and quick scrolling. All three build the site into a temporary folder and answer every API request themselves. `GROUPS_ONLY=back,cards` runs selected groups.

In `test:home`, `press` presses cards at a fixed moment of their entrance, `edges` presses the strip that a lifting card leaves, `images` reproduces photos that are replaced one after another, and `clicks` presses product cards during reveals, loading, hover and quick scrolling, on desktop, phone, in both themes and with reduced motion. `CLICK_ROUNDS=12` repeats `clicks` to 240 presses; the default is 40. For the connected site, `LIVE_GROUPS=faults,faults,faults` repeats a group.

```bash
PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs npm run test:home --prefix apps/web
```

## Optional browser suites for the demo

The scripts require a running frontend, an installed Playwright module and Google Chrome. Neither Playwright nor Chrome is installed by the frontend package. Supply them through your environment. In one terminal:

```bash
VITE_API_URL= npm run dev --prefix apps/web -- --host 127.0.0.1 --port 5180
```

In another terminal, use the actual URL printed by Vite:

```bash
WEB_URL=http://127.0.0.1:5180 PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs npm run test:browser --prefix apps/web
WEB_URL=http://127.0.0.1:5180 PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs npm run test:polish --prefix apps/web
```

Replace the module path with a real installation. If Playwright resolves normally, omit `PLAYWRIGHT_MODULE`. `CHROME_PATH` overrides `/usr/bin/google-chrome`. `SCREENSHOT_DIR` saves selected screenshots to an existing directory; `TRACE_QA=1` logs polish-suite navigation. Set WEB_URL explicitly: RBAC defaults to port 5173, polish to 5180.

The RBAC suite checks guest redirects, explicit cart confirmation, right/wrong-role navigation, reload, logout/back, registration, invalid sessions, safe redirects and foreign tenant/customer IDs. The polish suite checks the cross-role shopping workflow, both themes, responsive layouts, dialogs, reset/storage failures and representative token contrast. It blocks external photographs/fonts to exercise deterministic fallbacks.

## Manual end-to-end checklist for the demo

1. As a guest, browse/search/filter stores and products. Try Add to Cart: verify login occurs without changing the cart.
2. Select a customer, return to the product and add explicitly. Change bag quantities and complete shipping, review and demo checkout.
3. Check confirmation, separate store/currency orders, inventory deduction, history and current-status progress. Reload the confirmation.
4. Sign out and log in as the order store's seller. Test All Stores and one store, then search the order and advance status.
5. Log in as the original customer and verify the updated status. Try another customer's order URL and confirm it is unavailable.
6. As admin, inspect tenant/store details, analytics and sample monitoring. Suspend/restore a store and tenant and check public visibility.
7. Test wrong-role branches for 403 UI, guest deep links for login, unknown paths for 404 UI, unsafe `next` values for safe fallback, and logout followed by browser Back.
8. Check reset cancellation, confirmed reset, malformed/blocked storage and reload persistence. Confirm theme survives reset and sign-out.

Use both themes at widths **320, 375, 430, 768, 1024, 1440 and 1920px**, plus portrait/landscape tablet sizes. Check page overflow, table-region scrolling, mobile menus, dialog bounds, visible focus, Escape/focus return and readable status text. See [user flows](USER_FLOWS.md).

## Latest results

On December 30, 2026, after the [final performance work](../db102/final/PERFORMANCE.md), all on private servers with invented data: 457 API tests, 117 frontend unit tests, lint, the demo and connected builds, `test:home` (12 groups), `test:pages`, `test:shopfront`, `test:stack` (46 checks, without and with the optional migrations 016 to 019), `test:browser` (31 checks), `test:polish` (19 groups), the analytics browser test, `verify-final-backend.sh` (7 groups) and `verify-shared-deployment.sh` (12 groups) passed. Also passed: 14 measurement tests, 89 harness tests and the local transaction experiments. In a first round, with all suites running at once, one group of `test:home` and the analytics test missed their time limits and `test:polish` was stopped; each passed alone.

On December 29, 2026, after the fix for lost clicks, on private servers: 115 unit tests, lint, the demo and connected builds, `test:home` (12 groups), `test:pages` (8), `test:shopfront` (11), `test:stack` (46 checks), `test:browser` (31 checks) and `test:polish` (19 groups) passed. Repeated: 240 of 240 product card presses opened the product (80 of 120 before the fix), `faults` passed 25 of 25 (20 of 25 before) and `guest` 30 of 30 (29 of 30 before).

On December 29, 2026, after the home page redesign and its refinements, all with invented data on private servers: 115 frontend unit tests, lint, `test:home` (8 groups), `test:pages` (8 groups, with ranked cursors simulated), `test:shopfront` (11 groups), `test:stack` (46 checks), `test:browser` (31 checks) and `test:polish` (both themes, seven widths) passed. Screenshots and a recording are in [homepage-redesign](homepage-redesign/).

On December 28, 2026, with Node 22.23.5: all 88 frontend tests and all 411 API tests passed, and lint and the build were clean. The browser suites were not run again on that day as part of this update.

## Results of October 27, 2026

This is a historical record of the demo at that time, using Node 22.23.2 and npm 10.9.8:

- `npm run build --prefix apps/web`: passed.
- `npm run lint --prefix apps/web`: passed.
- `npm test --prefix apps/web`: passed, all six files, zero failures.

- `npm ci --prefix apps/web --offline`: passed using the existing npm cache with normal install scripts. Online package downloads were not tested.
- `npm run dev --prefix apps/web -- --host 127.0.0.1 --port 5180`: started at `http://127.0.0.1:5182` because 5180 and 5181 were occupied, confirming automatic port fallback.
- `npm run preview --prefix apps/web -- --host 127.0.0.1`: started at port 4173; `/` and `/admin/dashboard` returned HTTP 200. This checks local serving, not Vercel deployment.
- `test:browser` with `WEB_URL=http://127.0.0.1:5182` and the existing Playwright module at `/tmp/matjari-browser/node_modules/playwright/index.mjs`: passed all 31 checks with no runtime errors.
- `test:polish` with the same WEB_URL and Playwright module: passed 19 groups, including 336 route/theme/width checks, the full cross-role workflow, portrait/landscape tablet dashboards, reset cancellation/confirmation and unavailable storage. No uncaught runtime exceptions.
- All 77 repository Markdown relative link targets exist; the 75 internal links in the current guides also passed anchor checks. Route paths were compared with literal definitions and the five generated admin routes. The permission matrix was checked against guards and the passing RBAC tests.

The sandbox initially blocked local port binding with EPERM; development/preview servers and browser checks ran with approved local execution. Cloning, online installation and hosted Vercel behavior were not executed. No new test dependencies were added.

## Historical evidence and limits

[Phase 4](../../apps/web/PHASE4.md), [Phase 5](../../apps/web/PHASE5.md), [RBAC](../../apps/web/DEMO_RBAC.md) and [Phase 6](../../apps/web/PHASE6.md) contain prior execution reports. Phase 6 records 31 RBAC Chrome checks and 336 route/theme/width checks. Those report entries are historical evidence; the results of October 27 above are separate executions. Earlier report behavior can be superseded: Phase 4 had unguarded roles, and Phase 5 used a demo password field that Phase 5.1 removed.

API and database integration is covered by the suites named above, not by the demo suites. There is no payment/shipping-provider testing, cross-tab concurrency guarantee, physical-device coverage, Firefox/Safari coverage or full screen-reader/accessibility certification. Frontend guards cannot establish production security. Browser dependency paths and live hosting require verification in the target environment.
