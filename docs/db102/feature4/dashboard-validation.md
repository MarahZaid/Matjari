# Feature 4 · Analytics dashboard browser verification

**16/16 scenarios passed on December 16, 2026.** The [runtime report](evidence/dashboard-c7441547-3378-4867-9efc-ec48cf0668b7/report.json) records the Chromium run through React, Express and disposable MySQL 8.0.46. Real platform-admin login and identity lookup returned HTTP 200. Overview, events and trends each returned 200 for the admin, 401 for anonymous requests after logout and 403 for the authenticated customer.

The fixture transaction rolled back and all 17 application tables were verified empty. The browser and HTTP listener closed, the disposable MySQL process stopped and its workspace was removed. The [evidence directory](evidence/dashboard-c7441547-3378-4867-9efc-ec48cf0668b7/) contains seven dashboard screenshots covering desktop, mobile, filtered, empty, loading, partial error and recovery.

## Measured browser HTTP latency

| Endpoint | Samples | Median (ms) | p95 (ms) |
| --- | ---: | ---: | ---: |
| Overview | 10 | 14.3035 | 28.447 |
| Events | 10 | 12.2880 | 28.547 |
| Trends | 10 | 12.6405 | 26.999 |

These loopback measurements used only 17 synthetic records. They exclude rendering time and do not establish 50-million-record performance or production latency compliance.

## Coverage and boundaries

The [existing Chromium test](../../../apps/web/tests/analytics.browser.mjs) intercepts successful API calls and installs a mock session. The [API unit tests](../../../apps/api/tests/analytics.test.js) use Express with a simulated database. The [separate integration harness](analytics-integration.md) checks backend behavior without a browser. Do not run that development-database harness for this procedure.

The [dashboard harness](../../../apps/api/scripts/test-analytics-dashboard.mjs) receives the disposable runner's verified connection. The [Chromium driver](../../../apps/web/tests/analytics.integration.browser.mjs) uses a production React build made in memory with Vite configuration and environment files disabled. It removes the remote font import, so typography may differ from a networked deployment. One ephemeral IPv4 loopback listener serves both the frontend and real Express routes. There is no separate Vite listener or API pool.

The browser uses the login form for both accounts. Real bcrypt checks, JWT issuance, session lookup, platform authorization and analytics queries use the same transaction that inserted the synthetic data. The driver never installs a token. Only B12 injects a response, a single failed events request. Each successful analytics response must match the independent expected data and the server receipt count.

## Commands and prerequisites

Run from the repository root. The [offline tests](../../../database/tests/feature4-dashboard.test.mjs) need the existing Node and application dependencies. They simulate database calls without opening a connection.

```bash
node --test --test-isolation=none database/tests/feature4-*.test.mjs
node database/experiments/feature4-environment.mjs --test-parser
node --check apps/api/scripts/test-analytics-dashboard.mjs
node --check apps/web/tests/analytics.integration.browser.mjs
node --check database/experiments/feature4-environment.mjs
git diff --check
```

### Separately approved runtime only

Use the [environment prerequisites](environment.md), a non-root Linux or WSL account, Playwright resolvable from the web test and its compatible Linux Chromium with sandbox support. Disable debug logging. Dependency installation requires separate approval. The command accepts no target, path or credential arguments.

```bash
node database/experiments/feature4-environment.mjs --dashboard-check
```

Before initializing MySQL, the preflight checks the browser executable and launches and closes a sandboxed probe. A missing package, browser or sandbox prevents startup. The runner initializes a fresh private socket and the original schema in matjari_feature4_bench. No application database environment file, system socket, existing database or network database connection is needed. MySQL networking and local and server-side file imports stay disabled.

## Verified fixture results

The transaction inserts 17 rows comprising two active users, one tenant, two stores, one customer, five orders and six events. The fixed window spans February 1–5, 2026, including midnight on the first day and 23:59:59.999 on the last. The initial default range uses the current UTC date and may be empty.

| Metric | Verified five-day result |
| --- | --- |
| Customers and orders | 1 new customer and 5 orders |
| Status counts | 1 each pending, confirmed, shipped, delivered and cancelled |
| Non-cancelled amounts | USD `125.50` and ILS `250.75` as separate strings. Exclude cancelled USD `999.00`. These amounts do not confirm payment. |
| Events | 6 total including 2 add-to-cart, 3 product views and 1 purchase |
| Daily counts | 2, 0, 3, 0, 1 in chronological order |

## Passed scenarios

| ID | Verified behavior |
| --- | --- |
| B01 | Real administrator login and identity lookup return 200. |
| B02 | Overview, events and trends return real 200 responses and render. |
| B03 | All three requests have identical explicit dates covering the last 30 UTC calendar days. |
| B04 | Applying the fixture range yields the expected cards and grouped counts. |
| B05 | Currency labels and decimal strings match exactly, including trailing zeroes. |
| B06 | The chart is visible and its daily breakdown includes both zero days. |
| B07 | February 5 alone includes two orders and one event. |
| B08 | February 6 shows zero totals and the empty chart and sales messages. |
| B09 | January 1 through March 31 covers exactly 90 days and succeeds. |
| B10 | A reversed range and 91 days disable Apply and display validation feedback. |
| B11 | The loading indicator appeared while the driver held the real events request. |
| B12 | One injected events 503 left the other sections available. Retry restored the dashboard using real responses. |
| B13 | An anonymous browser receives 401 from all three routes. |
| B14 | A customer receives the access-denied page and 403 from all three routes. |
| B15 | The dashboard fits 1360-pixel and 375-pixel viewports. |
| B16 | Signing out removes the session and protected navigation returns to login. |

## Evidence and cleanup

External page requests are blocked. The private HTTP listener requires the assigned host and a per-run nonce. The restricted adapter permits only the exact login, identity, store and date-filtered analytics reads. The public store query may use the application's original category fallback on migration 001.

Browser actions default to ten seconds, browser launches to fifteen seconds and the HTTP exercise to two minutes. The transaction has a 165-second outer guard. The runner closes the browser and HTTP listener, attempts rollback even on errors, checks all 17 tables for emptiness and stops its owned MySQL process. If the connection is lost or verification fails, cleanup cannot be certified. Follow the private workspace recovery guidance and do not infer a pass.

Only a successful run writes a new `evidence/dashboard-<uuid>/` directory. Require `report.json` and seven dashboard-only PNGs covering loading, filtering, desktop, mobile, empty, partial failure and recovery. The report includes scenario IDs, expected aggregates, browser and server statuses, sanitized error categories, browser versions, timings and cleanup flags. It excludes raw console text, credentials, auth headers, login payloads, tokens and session storage. Do not enable browser traces, HAR or debug logging. Review the artifacts before sharing or committing.

The measured series uses one warm-up followed by ten five-day Apply actions. Each action issues three requests concurrently. Browser timings use request start through response end. Server durations cover Express dispatch through response finish. The report retains raw samples and browser min, median, max and nearest-rank p95. With ten samples p95 equals the maximum. Exclude the gated and injected phases. These measurements cover a tiny loopback fixture on one serialized MySQL connection and cannot establish production API latency or large-data performance.
