# Local comparison of 30 December 2026

Results of the [final performance validation](../../../../../database/experiments/final-performance/README.md) scripts on **one laptop with a small generated dataset** (`load.mjs --orders=100000 --events=100000 --products=20000 --customers=10000`). They compare two versions of the code. They say nothing about the time targets at full size. Explanation: [final performance work](../../PERFORMANCE.md).

| Files | Content |
|---|---|
| `dashboards-1…4` | API answers of the reports, order old, new, old, new |
| `store-pages-1…6` | API answers of the store pages, order new, old, old, new, new, old |
| `browser-1…4` | Chrome, desktop, order old, new, new, old; 10 visits per page and run |
| `checkout-after` | Checkouts of the new code. The old code was not measured |

- `code` says which version ran. It replaces the path of the temporary folder in the original output; nothing else was changed.
- An earlier run of the store pages and searches is left out. The laptop had slowed down in the middle of it: pages whose code had not changed became slower too. The six alternating runs replace it for the store pages. Searches were not compared again; their queries did not change.
- `verdict` says "too few samples" in the browser files, because one run has only 10 visits. A 95th percentile needs 20.
