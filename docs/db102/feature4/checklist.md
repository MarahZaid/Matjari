# Feature 4 · DB102 completion checklist

**Status at `d9120bf`** — The five isolated pilot experiments have runtime evidence. Full-scale and application-level acceptance are pending. This checklist maps repository evidence to the Feature 4 work. Confirm grading and submission criteria against the original course rubric.

## Completed pilot work

| Requirement | Status | Evidence and acceptance check |
| --- | --- | --- |
| Reproducible isolated data | Complete for pilot | [Environment](environment.md) and [generator](data-generation.md). Compare the schema fingerprint and seven input manifests across the [five reports](README.md). All ten server runs report successful cleanup. |
| T01 Query processing | Complete for pilot | [Query evidence](evidence/query-pilot-13cd4073-029d-45e7-827b-558bf84c926a.json). Twelve variants with ten samples each, two plan formats, Performance Schema counters and result hashes. |
| T02 Index benefits and costs | Complete for pilot | [Index evidence](evidence/index-pilot-11acdc46-9780-4c73-b2d7-54cd02d85ae2.json). Compare B1–B4 individually with fresh B0, including write timings, storage and correctness. No rollout is implied. |
| T03 Bulk loading | Complete at 19,060 rows | [Bulk evidence](evidence/bulk-pilot-fe358945-c8cc-42af-b137-3af4b2fd4f65.json). Identical files, two loading methods, counts, throughput, storage and integrity checks. |
| T04 Atomicity and isolation | Complete for controlled schedules | [Transaction evidence](evidence/transaction-pilot-65912045-d969-4d27-bbbf-6166ef40109a.json). Ownership rejection, explicit rollback, successful commit, both isolation levels and restored phones and addresses. |
| T05 Waiting, deadlocks and retry | Complete for controlled schedules | [Concurrency evidence](evidence/concurrency-pilot-0f90708d-6e32-4806-ac2f-95ebbb235651.json). Observed wait edges, 1213 victims, ordered controls, eight workers, token checks and restoration. A forced 1205 timeout remains optional and unmeasured. |

Use the [results](results.md) for interpretation and the [reproduction guide](README.md) for code and test links. The raw reports document MySQL experiments. They do not contain an offline test transcript or prove HTTP behavior.

## Pending acceptance work

| Priority | Work | Next action and evidence required to close |
| --- | --- | --- |
| 1 | Coordinated large-data scale | Confirm the course deliverable and team allocation. Follow the [checkpoint plan](large-data-plan.md). Archive the agreed manifest, exact counts, peak space, load rates, integrity results and cleanup evidence for each approved scale. |
| 2 | Real dashboard-to-API browser test | Run the [mock browser checks](../../../apps/web/tests/analytics.browser.mjs) separately. Then connect the [dashboard](../../../apps/web/src/admin/ApiAnalytics.jsx) to a real isolated API with synthetic admin and non-admin sessions. Verify authorization, matching date windows, totals, exact amounts by currency, chart gaps, empty data and recovery. Retain sanitized screenshots and request results. |
| 3 | Shared-schema compatibility | Request owner approval for a separate metadata-only review. Verify identity and read-only access before inspecting columns, timestamp precision, currency and decimal types, keys and constraints used by [customers](../../../apps/api/src/customers.js) and [analytics](../../../apps/api/src/analytics.js). Record differences against the [migration](../../../database/migrations/001_create_matjari.sql). Keep experiments and fixture writes off shared systems. |
| 4 | API latency verification | Confirm the numeric target, percentile, workload and dataset size from the rubric. Measure authenticated HTTP calls on an isolated system. Report raw samples, concurrency, warm-up, errors, median and p95 for overview, events and trends. Compare only matching measurements to the target. |
| 5 | Final team submission | Reconcile the team checklist, rubric, ownership and revision. Attach machine details, validation logs, report links and limitations. Review all paths and remove credentials or personal data from submission artifacts. Record team approval and submission receipt. |

## Review notes

- The [team checklist](../checklist.md) covers administration work. Record any required cold-read, crash-recovery or other module-specific demonstrations under the member who performed them.
- The [root README](../../../README.md) describes analytics as a placeholder. [Admin routing](../../../apps/web/src/admin/Pages.jsx) already selects the API dashboard. Reconcile the overview during team review.
- The [integration notes](analytics-integration.md) describe a separate functional test. The [browser script](../../../apps/web/tests/analytics.browser.mjs) intercepts requests. Neither establishes a live browser-to-API test result.
- Keep the original raw JSON unchanged. Cite the exact evidence file and distinguish measured results, simulated tests and future plans.
