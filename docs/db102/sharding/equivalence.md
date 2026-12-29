# S4B.2 · Live SQL equivalence

The [successful retry](evidence/s4b2.json) matched all 34 ordered
S4B.1 answers and hashes across 13 contracts, including three expected
foreign-resource denials. Six local cases used shard0, fourteen used
shard1 and fourteen global cases used both. The bridge recorded 71
business statement executions. There were zero wrong routes, incomplete
results or discrepancies. No baseline ran during this replay.

## Initial attempt

[Aborted attempt](evidence/s4b2-aborted.json) · [Pinned baseline](evidence/s4b1.json)

Both private servers started and the two clients passed their initial identity probes.
The second mutual independence check in shards.setup aborted while enumerating a
child's open descriptors. Descriptor 19 was listed but its link was absent when read.
The evidence cannot identify that descriptor's purpose or establish why it disappeared.
The check could not reconfirm listener ownership. No database creation, fixture load,
snapshot, business query or comparison occurred. The original service fingerprint
matched after cleanup and no temporary lab servers, sockets or roots remained.
The retry above is a separate artifact. Keep both records.

## Comparison procedure

The Python parent pins the schema, earlier evidence, S4A SQL catalog and ordered
reference cases. The Node reader receives only contract names, scenario labels and
inputs. Python keeps the expected answers out of the message stream. The parent
checks statements and bindings against preflight plans, restricts them to the intended
shards and verifies session configuration and connection identity before and after
each prepared execution. The SQL trace is derived from the verified session database.
A missing or unexpected statement, answer difference or changed connection fails
the run. Expected denials require a completed zero-row scope or resource SELECT.
The reader throws on denial, so only the bridge supplies a completed trace in that case.

The implementation uses the S3C.2 loader and separate read-only consistent snapshots
on immutable committed data. The pipe services requests serially. This procedure
makes no performance or distributed snapshot guarantees. Offline checks from the experiment directory use
`python3 -B -m unittest discover -s tests -p test_equivalence.py`.

### S4B.2a offline listener verification

During S4B.2 the second independent shard check reached
`shards.py:106 → smoke.py:153 → lab.py:186` (original line numbers).
Linux listed fd 19, then its link returned ENOENT during readlink. The
descriptor's purpose and reason for disappearance are unknown. Verification
stopped before database creation. The [abort record](evidence/s4b2-aborted.json)
still records zero comparisons.

The verifier allows three complete scan attempts in total, with no sleep and
one shared monotonic one-second budget. Only FileNotFoundError from reading
an enumerated fd link discards the whole attempt and permits a fresh scan.
Directory errors, access failures and other I/O errors propagate. Expiration
or exhaustion fails closed. The budget is checked between operations and
cannot preempt an individual blocked kernel call.

Each attempt rechecks the live foreground child, owner, executable, PID,
parent, start time, arguments, working directory, PID file and private
socket. The filesystem device/inode and kernel listener inode must match
the first observation and any prior successful verification. A complete
scan must show the listener among this child's own descriptors. TCP and
UUID checks remain mandatory. Identity is rechecked after scanning.
A changed identity or missing listener in a complete scan fails immediately.

Fabricated proc trees exercise these cases offline. The successful retry
completed with the revised checks. It does not bound future descriptor churn.

## Historical replay procedure

**Direct host only, and blocked there.** The same 34 cases passed again in the
[container lab](isolated-lab.md), which is the supported way to repeat them. A direct run would require the [live safety prerequisites](delivery.md#live-prerequisites)
and separate approval for each run. From the experiment directory,
`reference.py --s4b1-baseline-only` uses [the independent baseline procedure](reference.md#reproduction).
Verify its ordered scenario and answer hashes against the pinned artifact.
Confirm complete teardown and unchanged protected identities before any
shard launch. The sharded replay uses the existing pinned artifact directly.

```sh
python3 -E -s -B equivalence.py --s4b2-shards-only
```

Compare stdout with the recorded counts, digests, routes and completeness
fields. Never redirect into historical evidence. Stop on any failed check.
