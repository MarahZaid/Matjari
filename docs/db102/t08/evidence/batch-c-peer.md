# Batch C · Hiba's peer probe, 2026-12-29

**Historical peer discovery. The subsequent policy review established unrestricted tailnet reachability.** No account, replication channel or dataset was required for this probe.

- Alaa's supplied start-c.sh output shows TCP 13381 forwarded to 127.0.0.1:13381 and the existing 3306 mapping still present. The approval prompt records an operator assertion only.
- Hiba's Windows Downloads resolved to D:\Downloads. The archive t08-public.tar.gz matched SHA-256 `2f254cacee387340ed027b5b856fa831f49c34d9297d6c04a39818e7ef474bd7`. The CA matched the separately supplied reference `87493ce3c5fa474352f3d3c791224ae646c76e056a5a3c5090d573850d29fe16`. Both digests also appear in Alaa's output.
- hiba-exchange.sh peer passed the CSR pin, client chain validation for sslclient, and public key comparison to the existing private key. Subject CN=t08-hiba, issuer CN=t08-ca.
- Both nodes online. Hiba 100.104.214.101 reached alaa-dere.tail6c7067.ts.net via 100.86.41.43 TCP 13381 through the temporary relay. MySQL VERIFY_IDENTITY with the pinned CA reached authentication and returned the expected ERROR 1045 for 't08_peer_probe'@'localhost'. Use the exact host localhost after the access gate.

## Option B · Alaa's source audit

At 2026-12-29 17:06:09 UTC Alaa explicitly accepted tailnet-wide TCP 13381 reachability, certificate and password enforcement, and Hiba's binlog privilege. The operator transcript records a successful audit before and after account creation. No other accounts were unlocked.

| Login | Authentication | Restriction |
|---|---|---|
| root@localhost | auth_socket | Local socket only |
| t08_stream@localhost | caching_sha2_password | SPECIFIED, issuer /CN=t08-ca, subject /CN=t08-hiba |

The sole reported stream grant was REPLICATION SLAVE on *.*. Tailscale Serve presents localhost to MySQL. Other tailnet devices can reach the handshake over IPv4 and IPv6. The exception relies on credentials and certificate verification. No change to the shared policy or port 3306 was requested.

## Batch C complete · 2026-12-29 17:20:55 UTC

[Live verification output](batch-c-verify.txt) from Hiba's dedicated Docker path, exit 0. The authenticated TLS session used TLS_AES_256_GCM_SHA384. MySQL returned t08_stream@localhost and exactly the grant above. The source UUID was 2dd61afe-0391-11f2-b226-00155d801291, ID 8201, super_read_only 1, GTID ON, executed interval 1-10972 under that UUID and empty purged history. The final 1 in the first query result indicates the empty-purged check passed.

| Client certificate | Password | Observed |
|---|---|---|
| Authorized | Correct | Authenticated, identity and grant verified |
| Absent | Correct | Rejected, MySQL 1045 |
| Authorized | Incorrect | Rejected, MySQL 1045 |

The temporary verification client exited. The dedicated relay and private route record remain for later authorized use. No binlog stream was opened and no application data was requested. Batch D remains on hold.
