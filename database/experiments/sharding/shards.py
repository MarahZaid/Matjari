"""S3C.2 only. Two private servers, fixed smoke stream, no baseline startup."""
from contextlib import ExitStack
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

import baseline as b
import lab
import smoke
from lab import require

ROLES = ("shard0", "shard1")
DB = dict(zip(ROLES, ("t06_lab_even", "t06_lab_odd")))
PLAN = json.loads(b.source)
SHARED = {"users", "customers", "customer_addresses", "store_categories"}
PRIOR_SHA = "46120d9da458530375f1901d086c9a57f1d8d02596337396281b8b3337571156"
prior = b.SOURCE.with_name("s3c1.json").read_bytes()
require(sha256(prior).hexdigest() == PRIOR_SHA, "Baseline evidence drift")
BASE = json.loads(prior)["stored"]
require(all(BASE[k] == v for k, v in PLAN["baseline"].items())
        and SHARED == set(PLAN["sharedTables"]), "Baseline and placement disagree")

ROUTED = """
import {fixtures} from './fixtures.mjs';
import {destinations} from './placement.mjs';
let order;
for (const [name, row] of fixtures(1000)) {
  if (name === 'orders') order = row;
  if (destinations(name, row, order).includes(Number(process.argv[1]))) {
    console.log(JSON.stringify([name, row]));
  }
}
"""


def routed(role):
    index = ROLES.index(role)
    with subprocess.Popen([shutil.which("node"), "--input-type=module", "-e", ROUTED, str(index)],
                          cwd=b.HERE, env={}, stdout=subprocess.PIPE) as child:
        try:
            for line in child.stdout:
                yield json.loads(line)
            require(child.wait(timeout=10) == 0, "Routing failed")
        finally:
            if child.poll() is None:
                child.kill()
                child.wait()


def logical(streams):
    """Use fixture keys only for merge order. Every returned value comes from a shard."""
    order = None
    for table, expected in b.fixtures():
        if table == "orders":
            order = expected
        if table in SHARED:
            owners = ROLES
        elif table == "events" and expected["tenant_id"] is None:
            owners = ("shard0",)
        else:
            if table == "payments":
                require(order and order["id"] == expected["order_id"], "Payment parent mismatch")
                tenant = order["tenant_id"]
            else:
                tenant = expected["id"] if table == "tenants" else expected["tenant_id"]
            owners = (ROLES[int(tenant) % 2],)
        copies = []
        for role in owners:
            pair = next(streams[role], None)
            require(pair and pair[0] == table and b.key(table, pair[1]) == b.key(table, expected),
                    f"Missing or misplaced {table} record on {role}")
            copies.append(pair[1])
        require(copies[0] == copies[-1], f"Divergent reference snapshot in {table}")
        yield table, copies[0]
    for stream in streams.values():
        require(next(stream, None) is None, "Unexpected extra record")


def preflight_data():
    require(b.reconcile(b.fixtures()) == BASE, "Generated stream differs from S3C.1")
    for role in ROLES:
        b.reconcile(routed(role), PLAN[role])
    require(b.reconcile(logical({r: routed(r) for r in ROLES})) == BASE, "Offline merge mismatch")


def guard(runtime, role, client):
    require(role in ROLES and set(runtime._children) == set(ROLES), "Unexpected servers")
    session_guard(runtime, role, client)


def session_guard(runtime, role, client):
    """Per-server checks. Callers must verify the expected topology first."""
    sock = runtime.verified_socket(role)
    smoke.check_identity(smoke.probe(client, smoke.IDENTITY), runtime._uuids[role], sock.parent.parent)
    query = b"""SELECT DATABASE(),@@foreign_key_checks,@@unique_checks,@@autocommit,
    (FIND_IN_SET('STRICT_TRANS_TABLES',@@sql_mode)>0 OR FIND_IN_SET('STRICT_ALL_TABLES',@@sql_mode)>0),
    (SELECT GROUP_CONCAT(schema_name) FROM information_schema.schemata
     WHERE schema_name IN ('t06_lab_even','t06_lab_odd','t06_lab_baseline'));
"""
    require(smoke.probe(client, query) == DB[role] + "\t1\t1\t1\t1\t" + DB[role],
            f"Isolation or constraint mismatch on {role}")


def setup(runtime, stack):
    smoke.distinct_shards(runtime)
    clients = {r: stack.enter_context(smoke.session(runtime, r)) for r in ROLES}
    smoke.distinct_shards(runtime)
    for r in ROLES:
        smoke.select_fresh_database(clients[r], DB[r])
    for r in ROLES:
        guard(runtime, r, clients[r])
    empty = " + ".join(f"EXISTS(SELECT 1 FROM `{t}`)" for t in b.BLOCKS)
    for r in ROLES:
        metadata = b.exchange(clients[r], b.DDL + smoke.METADATA.format(nonempty=empty))
        smoke.verify_metadata("\n".join(metadata))
    return clients


