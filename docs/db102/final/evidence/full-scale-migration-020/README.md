# Full-scale evaluation of Migration 020

**Result.** Daily order totals (Migration 020) removed the bottleneck of the largest store's sales report: its 90-day P95 at eight clients fell from 3,025.67 ms to 49.27 ms. The administrator analytics page improved for 90 days but still misses the target of 2,000 ms in six of nine cases. Overall, 39 of 45 dashboard cases passed with 020, compared with 37 of 45 before it.

**Status.** The evaluation used a disposable full-scale database on 31 December 2026. Migration 020 has **not** been deployed to the shared database.

This comparison is separate from the [full-scale baseline](../../FULL-SCALE-PERFORMANCE.md) of 30 December (94 of 102 cases). The two were run on different days with different sample sizes and must not be combined.

## Files

The files come from the original result archive. `SUMMARY.md` is unchanged. In the three JSON files, one field was redacted, as described below.

| File | Content | SHA-256 of the stored file |
|---|---|---|
| [SUMMARY.md](SUMMARY.md) | Summary written at the time of the experiment, including the maintenance times | `2af6a0ed2837ac56132710ddc6071f02ab9f8139774d5559983b8942bfaee586` |
| [api-before-020.json](api-before-020.json) | 45 dashboard cases without 020 | `f1667919611f9bbc4f917a54a5c6509ee8ba5fc3cc3ccd59bf9a4058667b0786` |
| [api-after-020.json](api-after-020.json) | The same 45 cases with 020 | `d401b80ce7f39168773f575fae83adb508d9be286cdd95ae50986c2922afd17a` |
| [checkout-after-020.json](checkout-after-020.json) | 11 checkout cases with 020 | `27221e6328208e2188b6ada58c488c99b6f0d95b52db5438f695d7b8f5228d57` |

**Redaction.** The field `source` named a personal home directory on the measuring computer. This prefix was replaced with `<local-path>` once in each JSON file. All measured values, timestamps, verdicts and the JSON structure are unchanged. The original archive is kept unmodified outside the repository. SHA-256 of the files before the redaction:

| Original file | SHA-256 |
|---|---|
| `api-before-020.json` | `bf99e09f56be3f4e18b700d6bc6a751b3f386e06830842127f82deffc305cd6f` |
| `api-after-020.json` | `ba44458d65330784317b6bbdbbfcab5be962f282bbd17366c3472a583e9ed88f` |
| `checkout-after-020.json` | `e501a9c8f71e7862af83182249c5a13b0b1cfa190b13ee0e699cd808e3441aa3` |

## Method

| Aspect | Setting |
|---|---|
| Database | `matjari_final_lab`, the disposable copy also used for the baseline, with about 10 million orders and 40 million events. Migrations 017, reduced 016 and 018 were already in place |
| Application | Commit `459847d`, without local changes to the API. The same commit was used in the baseline |
| Workload | Administrator analytics, merchant sales and merchant orders; 7, 30 and 90 days; three store sizes; 1, 4 and 8 clients |
| Order of the runs | Dashboards without 020 (10:18 to 10:25 UTC), then with 020 (10:43 to 10:49), then checkout (10:52 to 10:55) |
| Samples | At least 25 per dashboard case before and 30 after; 167 to 1,493 per checkout case |
| Pass criterion | No failed request and a P95 of the complete answer strictly below 2,000 ms (dashboards) or 1,000 ms (checkout) |

Both dashboard runs selected the same stores and the same reporting date. The recorded query sources confirm that the overview and the sales reports read the original tables before and the order totals afterwards.

## Dashboard results

P95 in ms. **Bold** values miss the target. No request failed in either run.

