# Matjari Migration 020 — Full-Scale Comparison

Date: 2026-12-31
Database: matjari_final_lab (isolated disposable MySQL server 13383)

## Dashboard API
- Before: 37/45 cases passed
- After: 39/45 cases passed
- Target: P95 < 2,000 ms with no failed requests

| Case | Before P95 (ms) | After P95 (ms) |
|---|---:|---:|
| Admin analytics page, 7 days | 5835.74 | 6602.68 |
| Merchant sales, large store, 7 days | 208.57 | 16.67 |
| Merchant sales, medium store, 7 days | 13.84 | 13.69 |
| Merchant sales, small store, 7 days | 15.97 | 14 |
| Admin analytics page, 30 days | 8730.82 | 7747.03 |
| Merchant sales, large store, 30 days | 1603.91 | 23.5 |
| Merchant sales, medium store, 30 days | 34.48 | 16.63 |
| Merchant sales, small store, 30 days | 33.18 | 22.59 |
| Admin analytics page, 90 days | 17941.35 | 11052.21 |
| Merchant sales, large store, 90 days | 3025.67 | 49.27 |
| Merchant sales, medium store, 90 days | 99.78 | 29.89 |
| Merchant sales, small store, 90 days | 96.01 | 30.45 |
| Merchant orders, large store | 13.18 | 19.16 |
| Merchant orders, medium store | 14.76 | 15.3 |
| Merchant orders, small store | 13.03 | 13.8 |

## Checkout
- After 020: 11/11 cases passed
- Verified 13,772 orders for stock, movements, lines, totals, payments, events, replay and isolation.
- No controlled paired checkout-before run on the exact same dataset; write overhead not quantified.

## Correctness
- Initial order-totals rebuild: 213.472 seconds.
- Initial verify: ready=true, differences=[], comparedRows=2,697,016.
- Verify after checkout: ready=true, differences=[], comparedRows=2,697,046, 202.513 seconds.
- Order totals (020) confirmed in the after-run query plans.

## Limitations
- Six admin analytics cases remain above the P95 latency target.
- Benchmark conditions may differ due to shared host load and caching.
- No physical phone or external network measured.
- Production shared database and protected recovery copies were not targeted.
