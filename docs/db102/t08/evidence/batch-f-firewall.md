# Batch F · Windows Firewall verification · 2026-12-31

Operator-reported observations on the disposable IPv4 TCP listener, with no database connection. Hiba used 100.104.214.101 port 13383. Alaa used 100.86.41.43.

| Phase | Hiba | Alaa |
|---|---|---|
| A, first run | Accepted expected peer | Connected |
| B, explicit temporary deny for Alaa | No accepted connection while blocked | Six-second timeout |
| C, first run | Removed temporary block, timing guard failed, listener closed | Timed out |
| C, separate retry | Effective base filters verified, temporary block absent in both stores, accepted 100.86.41.43, listener closed and port idle | Test-NetConnection returned True |

The first C failure triggered the 47-second deadline or pending-connection guard. Console selection was a possible cause. C passed on a fresh listener. The three successful observations span two runs.

The effective inbound block covers 0.0.0.0–100.86.41.42 and 100.86.41.44–255.255.255.255 for this local address and port. The allow covers Alaa on the Tailscale interface. The verified Windows controls satisfy the host restriction for preparation with an IPv4-only bind. Shared tailnet policy stays broad. An independent third peer did not attempt a connection. Exclusion of other peers is inferred from the effective filters. B tested a separate temporary block. These TCP checks do not establish MySQL authentication or replication.

Before binding, require the same effective rules and peer identity, no temporary rule, a sealed isolated candidate, both forward threads stopped, copied account locked and the reverse grant restricted to the dedicated certificate. Keep the relay peer-IP check before Docker forwarding. Require CA validation, server hostname verification and the client certificate on the reverse channel. Stop on drift. Never bind a wildcard or IPv6 socket.
