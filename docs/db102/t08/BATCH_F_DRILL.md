# Batch F · Controlled failover, recovery and failback

**[Completed successfully on 2026-12-31](evidence/batch-f-live.md). Historical commands only. Do not replay.** One run at the accepted 11037 checkpoint. No application traffic moves. Only Alaa's transient matjari-t08.service and Hiba's two previously verified, mutually exclusive physical containers participate. No account changes, firewall edits, resets, reseeding or application writes. Leave the shared database and all existing recovery assets alone.

## Gates and evidence

Use one live authenticated operator call. Freeze all other T08 administration, restarts and writes for the window. No operator may start a stopped instance without the handoff below. Exchange nonsecret receipts verbatim over the call. They are human confirmations, not a distributed lock. A lost connection is never proof of fencing. Keep both machines awake. Check sufficient host resources, retained source logs from primary.000012 position 197 through the last commit, private keys, certificate validity, forward password handoff, reverse secret and matching saved container IDs before the first write. Abort on unexpected startup arguments, existing test artifacts, unknown channels or GTID drift. Alaa's dedicated unit must have no independent supervisor or restart automation. No uncontrolled clients or concurrent privileged sessions.

Use A = 2dd61afe-0391-11f2-b226-00155d801291 and H = 9446c4a2-0482-11f2-bda9-8c5d2bc14825. Expected sets below assume one GTID per logged statement. Stop and reconcile any deviation. Never force a GTID.

| Stage | Expected exact executed set | Evidence |
|---|---|---|
| Entry | A:1-11037 | Both sealed, forward healthy, reverse off |
| G0 | A:1-11040 | Alaa creates unique schema, one InnoDB table, then commits marker 1 |
| G1 | A:1-11040,H:1 | Hiba alone commits marker 2. Alaa must receive H:1 and the identical random token through reverse replication |
| G2 | A:1-11042,H:1 | Alaa drops only the marked table and its empty schema. Hiba applies both drops |

Throughout the exercise read_only remains ON. The active writer is the sole local socket administrator with a short super_read_only exception. Each write uses normal binary logging. The script reseals immediately and attempts resealing on failure. Ordinary clients never gain write access. Promotion means granting the isolated test writer authority on Hiba only after a verified hard fence. No DNS, endpoint or application cutover.

Capture UTC and nonsecret terminal output for each phase, including server IDs, GTIDs, log coordinates, flag pairs, thread status, TLS, errors, timings, row checks and operator confirmations. Keep credentials out of transcripts. Save results separately from this plan. Do not infer success if a script exits prematurely.

## Exact commands after approval

Use Windows PowerShell as Administrator only for the guarded relay and firewall inspection. All Bash commands use the stated operator's Ubuntu terminal. Run the steps in order and stop on any error. The functions below apply only in their defining shell.

### 1 · Stage operators and confirm entry

The checksum in the historical command below identifies the executed Windows handoff file. The repository copy of batch-f-drill.sh differs by one removed trailing space on the GO guard line. Its SHA-256 is `c11951257b974d865b79d91b2ffc6e834b94c61a5b4227c8b5df9a20d918dcb1`. Preserve the original checksum when auditing the live run.

Hiba sends only D:\Downloads\T08-F\batch-f-live.sh to Alaa's Windows Downloads. Both operators keep the previously verified private materials. Use the new drill scripts only.

Hiba, separate WSL terminal. Enter the forward secret privately and leave the terminal open until consumed.

```bash
bash ~/git/Matjari/infrastructure/replication/hiba-stream-input.sh
```

Hiba, Administrator PowerShell. This mode only inspects existing filters. Require the two permanent rules and no temporary block.

```powershell
$D='D:\Downloads\T08-F'
$R="$D\relay-drill.ps1"
$W="$D\t08-f-firewall.ps1"
if ((Get-FileHash $R).Hash -ne 'abd120f17a16892d21083a6a302a57b6b8826230c194adada23fbab4bd932eb9') { throw 'Relay hash mismatch' }
if ((Get-FileHash $W).Hash -ne '09106f174026659bec614725cd03a1f2ec72c807933ad517bbbd71a70a5e5d34') { throw 'Guard hash mismatch' }
& $W -Mode PreBind
```

Hiba, main WSL terminal.

```bash
cd ~/git/Matjari/infrastructure/replication
hiba_drill() { bash ./batch-f-drill.sh --approved-drill "$1"; }
hiba_drill ready
```

Alaa, WSL. The marker step checks the existing unit, config validation, reverse metadata, source logs and seals before the first write. Enter HIBA-READY only upon receiving Hiba's clearance.

```bash
alaa_drill() {
  local f=/mnt/c/Users/alaad/Downloads/batch-f-live.sh
  echo "9b9d1b04f555b3f3208e79fab8cbb14293a73af21db8c3e0f26e03885a55cb74  $f" | sha256sum -c --strict - &&
    bash "$f" --approved-drill "$1"
}
alaa_drill marker && alaa_drill fence
```

Send the G0 RUN value to Hiba, wait at the GO prompt. If the marker command fails, do not fence.

### 2 · Drain, fence and promote

Hiba runs the following and inputs the run ID. After G0 arrives, confirm ALAA-WAITING then START-TIMER and immediately send the printed GO receipt.

```bash
hiba_drill promote && hiba_drill relay
```

Alaa pastes the GO receipt in the waiting fence command. It confirms no open transactions, G0, service identity and Restart=no, then stops only the dedicated unit. Require the original PID gone, transient unit unloaded, socket, PID file and dedicated listener absent. Alaa must confirm the server stays off and send the FENCED receipt. Never infer the receipt or fabricate it.

