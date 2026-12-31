# Batch F · Direction check at the sealed Batch E boundary

2026-12-31 UTC. Alaa 8201, UUID 2dd61afe-0391-11f2-b226-00155d801291. Hiba 8203, UUID 9446c4a2-0482-11f2-bda9-8c5d2bc14825. Expected set 2dd61afe-0391-11f2-b226-00155d801291:1-11037.

At 10:13:10 the initial Hiba check began. Forward t08 reported both threads Yes, source 8201, primary.000012 position 3639739, auto-position and TLS server verification enabled, lag 0, both error numbers 0. Both threads were then stopped. Hiba kept read_only enabled. With TCP disabled and session binary logging disabled for local account DDL only, super_read_only was briefly lifted, the copied stream login locked and t08_reverse@localhost restricted to issuer /CN=t08-ca and subject /CN=t08-alaa-reverse. Only REPLICATION SLAVE was granted. Both protections were verified on and both threads OFF before clean shutdown.

The isolated container used the same volume exclusively, network none, TLS on loopback, no published ports. It verified the original UUID, identical executed set, both protections ON and both t08 threads OFF. No application writes or promotion.

At 10:20:30 Alaa confirmed the expected interval and both protections. Reverse login verified TLS_AES_256_GCM_SHA384. At 10:21:09 both reverse threads were OFF and both protections ON. The exit handler printed REVERSE STOPPED AND SEALED, without REVERSE VERIFIED. Hiba showed one reverse login with only probe statements. The -N flag suppressed field names in vertical output and the status filter exited early. Reproduced with a read-only formatting query and verified the corrected -BrE parser. No reverse heartbeat established on this attempt.

After confirming port 13383 closed, Hiba stopped the isolated owner cleanly, started the original container sealed and reattached forward credentials. At 10:25:25 UTC both t08 threads were running, auto-position and TLS verification on, 8201 at primary.000012 position 3639739, lag 0 and no receiver, applier or worker errors. Exact GTID set unchanged on both sides. Source TLS probe negotiated TLS_AES_256_GCM_SHA384.

## Retry and final disposition

At 10:28:30 UTC forward was healthy before the retry. Hiba observed both forward threads OFF before switching containers and again under TLS on the isolated instance. Both protections remained ON at 11037. No account changes on retry.

Alaa reported both reverse threads running with lag 0, IO and SQL errors 0, server certificate verification enabled and GTID auto-position enabled. The script only reached the heartbeat predicate after the TLS identity and grant probe and the status gate including source ID 8203 passed. The heartbeat predicate referenced the wrong column. No reverse heartbeat count or independent worker-query result was captured. The reverse stop handler confirmed both threads OFF, both protections ON and exact GTID equality at 11037. Hiba closed the relay and port 13383 was verified closed before the return.

Accepted for controlled reverse connectivity only. No application transactions were issued. Reverse transaction application, heartbeat count, promotion and failover remain unproven. No further switch is needed for connectivity. The earlier exported Alaa scripts are superseded by infrastructure/replication/alaa-f-reverse.sh.

At 10:34:16 UTC the original forward t08 was restored. Live authenticated Alaa 8201 and Hiba 8203 matched the exact expected interval. Both ends sealed. Receiver and applier Yes, lag 0, IO and SQL errors 0, no worker errors, GTID auto-position and TLS identity verification enabled. Source UUID matched Alaa, primary.000012 position 3639739. TLS probe used TLS_AES_256_GCM_SHA384. MySQL 8.0.46 on Hiba confirmed COUNT_RECEIVED_HEARTBEATS and LAST_HEARTBEAT_TIMESTAMP. The corrected predicate returned 1 on forward t08 with one heartbeat sampled at 2026-12-31 10:34:15.693326. That sample applies to forward only.