| Administrator analytics page | Clients | Before | After | Verdict before → after |
|---|--:|--:|--:|---|
| 7 days | 1 | 276.51 | 759.40 | passed → passed |
| 7 days | 4 | **3,004.81** | **2,587.25** | failed → failed |
| 7 days | 8 | **5,835.74** | **6,602.68** | failed → failed |
| 30 days | 1 | 757.62 | 606.77 | passed → passed |
| 30 days | 4 | **3,737.54** | **2,361.79** | failed → failed |
| 30 days | 8 | **8,730.82** | **7,747.03** | failed → failed |
| 90 days | 1 | **2,350.35** | 900.72 | failed → **passed** |
| 90 days | 4 | **5,802.00** | **4,757.68** | failed → failed |
| 90 days | 8 | **17,941.35** | **11,052.21** | failed → failed |

| Merchant sales, largest store | Clients | Before | After | Verdict before → after |
|---|--:|--:|--:|---|
| 7 days | 8 | 208.57 | 16.67 | passed → passed |
| 30 days | 8 | 1,603.91 | 23.50 | passed → passed |
| 90 days | 1 | 715.16 | 10.93 | passed → passed |
| 90 days | 4 | 1,158.44 | 21.90 | passed → passed |
| 90 days | 8 | **3,025.67** | 49.27 | failed → **passed** |

All other merchant cases passed in both runs.

## Checkout and correctness

All 11 checkout cases passed with 020. The slowest was ten items at eight clients, with a P95 of 347.30 ms.

- 13,772 orders and 21,480 units sold were verified. The [summary](SUMMARY.md) lists the areas covered: stock, movements, order lines, totals, payments, events, replay and isolation. Purchase events were checked for 2,000 orders.
- Eight identical simultaneous requests were tested. Access by another customer returned 404 and access by another tenant returned 403.
- The summary records an initial rebuild of the order totals of 213.472 seconds. The verification compared 2,697,016 rows without a difference. After the checkout run it compared 2,697,046 rows, again without a difference, in 202.513 seconds.

The rebuild and verification figures come from the summary only; no separate log is included.

## Interpretation

- **Merchant sales benefit clearly.** The report reads a few stored rows per day instead of every order of the store.
- **Administrator analytics benefit only in part.** The 90-day page improved at every load level. The 7-day page had higher medians at every load level after the change, and a higher P95 at one and eight clients. Migration 020 alone therefore does not bring this page under the target at four or more clients. The evidence does not identify the remaining cause.
- **Small differences are not meaningful.** Merchant order lists do not use the totals, yet their P95 at eight clients also changed, for example from 13.18 to 19.16 ms for the largest store.

## Limitations

- Each configuration was measured once, in a fixed order, on a host shared with other processes. Caches and host load can favor either run.
- There is no checkout run without 020 on the same data. The write overhead of the triggers is not quantified. The baseline checkout figures are not a substitute.
- The P95 of a case with 25 to 30 samples depends on one or two slow answers.
- No browser, physical phone or external network was measured.
- The effect on the shared database is unknown.
- `tables` in the JSON files contains optimizer estimates, not exact counts.

## Reproduce

**Check the reported figures offline**, from the repository root, without a database:

```bash
python3 -I - docs/db102/final/evidence/full-scale-migration-020 <<'PY'
import json, sys
for name in ("api-before-020", "api-after-020", "checkout-after-020"):
    data = json.load(open(f"{sys.argv[1]}/{name}.json"))
    cases = data["results"]
    ok = [c["failed"] == 0 and c["responseMs"]["p95"] < c["targetMs"] for c in cases]
    assert ok == [c["verdict"] == "passed" for c in cases]
    print(name, f"{sum(ok)}/{len(ok)} passed", data.get("checks", ""))
PY
```

**Repeat the experiment** only on a disposable copy, following steps 1 to 5 of the [measurement guide](../../../../../database/experiments/final-performance/README.md#full-size-run-on-a-disposable-copy). Run checkout before and after 020 on identical copies to measure the write overhead. Background and earlier reduced-scale results: [design of Migration 020](../advanced-report-optimization/README.md).