def ownership(client, role):
    parity = ROLES.index(role)
    checks = []
    for t in b.ACTIVE - SHARED:
        if t == "payments":
            checks.append(f"SELECT COUNT(*) FROM payments p JOIN orders o ON p.order_id=o.id "
                          f"WHERE MOD(o.tenant_id,2)<>{parity}")
        else:
            field = "id" if t == "tenants" else "tenant_id"
            checks.append(f"SELECT COUNT(*) FROM `{t}` WHERE MOD({field},2)<>{parity}")
    require(b.exchange(client, " UNION ALL ".join(checks) + ";") == ["0"] * len(checks),
            f"Wrong tenant parity on {role}")
    globals_count = int(smoke.probe(client, b"SELECT COUNT(*) FROM events WHERE tenant_id IS NULL;\n"))
    require(globals_count == (10 if parity == 0 else 0), "Global event placement mismatch")
    return globals_count


def verify(runtime, clients):
    smoke.distinct_shards(runtime)
    results = {}
    for role in ROLES:
        client = clients[role]
        guard(runtime, role, client)
        expected = PLAN[role]
        b.integrity(client, expected["tables"])
        globals_count = ownership(client, role)
        actual = b.reconcile(b.readback(client, routed(role)), expected)
        results[role] = dict(actual, database=DB[role], global_events=globals_count,
                             foreign_keys_checked=29, orphans=0, wrong_parity=0,
                             payment_colocation=True, monetary_checks=True)
    streams = {r: b.readback(clients[r], routed(r)) for r in ROLES}
    merged = b.reconcile(logical(streams), BASE)
    require(merged == BASE, "Stored logical records differ from S3C.1")
    physical = sum(result["rows"] for result in results.values())
    shared = sum(merged["tables"][t]["rows"] for t in SHARED)
    require((physical, shared, merged["rows"]) == (9559, 774, 8785)
            and physical - shared == merged["rows"], "Row reconciliation failed")
    return {"instances": results, "logical": merged, "physical_rows": physical,
            "extra_shared_rows": shared, "single_owner_rows": merged["rows"] - shared,
            "missing_or_duplicate_single_owner_rows": 0, "shared_snapshots_equal": True}


def transactions(runtime, clients):
    pending = []
    try:
        for role in ROLES:
            guard(runtime, role, clients[role])
            pending.append(role)
            b.exchange(clients[role], "START TRANSACTION;")
        for role in ROLES:
            guard(runtime, role, clients[role])
            b.insert_all(clients[role], routed(role), PLAN[role]["tables"])
        before = verify(runtime, clients)
        # Independent commits. A completed commit cannot be undone by the peer's rollback.
        for role in ROLES:
            guard(runtime, role, clients[role])
            b.exchange(clients[role], "COMMIT;")
            pending.remove(role)
        after = verify(runtime, clients)
        require(before == after, "Post-commit results differ")
        return after
    except BaseException:
        for role in pending:
            try:
                guard(runtime, role, clients[role])
                b.exchange(clients[role], "ROLLBACK;")
            except Exception:
                # Disconnection by ExitStack rolls back outstanding work on an unusable session.
                continue
        raise


def run():
    preflight_data()
    smoke.preflight()
    initial = smoke.listeners()
    with lab.Lab(shards_only=True) as runtime:
        root = runtime._root
        with runtime.phase(ROLES):
            pids = [runtime._children[r].pid for r in ROLES]
            current = smoke.listeners()
            require(initial[0] == current[0] and initial[1] <= current[1], "Listener drift")
            with ExitStack() as stack:
                clients = setup(runtime, stack)
                report = transactions(runtime, clients)
            smoke.distinct_shards(runtime)
        require(runtime.exits == dict.fromkeys(ROLES, 0) and
                all(not Path("/proc", str(pid)).exists() for pid in pids), "Unclean shard shutdown")
    require(not os.path.lexists(root) and smoke.listeners() == initial, "Cleanup mismatch")
    return {"checkpoint": "S3C.2", "mode": "shards-only", "mysql": "8.0.46",
            "schema_sha256": smoke.DIGEST, "s3b_sha256": b.SOURCE_SHA, "s3c1_sha256": PRIOR_SHA,
            "batch_limit": b.LIMIT, "verified_distinct_socket_only_servers": True,
            "strict_fk_unique_checks": True, "empty_schema_checks_each": smoke.COUNTS,
            "indexes_each": smoke.INDEXES, "independent_commits": 2,
            "pre_and_post_commit_equal": True, "matches_s3c1": True,
            "runtime_removed": True, "existing_listeners_unchanged": True, **report}


if __name__ == "__main__":
    require(sys.argv[1:] == ["--s3c2-shards-only"], "Explicit S3C.2 authorization required")
    lab.RUNTIME_ENABLED = True
    try:
        print(json.dumps(run(), indent=2))
    finally:
        lab.RUNTIME_ENABLED = False
