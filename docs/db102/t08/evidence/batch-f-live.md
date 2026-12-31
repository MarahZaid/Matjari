# Batch F · Live controlled writer switch · 2026-12-31 UTC

A = 2dd61afe-0391-11f2-b226-00155d801291 (Alaa 8201). H = 9446c4a2-0482-11f2-bda9-8c5d2bc14825 (Hiba 8203). Timings use operator-local monotonic clocks. Hiba observations are local, Alaa observations are relayed by the operators. No secrets recorded.

At 10:44:54–10:44:56 Hiba confirmed A:1-11037, both protections ON, TCP disabled, primary.000012 position 3639739, forward receiver/applier running, lag 0, TLS verification and auto-position on, errors 0, 22 heartbeats, local physical-bin.000007 position 197, purged A:1-10972. Hiba reported elevated PreBind passed. Both operators confirmed the admin freeze and private credentials available. Available memory 4.7 GiB, C 15 GiB, D 731 GiB, Docker filesystem 891 GiB.

## Drain and hard fence

Alaa's startup validation succeeded. At 10:47:25 Alaa committed the unique schema, table and row 1 (origin 8201, token c733f45e60d01474575e3bdaf3b78e9a). G0 = A:1-11040, primary.000012 position 3640714. Hiba verified G0, physical-bin.000007 position 1226, marker and healthy forward at 10:50:02.

GO issued at 10:50:08. Alaa reported stop started 10:51:34, fenced 10:51:46, same G0, PID 46165 gone, MainPID=0, LoadState=not-found, ActiveState=inactive, no dedicated socket, pidfile or port 13381 listener. Received FENCED-c733f45e60d01474575e3bdaf3b78e9a and explicit hold-off confirmation. No promotion based on connectivity loss.

## Promotion and observed recovery

At 10:52:47 Hiba stopped t08 and proved both GTID differences against G0 empty, row 1 present and no concurrent write transaction. Observed RPO was zero acknowledged transactions lost at this planned boundary. At 10:52:49 Hiba confirmed G1 = A:1-11040,H:1, physical-bin.000007 position 1575. A new session verified both rows including row 2 (origin 8203, token 79e5d0197241e4d6dc37b1dc232c1ac3). Both flags ON. At 10:52:50 the monotonic RTO was 161774 ms from GO through reseal and fresh-session read. Includes operator coordination, not client rerouting or automatic recovery.

Hiba reconfirmed G1 at 10:52:59. The original container stopped cleanly before the isolated TLS container acquired the volume. G1 and both protections confirmed, forward receiver and applier OFF, TLS enabled. No concurrent write authority.

## Reverse application and failback

Alaa reported sealed recovery at G0 in 2198 ms and reverse catch-up through the fresh row checks in 2450 ms. Both markers and G1 matched after recovery. Reverse channel used GTID auto-position and TLS identity verification, lag 0, IO/SQL errors 0. Reverse heartbeat count reached 2. The script waited for a count increase after the row check. The operator summary did not include the sample timestamp or initial count. Both reverse threads OFF and protections ON, DRAINED-79e5d0197241e4d6dc37b1dc232c1ac3. Hiba closed the relay. No second reverse run.

At 10:59:03 Hiba verified G1, both row tokens and physical-bin.000008 position 237. Confirmed TCP 13383 closed before stopping the TLS owner and restarting the original socket-only container. The authenticated source probe verified Alaa 8201 at G1, super_read_only ON, no purged GTIDs and TLS_AES_256_GCM_SHA384. Forward t08 returned with IO and SQL Yes, lag 0, errors 0, auto-position and certificate verification Yes, heartbeat 10:59:51.180872. G1 differences empty and both marker rows verified on Hiba at 10:59:52. Failback finished 10:59:53 in 28071 ms, from after relay closure check through the return and verification. FORWARD-c733f45e60d01474575e3bdaf3b78e9a issued for cleanup.

## Final synchronized state · PASS

At 11:01:28 UTC Alaa reported G2 sealed and cleaned, both protections ON and primary.000013 position 1151. The successful cleanup guard required reverse threads OFF, both marker values, no additional objects, exactly two logged drops and the test schema absent. At 11:02:35 UTC Hiba confirmed both GTID differences empty against that exact G2 set and verified the schema t08_f_c733f45e60d01474575e3bdaf3b78e9a absent.

```text
2dd61afe-0391-11f2-b226-00155d801291:1-11042,
9446c4a2-0482-11f2-bda9-8c5d2bc14825:1
```

Hiba's source read and executed positions both matched primary.000013 at 1151. Local physical-bin.000009 position 816. Source UUID A and ID 8201. Forward receiver/applier Yes, lag 0 seconds, IO and SQL error numbers 0 and no worker errors. TLS and server verification Yes. Auto-position 1. Six forward heartbeats, last at 11:02:28.505864. Both Hiba protections ON. TCP 13383 closed and the isolated reverse container exited 0. Reverse OFF evidence comes from Alaa's drain and cleanup, with no direct administrative access to her machine.

| Observed measure | Result |
|---|---:|
| Planned writer RTO including operator handoffs | 161.774 s |
| Observed RPO at G0 | 0 acknowledged transactions lost |
| Sealed source restart and validation | 2.198 s |
| Reverse catch-up through transaction verification | 2.450 s |
| Failback through forward verification | 28.071 s |

All times are separate intervals. They do not measure application downtime. This exercise established controlled fencing, one isolated promoted commit, real reverse application, failback and cleanup. It did not exercise an unplanned loss, automatic election or an application cutover. No replay is needed. Keep the original forward topology and both UUID intervals. All old single-boundary and G0/G1 scripts are historical for this run. Future restart logic must account for the actual full set including H:1, the transient source service, temporary relay and in-memory credentials.
