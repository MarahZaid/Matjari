# G2 · Restart and recovery for the existing T08 pair

[Final report](T08_FINAL_REPORT.md) · [Measured final state](evidence/batch-f-live.md) · [Frozen G2 policy](../../../infrastructure/replication/g2.bash)

**Use only after separate operational authorization.** No recovery or new database test was executed to prepare this procedure. These are future commands for a stopped component. A healthy pair needs no action. The two-UUID G2 modes are offline-reviewed and have not been exercised live.

## Fixed contract

The last approved state is exactly the following set, independent of formatting and interval order.

```text
2dd61afe-0391-11f2-b226-00155d801291:1-11042,
9446c4a2-0482-11f2-bda9-8c5d2bc14825:1
```

Preserve both intervals. primary.000013 position 1151 was a final observation. Rotation can change the file without adding transactions. Compare executed sets both ways. The original post-restore watermark 10972, Batch E 11037, G0 and G1 are historical. Never use the original configure, start, start-f, start-g0, start-g1, promotion, reverse, seed or import modes for G2 recovery. Do not use an older exported copy of a script. Use the reviewed files together from this workspace.

Freeze administration and external writers. Require Alaa's dedicated 8201 as sole source and Hiba's original physical 8203 as replica. Establish current ownership, intended shutdown reason, logs, sufficient physical and virtual disk space, memory, certificate validity, retained history and time synchronization. Inspect Docker volume ownership and Tailscale identity before startup. Keep the mixed server, port 3306, app, other services and firewall policy untouched. No automated service restarts. If the expected storage or identity is missing, **do not initialize or create a replacement**.

On both operators' appropriate Ubuntu WSL terminals, start from the repository root and use `cd infrastructure/replication`. The source helper also needs the existing installed configuration and local CA. Hiba needs the existing private saved IDs and TLS files. Do not transfer private material or use recorded terminals.

## 1 · Alaa source

Use [alaa-g2.sh](../../../infrastructure/replication/alaa-g2.sh) with [alaa.cnf](../../../infrastructure/replication/alaa.cnf). For an already running dedicated service the following checks are read-only.

```bash
systemctl show matjari-t08.service -p ActiveState -p MainPID -p Restart
bash alaa-g2.sh check
tailscale.exe serve status
```

If the dedicated transient unit was collected and **only after proving it is stopped**, use `bash alaa-g2.sh boot` instead of check. This verifies the original datadir UUID, files, config, startup arguments, TLS and lack of a unit, socket, PID file or listener. It validates configuration and requires the interactive boot phrase. It recreates only the sealed dedicated systemd process with the original resource and AppArmor policy and replica auto-start suppressed. Boot necessarily permits normal MySQL crash recovery. A failed post-start check leaves the instance for inspection. Do not retry blindly.

Require the script's sealed G2 and reverse OFF result. Check existing Tailscale Serve maps the approved source TCP 13381 to its loopback destination, with the original 3306 mapping unchanged. If absent or changed, stop for route review. The source script never edits routing. Check all reverse threads remain OFF, all copied data is present, and no additional schema or transactions appeared. Keep both read-only protections enabled. Communicate the actual executed and purged sets privately. Confirm the fresh G2 result immediately before the forward start.

## 2 · Hiba container and route

Ensure no reverse relay is listening. In Windows PowerShell this inspection must return zero.

```powershell
$ErrorActionPreference='Stop'
@(Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq 13383).Count
```

In Hiba's Ubuntu terminal inspect ownership before any change.

```bash
docker ps -a --filter volume=matjari-t08-hiba-physical-data --no-trunc
docker ps -a --filter name=matjari-t08-hiba-physical-relay
docker network inspect matjari-t08-hiba-quarantine matjari-t08-hiba-egress
```

Only matjari-t08-hiba-physical-1 may own the volume while running. Its -offline sibling and matjari-t08-hiba-physical-f must stay stopped. The saved owner must match the volume label and image. Stop for missing networks, changed endpoints or any unexpected consumer. Never use the logical 8202 volume.

| Existing state | Next command in Hiba's terminal |
|---|---|
| Original node already running | `bash physical-channel.sh check-g2` |
| Original node exited and no running volume user | `bash physical-channel.sh boot-g2` only after explicit startup authorization. It checks the saved ID, exact arguments, mounts, network and isolation, then starts the original container and runs check-g2 |
| Both threads ON and route present | `bash physical-channel.sh status-g2`. Verify health below and finish without any start command |
| Both threads OFF, expected relay missing and egress network empty | `bash hiba-f-forward.sh --g2` after route authorization. Recreates only the pinned disposable outbound relay. No MySQL port is published |
| Relay already present | `bash physical-channel.sh status-g2` checks the pinned relay and channel. Do not recreate it |
| Partial thread state, unexpected connection, errors, unknown volume or any mismatch | Stop. Preserve output. Never force an automatic recovery |

Check-g2 prints server identity, the complete executed set, purged history, log positions, flags, channel and worker state. Inspect the full set printed by SELECT. A single SHOW REPLICA STATUS line may omit the second UUID after a newline. Check-g2 does not require the temporary relay. Read-only checks can report stopped threads without implying health.

## 3 · Resume only the existing forward channel

Only with both forward threads OFF, reverse OFF, original TLS route verified, both seals intact and both exact G2 checks successful, run these in Hiba's private interactive WSL terminal.

```bash
bash physical-channel.sh start-g2
bash physical-channel.sh status-g2
```

Review the result of each step. Do not pass passwords through arguments, logs, files or chat. The G2 mode requires an interactive operator attestation and hidden password prompt. The separate FIFO used for the historical drill is unnecessary. The [channel script](../../../infrastructure/replication/physical-channel.sh) verifies the reverse owner and listener are stopped, reattaches client TLS files to tmpfs, authenticates the source with hostname verification and checks the grant, sealed source, executed and purged history. Only the existing t08 channel is started. It requires matching source identity, both threads, no receiver/applier/worker errors, zero reported lag, a GTID wait and a rising heartbeat counter. On a failed start verification it attempts to stop only t08. Confirm actual thread state after any error.

For acceptance, require the complete G2 set on both nodes, empty differences in both directions, TLS and auto-position enabled, matching source UUID and ID 8201, consistent read and execute positions after drain, and no reverse activity. Recheck the source seal and its stopped reverse channel. Never clear history in response to an error.

## 4 · Recovery boundaries

- **Intact but different history** — pause even if one set is a proper subset. Record GTID_SUBTRACT in each direction, local and source purged sets, last errors and required binlogs. A reviewed catch-up requires proof that every missing GTID is available and no local transaction is unexpected. G2 is an exact restart guard, not a generic reconciliation command.
- **Missing logs or damaged volume** — preserve original and staged data. The historical physical seed stops at A:10972. A new, separately authorized restore requires verified backup coverage and every missing origin, including H:1. Validate on new isolated storage before changing roles. Never assume retention still covers G2.
- **Direction or credential uncertainty** — leave both sealed. Confirm owners, close temporary reverse exposure under the operator's control and reconcile before authorizing a single direction. Do not grant additional privileges or bypass certificate checks. Reissue expired credentials separately. The original temporary reverse server certificate was recorded as expiring on 30 January 2027.
- **Protection failure** — freeze access and use the designated owner's incident procedure to reseal or hard-fence only the affected dedicated instance. Never promote based on a missing heartbeat. No GTID resets, manual injection, skipped events, blanket cleanup or volume deletion.
