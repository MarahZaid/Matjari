# Batch F · Controlled failover and recovery · PASS

**[Authoritative T08 final report](T08_FINAL_REPORT.md)** · [G2 recovery](G2_RECOVERY.md)

**Completed 2026-12-31 at 11:02:35 UTC.** [Live evidence and measurements](evidence/batch-f-live.md) · [Executed runbook](BATCH_F_DRILL.md). Alaa 8201 → Hiba 8203 restored at G2, both sealed. Reverse stopped and TCP 13383 closed. No application cutover. Do not replay the drill or use its earlier start modes at G2.

## Historical plan and preparation log

The following entries describe the sequence leading up to the completed run. Later results supersede earlier gates.

## Starting point and preparation

- Alaa 8201, `2dd61afe-0391-11f2-b226-00155d801291`. Hiba 8203, `9446c4a2-0482-11f2-bda9-8c5d2bc14825`. [Batch E](evidence/batch-e-live.md) ended at the Alaa UUID through 11037, with both servers sealed.
- Before changing roles, verify that Hiba has retained her binary logs and that the original backup plus retained source logs can recover through the current boundary. Check the current TLS channel and capture both GTID sets, purged sets, coordinates and read-only flags. Stop on drift. Do not run the old activation script pinned to 10972. Prepare a reviewed, boundary-aware restart procedure for both directions including tmpfs credentials. No GTID reset or fabricated transactions.
- Establish a restricted reverse channel **before any promotion**. Hiba currently has no inbound server TLS or TCP listener. Plan a separate T08-only path restricted to Alaa, independent server certificate with matching hostname, scoped client certificate and dedicated replication login. Do not expose Hiba's copied stream account. Lock it under isolation before enabling a listener. Keep the application and public ports inaccessible. Prepare any necessary controlled restarts with startup read-only, replica auto-start disabled and secrets reattached. Stop if a narrow reverse path or a tested recovery route is unavailable.
- Rehearse reverse authentication, channel stop/start, GTID auto-positioning and forward reconnection without data writes. Use local-only provisioning for per-server identities. Do not run opposing channels simultaneously. Verify each operator can fence their own writer. Securely retain before-state evidence and agree on the test window and abort contact.

## Proposed sequence after approval

1. **Final marker and drain.** Allow only Alaa's designated administrator to commit a unique pre-switch marker in a fresh, collision-checked Batch F schema. Reseal immediately. Quiesce all administrative writers, confirm no open write transactions and capture the final source set G0. On Hiba require the marker, zero errors, WAIT_FOR_EXECUTED_GTID_SET success and both GTID differences empty. A zero lag counter alone is insufficient.
2. **Fence and promote.** Start a monotonic timer on Hiba at the planned outage signal. Require independent confirmation that Alaa's dedicated writer is fenced, including a verified stop of its dedicated service or equivalent hard exclusion of writers and automatic restarts. A network partition alone is insufficient. Stop only Hiba's t08 channel without resetting metadata. Confirm G0 again. Only then allow a local privileged test commit on Hiba, leaving ordinary clients read-only. Record its Hiba UUID GTID, verify the token from a fresh session, stop the timer and reseal immediately. Capture G1. Never permit simultaneous writes.
3. **Recover Alaa.** Bring back only the dedicated instance sealed with no writer traffic. Verify its original identity and that it has no GTIDs outside G1. Start the prevalidated reverse channel from Hiba to Alaa while the forward channel stays stopped. Require the exact Hiba transaction and token, matching G1 in both directions, correct UUID, verified TLS, healthy workers and zero errors.
4. **Fail back and clean up.** With Hiba fenced and both sides sealed, drain and stop the reverse channel. Restore the original forward channel using the full G1 set, including Hiba's UUID. Verify both threads and identity. Permit only Alaa to remove the identified test objects and reseal. Verify schema absence, identical final GTID sets, both nodes read-only and super-read-only, no reverse channel running and a fresh forward heartbeat. Close temporary reverse exposure. Preserve logs and recovery assets.

## Stop conditions and evidence

Before any Hiba write, abort only after Hiba is sealed and unchanged at G0. Restore the original route with Alaa sealed. After a Hiba commit, keep Alaa fenced until the new transaction is reconciled. On divergent sets, unavailable logs, uncertain fencing, TLS failure or missing markers, seal both sides and preserve evidence for reviewed recovery. Never skip events, inject GTIDs or reset history.