Hiba pastes that receipt. The script stops only t08, verifies both threads off, full G0 and row 1 again, then performs one logged Hiba insert and reseals. Confirm both GTID differences empty against G1 and read the two exact rows in a fresh session. Send the G1 proof token to Alaa. The relay phase cleanly stops the original sealed container before starting the isolated TLS container on the same volume. Require both threads OFF, both flags ON, G1 retained and the Hiba transaction available in its binlogs.

### 3 · Recover and prove reverse application

Hiba, same Administrator PowerShell. Start only after the sealed relay phase succeeds. The relay rechecks live filters, target, account restrictions, seals and G1. Keep the window open until reverse drain. The cutoff is 15 minutes.

```powershell
if ((Get-FileHash $R).Hash -ne 'abd120f17a16892d21083a6a302a57b6b8826230c194adada23fbab4bd932eb9') { throw 'Relay hash mismatch' }
& $R -Candidate 408bb95ff2c306be2339d99743c157cbd29817f427acf7c11cfce32a3198a205 -ApprovedRestrictedIngress -AfterPromotion
```

Alaa, after RELAY READY and Hiba's explicit G1 seal confirmation. Enter HIBA-SEALED-G1, the proof token, then the existing reverse password at the hidden prompt.

```bash
alaa_drill recover && alaa_drill reverse
```

Recovery recreates only the original transient service with its existing files, original server UUID, resource limits, sealed flags, TLS and replica auto-start disabled. Require G0 with only marker 1 before START. Reverse must show source H, server 8203, TLS verification, auto-position, both threads running, lag 0 and no errors. Require the G1 wait, exact set equality and matching Hiba marker. Require COUNT_RECEIVED_HEARTBEATS to increase after application and capture LAST_HEARTBEAT_TIMESTAMP. Then stop reverse, check both OFF and both protections ON, and send DRAINED receipt. A heartbeat alone cannot establish transaction application.

### 4 · Fail back, clean and verify

Hiba closes only the relay via Ctrl+C after receiving DRAINED. In main WSL run the following and paste the receipt.

```bash
hiba_drill failback
```

The script requires port 13383 closed, G1 and both rows intact on Hiba. It hard-stops the isolated container before starting the original sealed socket-only replica. The forward channel verifies Alaa's authenticated G1, retained history, TLS and UUID before using the staged password. Require both threads healthy, lag 0, G1, both markers and the FORWARD receipt. No Hiba writes after promotion.

Alaa pastes the FORWARD receipt only after Hiba confirms failback.

```bash
alaa_drill cleanup
```

Only the run-specific schema may be removed. Require both rows and tokens, no extra objects and reverse stopped. Reseal and confirm G2 on Alaa. Hiba then runs:

```bash
hiba_drill final
```

Require both G2 differences empty, schema absent on both, original UUIDs, both protections ON on both servers, reverse OFF, relay closed, forward IO/SQL Yes, TLS verification, auto-position, zero errors, zero reported lag and a fresh forward heartbeat. Preserve the two UUID intervals and existing channels.

## Measurement

- Observed RTO uses Hiba's monotonic clock from GO issuance through the first committed Hiba transaction, reseal and fresh-session confirmation. It includes handoffs and shutdown time. Record the printed milliseconds. It measures planned writer recovery, not production client availability.
- Observed RPO compares the last acknowledged Alaa set G0 with Hiba immediately before promotion. Record GTID_SUBTRACT in both directions and exact marker presence. Report zero lost acknowledged transactions (zero observed recovery gap) only if both differences are empty and the token matches. A discrepancy aborts promotion. No extrapolation to sudden failure.
- Record Alaa's sealed restart and reverse verification durations separately. Reverse time includes START, catch-up and validation. Failback time covers the container switch and verified forward recovery after relay closure. Preserve handoff UTC times separately for total elapsed time.

## Failure handling

1. Stop at the first failure. Freeze both operators. Never replay a write command after an uncertain commit. Verify super_read_only and read_only immediately. If an exception left a reachable instance unsealed, restore super_read_only through its verified local admin socket. If fencing cannot be established, keep the other side sealed. No network partition or timeout authorizes a writer.
2. Before G0 or during a partial marker, preserve the sealed original topology. Inspect actual committed GTIDs and run-specific objects. Do not run the normal cleanup against a partial state.
3. If Alaa was fenced and Hiba is independently proven sealed at exactly G0 with only marker 1, keep Hiba stopped as a writer. Stop t08 if reconnecting. Alaa may use `alaa_drill recover-g0` with the unchanged-G0 confirmation. After both operators confirm reverse OFF and identical G0, resume only the stopped original forward channel from Hiba's main terminal with `bash physical-channel.sh start-g0 </dev/null` using the staged FIFO. Preserve the marker for reviewed cleanup.
4. Once Hiba may have committed, keep Alaa fenced from writes. Check both executed sets and marker 2 before any restart decision. Hiba G1 is authoritative if confirmed. Recover Alaa sealed at G0 and catch up from retained Hiba logs. If reverse stops early, first confirm both directions OFF. Retry only the missing reverse step from exact G0 after fixing the cause. If already at G1, validate the token and drained state separately. Do not rerun the insert or invent receipts.
5. If failback fails, keep both sides sealed. After proving reverse OFF, TCP 13383 closed and both sets exactly G1, resume a stopped forward channel on the original running Hiba container via `bash physical-channel.sh start-g1 </dev/null` with a fresh FIFO if consumed. If cleanup partially committed, inspect actual DDL and wait for the exact committed set before reviewing any remaining cleanup.
6. Unexpected GTIDs, missing required logs, wrong identity, uncertain fencing or damaged data require a stop and separate recovery review. Preserve binlogs, original data, backup, staging, logical checkpoint and evidence. Never skip transactions, reset GTIDs, initialize a datadir, use both containers concurrently or start opposing channels together.
