# S6A | Offline single-shard failure simulation

> **Update:** a [real outage and recovery](isolated-lab.md#s7c-outage-and-recovery) was
> later completed in the S7 container lab. This page records the earlier simulation
> and the plan for direct host runs, which remain blocked.

## Evidence boundaries

| Check | Status and evidence |
| --- | --- |
| Real MySQL reads with both shards available | [S4B.2](evidence/s4b2.json) matched all 34 [independent baseline cases](evidence/s4b1.json) across 13 contracts, including three denials. |
| Simulated loss and recovery of shard1 | [Offline tests](../../../database/experiments/sharding/tests/failure.test.mjs) exercise the actual reader, routing and aggregation with opaque fake handles and fixed row projections. |
| Live outage and restart | **Blocked and unperformed.** No evidence of live availability, failover, restart time or durability under crash. |
| Performance | [S5B failed](evidence/s5b-aborted.json) at the final host identity check. No valid measurements or performance conclusion are available. |

Run from the dedicated worktree root with Node.js 22 or later.

```sh
cd database/experiments/sharding
node --test tests/failure.test.mjs
```

The suite starts with both handles available. It removes the odd handle or
injects connection rejection, disconnection and simulated deadline expiry.
It checks the two largest unsigned tenant IDs, exact scope even for same-parity
substitution, and recorded destinations. Rejected promises yield no successful
response. No alternate connection provider exists. The two-shard merge must
reject even when shard0 has already supplied valid rows. Loss during detail
assembly must also suppress the order header. Fake clocks test cancellation
without measuring real latency.

| Request | During simulated shard1 loss | After rebuilding the reader |
| --- | --- | --- |
| Five local contracts for even tenant | Exact shard0 results | Same results |
| Five local contracts for odd tenant | Explicit rejection, no reroute | Exact shard1 results |
| Eight global contracts | Reject without partial analytics | Exact two-source results |

Recovery replaces the failed capability. Assertions cover row contents,
statement destinations, paid totals, inventory, order lines and payments,
distinct buyers, weighted averages, ranking, event ownership and cursor order.
These are small deterministic examples. The simulation does not replay all
34 SQL cases or prove that the current live adapter survives losing a peer.

## Future live plan — BLOCKED

No runtime command is authorized here. The last [host assessment](benchmark.md)
found an ambiguous procfs root, missing independent kernel-thread proof and
two unresolved socket nodes. Their presence alone cannot establish activity.

1. Obtain separate authorization for a read-only assessment in a supported
   unprivileged context. Require complete, stable PID, network and mount
   visibility, executable and listener ownership, reconciled filesystem nodes,
   clean initial lab state and sufficient resources. No privilege changes.
   Preserve protected fingerprints and abort on uncertainty. Obtain separate
   approval for implementation and for the eventual live demonstration.
2. First implement and test an isolated outage controller offline. The existing
   shards.guard requires both children. The live bridge treats a lost peer as
   fatal and the lifecycle pins the original listener. Keep those general
   protections. A dedicated adapter must admit only a verified shard0 handle
   during the explicitly recorded outage, return typed unavailability for odd
   and global reads, and reject all other topology changes. Never simulate this
   by spoofing a second child or relaxing identity checks.
3. In an approved run, create exactly two fresh private MySQL 8.0.46 instances
   using the verified socket-only lifecycle, independent owner-only roots and
   disabled networking, X Protocol, binary logging, persisted settings and
   replication startup. Verify the approved schema and smoke placement,
   committed digests and all 34 reference answers before the outage. Close
   loaders, prohibit writers and pin both process and data identities.
4. Recheck host visibility and protected inventory, accounting only for
   positively identified lab children and endpoints. Verify permission to
   manage the owned foreground child. Recheck shard1's tracked process,
   parent, PID/start, user, executable, exact arguments, PID file, socket and
   kernel listener ownership, pinned UUID, datadir, database and isolation
   through the verified session. Close its clients and recheck host-side
   identity immediately before requesting graceful shutdown of that child
   alone. Never target a PID from a file or use a service-wide command.
5. Require a clean bounded exit, old PID and listener disappearance, removed
   socket and PID file and unchanged shard0 identity. Keep the original
   private shard1 data directory. Verify even reads against the reference,
   odd rejections without fallback and global errors without partial answers.
   During this interval only shard0 may execute business SQL.
6. Permit one controlled restart of the same owned shard1 datadir without
   initialization or reload. Retire its old listener pin only after verified
   exit. Independently establish the new process start identity and listener,
   unchanged directory identity and UUID, and fresh restricted sessions.
   Reject stale handles. Reconcile content, placement and all 34 answers,
   denials and routes. Verify uninterrupted shard0 identity.
7. On any unexpected error stop the demonstration, invalidate partial evidence
   and close clients. Roll back any open lab transactions. Never retry or
   attempt repair against an uncertain target. Clean up only positively owned
   resources, retaining uncertain resources for investigation. Confirm both
   children exited, no residual endpoints, PID files or roots and unchanged
   protected inventory. Publish sanitized pass evidence only after every gate.

## Delivery checklist

- [x] Link S4B.1, S4B.2, failed S5B and executable S6A tests from the sharding docs.
- [ ] Obtain a passing independent visibility assessment before live work.
- [ ] Review and test the dedicated restart controller and degraded adapter.
- [ ] With separate approval, capture live outage, recovery and cleanup evidence.
- [ ] Keep performance unavailable unless a separate benchmark passes.
- [ ] Review the project README and submission requirements with the team.
      State unperformed work explicitly and link only validated artifacts.
- [ ] Review the full branch including untracked files, current main divergence,
      evidence digests, secrets, scope and offline test results before staging.
- [ ] Obtain approval before staging, committing, pushing or opening a PR.
      Include validation commands, limitations and outstanding evidence.