Report elapsed time from the outage signal to the first verified Hiba test commit, including human coordination. Record reverse catch-up and failback separately. Measure observed loss against G0 using missing GTIDs and marker presence. Report zero observed loss only if both checks pass. Save UTC timestamps, role changes, operator confirmations, TLS evidence, GTID differences, thread/error status, final protections and cleanup results. Keep secrets out of evidence.

## 2026-12-31 preparation checkpoint

At 08:46 UTC Tailscale listed both machines online. No MySQL reachability claim. Docker reported Hiba's physical candidate exited 255 at 08:42:26 UTC, OOMKilled false, restart disabled. Logs included a shutdown signal on Dec 30. Cause and clean shutdown remain unconfirmed. No running consumer of the recorded physical data volume. The temporary forward relay was absent. The pinned images and Batch C client materials were present. **11037 is historical until both live checks pass.** No role, listener, account or service changes. Scripts syntax checked only.

### Handoff and recovery gates

1. Send only `D:\Downloads\alaa-batch-f.sh` and `D:\Downloads\hiba-f.csr` to Alaa's Ubuntu home. Run once as alaa.

   ```bash
   cd ~ && echo '999185f5f3a8297ae3761040bf6ddff4606bb48e9edd784a88247577ee2eeb44  alaa-batch-f.sh' | sha256sum -c --strict - && bash alaa-batch-f.sh prepare
   ```

   On inactive service or failed guard, return the error and preserve partial files. Otherwise return only the public hiba-f.pem, digest and status. Store it in D:\Downloads and run `bash infrastructure/replication/hiba-f-cert.sh DIGEST`. Keep both private keys on their respective machines. Require continuous primary logs from primary.000012 position 197 and no required GTID purged. Check log sequence and retention through the exercise.
2. After recovery approval, recheck saved container ID, image, mount label, startup seals, quarantine isolation, free space and exclusive volume ownership. Start only the saved physical container, never its offline sibling. Review recovery logs. Run `bash infrastructure/replication/physical-channel.sh check-f`. Require both threads stopped, no errors, durable binlogging, replica updates logged and exact Batch E state. Investigate any mismatch before proceeding.
3. After route approval restore the original disposable socat relay on quarantine and egress only, quarantine alias alaa-dere.tail6c7067.ts.net, fixed upstream 100.86.41.43:13381, no host publish. Use `physical-channel.sh start-f` with the existing private stream secret and `status-f` through Bash. These modes apply only at 11037. Stop if the operator lacks the credential. No configure or reset.

### Reverse path after separate approval

- While isolated, stop t08 and lock Hiba's copied t08_stream@localhost. Provision t08_reverse@localhost with a separate random 32-hex secret, only REPLICATION SLAVE, REQUIRE ISSUER '/CN=t08-ca' AND SUBJECT '/CN=t08-alaa-reverse'. Use a dedicated local admin session with session binlogging off only for local account changes. Keep read_only on, reseal super_read_only immediately even on error and independently verify grants, seals and unchanged GTIDs. Never use that session for marker writes.
- Cleanly stop the physical container and confirm exclusive volume access. Preserve it for forward recovery. For reverse service use a separate pinned container matjari-t08-hiba-physical-f with the same volume and identity, network none, no published ports and the same sealed startup options. Replace skip-networking and skip-ssl with loopback TCP, port 13383, require-secure-transport=ON, TLSv1.2/1.3 and explicit verified CA, server certificate and key readable only by the MySQL UID in protected storage. Verify via socket before permitting ingress.
- Require effective tailnet and host restrictions allowing only Alaa 100.86.41.43 to Hiba 100.104.214.101 TCP 13383. Check for broader grants. Only then run hiba-f-relay.ps1 with -Candidate FULL_CONTAINER_ID -ApprovedRestrictedIngress in foreground. It forwards binary traffic via a disposable pinned socat sharing the isolated network namespace. Verify DNS and run `bash ~/alaa-batch-f.sh probe` on Alaa before channel configuration.
- Install Alaa's client certificate and key privately under the dedicated TLS directory. Use channel t08_reverse on Alaa with SOURCE_HOST desktop-feqilqq.tail6c7067.ts.net, port 13383, auto-position, SSL and server verification enabled, explicit CA/client cert/key and TLSv1.2/1.3. Supply password only at START via protected stdin. Verify source UUID 9446c4a2-0482-11f2-bda9-8c5d2bc14825, both threads, workers, heartbeat and zero errors. Stop reverse, close relay, cleanly stop F container, verify volume released and restore original forward service at 11037 before the marker. Never run two owners.
- Before approving promotion, prepare and verify sealed restart of Alaa's dedicated unit against its existing data and UUID, including recovery of a transient unit. Repeat the container switch only after G0 drain and fencing. For failback switch back to the saved forward container after G1 reconciliation. Require reviewed full-set guards for each later boundary instead of start-f. Compare GTID_SUBTRACT in both directions and require the upstream purged set to be contained in the downstream executed set. Preserve both UUID intervals. Stop if any gate is unresolved.

