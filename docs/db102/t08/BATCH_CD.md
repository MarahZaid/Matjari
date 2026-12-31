# T08 · Alaa and Hiba execution card

**[Authoritative T08 final report](T08_FINAL_REPORT.md)** · [G2 recovery](G2_RECOVERY.md) · Historical procedure below. Do not use for a G2 restart.

[Snapshot accepted for isolated replication](SNAPSHOT.md). **[Batch C passed under Option B](evidence/batch-c-peer.md). Alaa accepted the exception and Hiba verified authentication. Steps 1 and 2 below are historical. Do not repeat. [Batch D receipt verified](evidence/batch-d-receipt.md). Import interrupted. [Recovery assessment and offline plan](evidence/batch-d-recovery.md). Hiba approved checkpointed continuation without an update pause. See the live measurement in the recovery assessment. Never launch a second importer.**

## C · Explicit network exception

The unrestricted tailnet policy stays in place. Other tailnet members can reach Alaa's TCP 13381 over IPv4 and IPv6, see the MySQL greeting, attempt authentication and consume connections. This exception replaces the earlier exclusive TCP requirement. Keep port 3306, the original server, forwarding and application unchanged. No restart, CSR generation or policy edit.

The [completed peer probe](evidence/batch-c-peer.md) established the TLS server identity and forwarded peer. MySQL sees localhost for forwarded traffic. This host restriction cannot distinguish devices. The dedicated CA, private client key, exact certificate issuer and subject, and independent random password protect the replication login. Protect the CA signing key and never issue a duplicate client identity. Revoke access and rotate affected credentials on suspected compromise.

Alaa must explicitly accept this exposure as the host operator. The earlier approval assumed exclusive access. Get the responsible owner's approval first if Alaa lacks authority to accept the exception or delegate immediate binlog access. REPLICATION SLAVE permits binary log reads upon credential release. No data download, replica initialization, channel start or application cutover is authorized here.

### 1. Alaa

Use a private terminal. Place the new [account-option-b.sh](../../../infrastructure/replication/account-option-b.sh) in Ubuntu home alongside the existing t08-alaa-cd directory. Do not run the old account-c.sh or start-c.sh.

```bash
cd ~ && echo '1aacf1c352bdd745f495d33b3e49258a9f5fdd02914b3d3c5934beddbd96ea37  account-option-b.sh' | sha256sum -c - && bash account-option-b.sh
```

Enter `ACCEPT OPTION B` only after accepting those conditions. The script pins the original helpers, source UUID, sealed GTID boundary and CA. It checks every unlocked account including anonymous accounts. Only root@localhost using auth_socket may be active before creation. Mandatory roles or an existing stream account stop execution. The script creates t08_stream@localhost locked, checks its sole grant and certificate restrictions, unlocks and checks the final inventory. Only these two logins should appear. Save the UTC audit and grant lines without the password. Use the approved secret manager for Hiba. Do not share terminal captures containing the password.

### 2. Hiba

After Alaa confirms the audit, from the Matjari repository root run

```bash
bash infrastructure/replication/hiba-exchange.sh verify
```

Enter the password privately when prompted. Record the UUID, 8201, GTID, nonempty cipher, authenticated t08_stream@localhost and sole REPLICATION SLAVE grant. Require error 1045 for both the correct password without a certificate and the valid certificate with an incorrect password. A transport error does not count. This tests the replication login without requesting a binary log stream. The fixed relay stays up on success. Record the results before accepting C. If any unexpected login succeeds, isolate the dedicated listener promptly and have Alaa lock the stream account before investigating. Do not change 3306 or automatically retry a partial account setup.

## D · Interrupted first import

Alaa completed the encrypted handoff. Hiba verified receipt and initialized the dedicated volume. Windows interrupted the import. The first-import commands are retired for this volume. Do not replay the seed, initialize storage, reset GTIDs or start the replica. See the recovery plan above.

## Failure or restart

Stop on any failure. Preserve partial files, volume and diagnostics. Never retry initialization over existing storage, skip transactions, reset GTIDs or purge logs. If isolation is needed, Hiba stops only the verified T08 replica with `docker stop -t -1 matjari-t08-hiba-replica-1`. Alaa can disable only the new listener with `tailscale.exe serve --tcp=13381 off` after verifying ownership. Never reset Serve globally. Confirm the 3306 mapping remains unchanged. A failed sealed-source restart requires review of the transient T08 unit, never bootstrap.

This card covers first activation. The relay, tmpfs certificates and startup-only channel credentials require controlled reattachment after restart. Do not rerun import or assume automatic recovery. Recheck the UUID, GTID continuity, TLS and both threads before use.

Offline checks from the repository root use `python3 infrastructure/replication/test-cd-offline.py`. They exercise syntax and synthetic seed handoff, without live services.
