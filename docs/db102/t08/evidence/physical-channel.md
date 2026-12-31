# Physical candidate replication configuration

[Batch E cleanup](batch-e-live.md) advanced the verified boundary to 1–11037. The activation values below are historical.

**Active and verified on 2026-12-30 at 20:25:57 UTC.** The physical candidate is a read-only replica. Application connectivity remains unchanged.

## Activation and follow-up

Hiba used the one-time WSL handoff and [physical channel script](../../../../infrastructure/replication/physical-channel.sh) at 20:25:08 UTC. The authenticated source probe verified the pinned CA, hostname, client certificate, t08_stream@localhost identity and sole REPLICATION SLAVE grant. The probe negotiated TLS_AES_256_GCM_SHA384. The channel requires TLS 1.2 or 1.3 with source certificate identity verification. No password was stored in the channel configuration.

| Observation | Activation 20:25:19 UTC | Follow-up 20:25:56–57 UTC |
|---|---|---|
| Receiver and applier | Yes / Yes | Yes / Yes |
| Source ID and UUID | 8201, 2dd61afe-0391-11f2-b226-00155d801291 | Same |
| Log and read position | primary.000012, 197 | primary.000012, 197 |
| Auto-position, TLS, verify server certificate | 1, Yes, Yes | 1, Yes, Yes |
| Last IO / SQL error numbers | 0 / 0 | 0 / 0 |
| Seconds behind source | 0 | 0 |
| Read-only, super-read-only, skip networking | ON / ON / ON | ON / ON / ON |

The receiver recorded one heartbeat at 20:25:45.721461. All four applier workers were ON with maximum error number 0. Source binary logging was enabled with ROW format, GTID mode and consistency ON, super_read_only ON, and an empty purged set. The authenticated source and replica executed sets matched the [restored boundary](physical-restore.md) exactly at `2dd61afe-0391-11f2-b226-00155d801291:1-10972`. No transactions were missing. The receiver opened the current source binary log at the snapshot position. The retrieved set remained empty. No new transaction was available to demonstrate application of a post-snapshot write.

The copied local stream account remains unlocked but requires a client certificate. Server TLS and TCP listeners are disabled locally. Keep the candidate isolated. Startup uses skip-replica-start, a tmpfs certificate directory and a session-supplied replication password. After a restart verify the fixed relay, reattach credentials and recheck GTID continuity before starting. The script currently requires the sealed snapshot boundary. Do not reuse it unchanged if the source has advanced.

## Historical configuration check at 20:12:09 UTC

The original temporary relay was absent. Hiba restored the pinned socat forwarder as `matjari-t08-hiba-physical-relay` between the original T08 networks. Its only target is 100.86.41.43 TCP 13381. Tailscale reported the expected peer online. The internal quarantine network provides the source DNS alias. The verified physical container was cleanly stopped and retained as `matjari-t08-hiba-physical-1-offline`. Never start that old container alongside the replacement. Both reference the same physical data volume. The running replacement retained the original candidate name, MySQL data, ID and UUID, with no published ports and only the internal Docker network.

| Observation | Result |
|---|---|
| Local identity | 9446c4a2-0482-11f2-bda9-8c5d2bc14825, server 8203 |
| Executed before and after network change | 2dd61afe-0391-11f2-b226-00155d801291:1-10972 |
| Local protections | read_only and super_read_only ON, skip_networking ON, server SSL disabled, X Protocol inactive |
| Copied t08_stream@localhost | account_locked=N, SPECIFIED issuer /CN=t08-ca and subject /CN=t08-hiba. Local socket connections cannot provide the required TLS certificate. Keep listeners disabled. |
| Candidate outbound TLS handshake | alaa-dere.tail6c7067.ts.net port 13381, TLSv1.3, TLS_AES_256_GCM_SHA384, CA and hostname verified |
| Channel | t08, t08_stream, auto-position 1, SSL and server certificate verification YES, TLSv1.2 and TLSv1.3 |
| Receiver and applier | Both OFF, both last error numbers 0, lag NULL, source UUID empty, source ID 0 |
| Live source GTID coverage and binlog | Pending authenticated access. No binary log request sent. |

At this earlier check, the CA and client certificate validated and the key matched. The channel was deliberately stopped until the password became available.
