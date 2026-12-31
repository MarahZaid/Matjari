# Deployed baseline evidence

Read the [full report](../../FULL-SCALE-PERFORMANCE.md) for the shared-host design, exact workload and limitations. The initial preparation checkpoint records the production preflight refusal before the approved lab transition. It is not the final state. The schema and correctness files record the subsequent validated state.

## Reproduction

1. Use the commit in environment.json and install the locked API and web dependencies. Follow the framework instructions in `database/experiments/final-performance/README.md` in the repository for consistent copy creation, independent UUID, individual table moves, restart, foreign-key checks and owner authorization. The experiment here uses an explicitly approved shared-host variant. Never use the original services. Check the backup schedule and leave 20 GiB free on the physical volume.
2. Verify the exact server binary and libraries in a data-free rootless container. Require private user, mount, PID, network and UTS namespaces, only loopback, no capabilities, no privilege escalation and a read-only root. Confirm resource settings against environment.json. Ensure the data directory has no live owner before binding only disposable storage and dedicated temporary, log and socket directories. Disable networking, replication startup, upgrades and scheduled events. Use the same limits for the combined workload. Set the buffer pool to 1 GiB, commit log flushing to 2 and binary log synchronization to 1.
3. Use the private socket and an owner-approved copy authorization excluding all original identities. Require the unchanged openTarget guard to succeed. Check release prerequisites, hashes, schema state and the exact disposable identity. Apply only releaseB from database/experiments/advanced-report-optimization/arms.mjs using the laboratory applyFile sequence on that socket. Do not invoke the generated-data wrapper. Compare metadata with database/schema/tools/compare-live.mjs. With DERIVED_DB_SOCKET and authorized lab account settings, run apps/api/scripts/derived-data.mjs for rebuild, refresh and verify with --approved events. Require the original counts and integrity checks in correctness-summary.json.
4. Set PERF_DB_SOCKET, PERF_DB_USER, PERF_AUTHORIZATION, PLAYWRIGHT_MODULE and CHROME_PATH privately. Use an isolated network namespace with loopback for the API and browser. Run from the repository root with OUT set to a new private directory. Wait for each command to finish and preserve each file. Investigate any failed request or incomplete output before continuing. A missed latency target also gives a nonzero exit.

```bash
D=database/experiments/final-performance
node "$D/api.mjs" --label=deployed --out="$OUT/store" --groups=store --clients=1,4,8 --samples=100 --seconds=10
node "$D/api.mjs" --label=deployed --out="$OUT/search" --groups=search --clients=1,4,8 --samples=100 --seconds=10
node "$D/checkout.mjs" --label=deployed --out="$OUT/checkout" --clients=1,4,8 --samples=200 --seconds=10
node "$D/api.mjs" --label=deployed --out="$OUT/dashboard" --groups=dashboard --clients=1,4,8 --samples=100 --seconds=10
node "$D/browser.mjs" --label=deployed --out="$OUT/browser" --samples=30
```

## Interpretation

The five subdirectories contain the driver summaries with personal source paths made repository-relative. Their table sizes are optimizer estimates. Use correctness-summary.json for exact pre-run counts. The top-level API file combines the three API groups in run order. Checkout and browser copies preserve their group results. The comparison CSV and JSON give one row per case. Empty values mean unavailable or inapplicable. Throughput is pages or checkouts per second. SQL timing excludes application work. Browser verdicts use first visits or checkout confirmation. The driver has no separate timeout counter. No failed requests or visits were recorded.

Post-run measurement regression tests passed 14 of 14. The resource monitor recorded no hard memory limit or out-of-memory events. Only the disposable copy received workload writes. No optimized comparison is included.