### Hiba recovery evidence · 2026-12-31 UTC

Original pinned container started at 08:54:20 after exact startup option, volume ownership and quarantine checks. MySQL ready at 08:54:45 on the socket only. No reseed. Server 8203 retained UUID 9446c4a2-0482-11f2-bda9-8c5d2bc14825. Both protections ON. Executed 2dd61afe-0391-11f2-b226-00155d801291:1-11037, purged through 10972. Three physical logs retained, current physical-bin.000003 position 197. Replica update logging, sync_binlog and innodb_flush_log_at_trx_commit all 1. Both t08 threads OFF, receiver and worker errors 0. Auto-position, TLS and identity verification configured. Docker data filesystem 891 GiB available, container 440.5 MiB of 2.5 GiB at sampling.

Pending Alaa's live confirmation and log coverage. Only then run hiba-f-forward.sh with the confirmed full GTID interval followed by physical-channel.sh start-f using the existing private credential. No reverse or role changes approved.

### Forward recovery completed · 2026-12-31 09:41:53 UTC

Alaa's 09:35:06 UTC preflight showed 8201 sealed with both flags ON and primary.000012 at 3639739. The live authenticated probe confirmed 8201, super_read_only ON, empty purged set and TLS_AES_256_GCM_SHA384. Both nodes executed exactly 2dd61afe-0391-11f2-b226-00155d801291:1-11037. Hiba 8203 retained both protections and socket-only access. Channel t08 receiver and applier running, auto-position and TLS identity verification enabled, read position primary.000012 / 3639739, zero reported lag and zero receiver, SQL or worker errors.

Hiba's server certificate SHA-256 a346a71b89f31da4308aa4796a2f4de364cb52dd45b9ea1f3f3dd6eaf18736bb matched. Verified CA, server purpose, DNS SAN desktop-feqilqq.tail6c7067.ts.net and key match. Private staging copy verified. Expires 2027-01-30 09:35:06 UTC. No reverse listener or account changes. Next gate is approval for isolated identity provisioning and a reversible, write-free reverse channel check under restricted ingress. Require forward restart credential availability before interruption.

### Reverse ingress gate · 2026-12-31

Blocked before any switch. Effective Tailscale PacketFilterRules included wildcard destinations and ports 0–65535 for broad IPv4 ranges and tailnet IPv6. Alaa was online at 100.86.41.43. Windows showed no TCP 13383 listener, all firewall profiles enabled and the session unelevated. The relay's peer check runs after TCP accept and cannot establish network isolation by itself. Leave forward t08 running. Require effective restriction to Alaa's device for Hiba TCP 13383 before proceeding. An additive allow cannot narrow the existing wildcard. Preserve unrelated access. Recheck the effective filter before opening anything. Use the per-user Docker Desktop binary on this host.

### Host firewall gate resolved · 2026-12-31

[Firewall evidence and limits](evidence/batch-f-firewall.md) supersedes the earlier blocked ingress assessment. Reuse the two Windows rules. The relay runs the matching firewall script in read-only PreBind mode before opening a socket. The SQL guard is pinned to the 11037 connectivity exercise. Do not use it for later promotion boundaries without review. Preparation check found 8203 sealed at 11037 with both t08 threads ON, receiver error 0, copied t08_stream still unlocked and no t08_reverse. Keep the forward channel running until both operators and the restart credential are available.

### Direction verification complete · 2026-12-31 10:34:16 UTC

[Direction-switch evidence and limitations](evidence/batch-f-direction.md). Reverse connectivity accepted from live thread status and authenticated identity. Reverse heartbeat count unavailable. Original forward t08 restored and healthy at 11037. Reverse channel configured but stopped, temporary relay closed. No further retry for connectivity. Pause before any marker write, promotion or failover.

## Approved experiment

[Operator commands, fencing, measurements and recovery](BATCH_F_DRILL.md). Approved and executed once. The direction-check scripts pinned to 11037 are insufficient after the first marker. Use only the documented drill phases and explicit G0/G1 recovery modes. See the live evidence for the outcome.
