# Feature 4 DB102 disposable environment

Step 1 prepares an empty MySQL instance. It does not load fixtures, measure
queries, create experimental indexes or run concurrency tests. The
[runner](../../../database/experiments/feature4-environment.mjs) borrows the
private server pattern from [the administration experiment](../../../database/experiments/run-db102.mjs)
without starting that experiment or writing its evidence.

## Requirements

Use a non-root Linux or WSL account, Node.js 22.16+ or a newer LTS with
the existing API dependencies, and a trusted MySQL 8 installation at
`/usr/sbin/mysqld`. The baseline targets MySQL 8.4. MySQL 8.0.46 compatibility
needs a successful local run. The runner checks for at least 1 GiB free
under `/tmp`, requests a 128 MiB InnoDB buffer pool and enables Performance
Schema. Allow additional memory and disk space for the server and its logs.
No system MySQL service or application database credentials are needed.

## Commands

From the repository root, run one mode at a time. Each invocation gets its
own new directory, server and schema.

```bash
node database/experiments/feature4-environment.mjs --check
```

This mode starts the child, creates and verifies the empty schema, stops the
child and removes its private workspace. Accept a run only if the verification
summary and cleanup confirmation appear and the process exits zero.

```bash
node database/experiments/feature4-environment.mjs --hold
```

This mode requires a terminal. After the same checks, the runner prints the
generated socket path and waits. Press **Enter** or **Ctrl+C** in that terminal
to shut down and clean up. There is no separate stop command. Keep the terminal
open while inspecting the environment. Close any inspection clients before
ending the hold. The account created by insecure initialization is local to
this instance and has no password. Treat the directory and its socket as
private. Other processes running under the same OS account can access them.
The hold is for inspection only and does not enforce read-only access for
external clients.

## Isolation and schema checks

- Only the two exact modes are accepted. No host, port, database, executable,
  configuration file or workspace overrides are supported. The runner reads
  no application environment file and passes a minimal environment to the
  child. Both initialization and normal startup use `--no-defaults`.
- A private directory under `/tmp` contains the new data directory, socket,
  PID file, temporary files and logs. TCP, MySQL X Protocol and file imports
  are disabled. The driver has an explicit Unix socket and multiple statements
  disabled. No existing socket or TCP fallback is used.
- The runner checks socket type and owner, child PID, server paths, networking,
  Performance Schema availability and foreign key enforcement before creating
  the sole application schema, `matjari_feature4_bench`. MySQL creates its own
  internal system schemas. The runner verifies the selected application
  database before submitting any table definition.
- The reviewed bytes of migration 001 are pinned by SHA-256. Only the 17
  expected unqualified InnoDB CREATE TABLE definitions are extracted in
  dependency order and submitted individually. Original database directives,
  validation statements and migrations 002–004 are excluded. A fingerprint
  mismatch, including a line-ending change, requires review before proceeding.
  Never run the original migration as a fallback.
- Metadata checks cover the exact table list, storage engines, declared index
  names, uniqueness and column order, foreign key columns, referenced tables,
  delete actions and enforced check names. MySQL may supply additional
  supporting indexes. Check expressions come from the pinned DDL. This step
  does not test invalid inserts. Each application table must be empty.

## Shutdown and recovery

The runner closes its connection and signals only its own spawned child with
SIGTERM. It never uses a PID file to select a process to stop. It waits up
to 30 seconds for shutdown. During startup, interruption is handled at safe
checkpoints, so initialization may take time to finish. Failed startup or
verification exits nonzero and retains diagnostics. On uncertain shutdown,
unexpected workspace entries or directory identity mismatch, cleanup stops
and reports the workspace. Never substitute a system service command.

If the runner is killed abruptly, its detached child and temporary files may
survive. Inspect the exact printed workspace, its owner, `init.log` and
`server.log`. Independently verify the process owner, executable, data
directory and socket before any manual recovery. A PID alone is insufficient.
Do not remove files while the server might still be active. If ownership
cannot be confirmed, leave the resources in place for review.
