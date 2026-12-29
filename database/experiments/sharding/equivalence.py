"""S4B.2 only. Route pinned smoke inputs through S4A over two private sessions."""
from collections import Counter
from contextlib import ExitStack
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import re
import select
import shutil
import subprocess
import sys

import baseline as b
import lab
from lab import require
import reference as ref
import shards
import smoke

REFERENCE = "77c2e4789a501ad4bdf775d3b2c642b704aa6c776ad1b30f0b15341bc9284243"
SCENARIOS = "d5e2b25b8188840d667948cb29073e6688dd98bfa59e8f5ad70f1d5df04e1627"
CATALOG = "02b1dad9ed30842964a1eccc2eac73164c72eb2eef3f06fc20e19348aa53926d"
DENIALS = {"foreign-store": "scope", "foreign-order": "orderDetail", "foreign-product": "products"}
ROLES = shards.ROLES


def inputs():
    for key, pin in ref.PINS.items():
        require(sha256(b.SOURCE.with_name(key + ".json").read_bytes()).hexdigest() == pin, "Evidence drift")
    raw = b.SOURCE.with_name("s4b1.json").read_bytes()
    require(sha256(raw).hexdigest() == REFERENCE, "Invalid S4B.1 artifact")
    cases = json.loads(raw)["scenarios"]
    require(len(cases) == 34 and ref.digest(cases) == SCENARIOS, "Scenario drift")
    require(sha256((b.HERE / "queries.mjs").read_bytes()).hexdigest() == CATALOG, "Unreviewed SQL catalog")
    # Verify the negative cases really challenge tenant isolation within one parity.
    resources = {"foreign-store": ("stores", "storeId"), "foreign-product": ("products", "productId"),
                 "foreign-order": ("orders", "orderId")}
    owners = {(table, row["id"]): row["tenant_id"] for table, row in b.fixtures()
              if table in ("stores", "products", "orders")}
    public = []
    for case in cases:
        ref.validate(case["input"])
        if case["scenario"] in resources:
            table, field = resources[case["scenario"]]
            tenant = case["input"]["tenantId"]
            owner = owners[table, case["input"][field]]
            require(owner != tenant and int(owner) % 2 == int(tenant) % 2, "Invalid foreign scope case")
        require(ref.digest(case["answer"]) == case["answer_sha256"], "Reference digest mismatch")
        public.append({k: case[k] for k in ("scenario", "contract", "input")})
    payload = (b.compact(public) + "\n").encode()
    plans = json.loads(subprocess.check_output(
        [shutil.which("node"), "live-reader.mjs", "--plans"], input=payload, env={}, cwd=b.HERE, timeout=15))
    require(len(plans) == len(cases), "Incomplete plans")
    for case, plan in zip(cases, plans):
        require(plan["shards"] == targets(case) and plan["name"] == case["contract"]
                and plan["args"] == case["input"], "Invalid preflight plan")
        for stmt in plan["statements"]:
            prepare(stmt, stmt)
    return cases, payload, plans


def targets(case):
    tenant = case["input"].get("tenantId")
    expected = [int(tenant) % 2] if tenant else [0, 1]
    require(case["expected_shards"] == expected, "Reference destination mismatch")
    return expected


def prepare(request, allowed):
    # Only the parent's preflight plan supplies SQL and values. The child cannot
    # change the template, projection, types, order or bindings.
    require(ref.digest(request) == ref.digest(allowed), "Statement outside pinned plan")
    sql, params = allowed["sql"], allowed["params"]
    require(sql.startswith("SELECT ") and sql.count("?") == len(params) and
            not re.search(r";|--|/\*|\b(?:INTO|UPDATE|USE|OUTFILE|INSERT|DELETE|DROP)\b", sql, re.I),
            "Not an approved read")
    assignments, names = [], []
    for i, value in enumerate(params):
        key = f"@v{i}"
        names.append(key)
        if type(value) is int:
            require(1 <= value <= 101, "Invalid integer limit")
            encoded = str(value)
        else:
            require(type(value) is str, "Invalid parameter type")
            encoded = b.binding(value)
        assignments.append(f"{key}={encoded}")
    require(names, "Unbound smoke statement")
    return ("SET " + ",".join(assignments) + ";\nSET @s4_sql=" + b.binding(sql) +
            ";\nPREPARE routed_read FROM @s4_sql;\nEXECUTE routed_read USING " +
            ",".join(names) + ";\nDEALLOCATE PREPARE routed_read;")


class Session:
    def __init__(self, runtime, role, client):
        require(role in ROLES and runtime._shards_only, "Non-shard handle")
        self.runtime, self.role, self.client = runtime, role, client
        self.connection = None
        self.closed = False
        self.guard()
        b.exchange(client, "SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY;\n"
                   "START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;")
        self.verify()

    def guard(self):
        shards.guard(self.runtime, self.role, self.client)

    def verify(self):
        require(not self.closed and self.client.poll() is None, "Expired session")
        self.guard()
        state = smoke.probe(self.client, b"SELECT DATABASE(),CONNECTION_ID(),@@session.transaction_read_only,"
                            b"@@session.transaction_isolation;\n").split("\t")
        require(len(state) == 4 and state[0] == shards.DB[self.role] and state[1].isdecimal()
                and state[2:] == ["1", "REPEATABLE-READ"], "Unsafe SQL session")
        if self.connection is None:
            self.connection = state[1]
        require(self.connection == state[1], "Changed SQL connection")
        # Derive the destination from live MySQL, independently of the JS handle.
        shard = tuple(shards.DB.values()).index(state[0])
        identity = ref.digest([str(self.runtime._uuids[self.role]), self.connection])
        return dict(shard=shard, verified=True, database=state[0], transport="private-unix", identity=identity)

    def execute(self, request, allowed):
        sql = prepare(request, allowed)
        receipt = self.verify()
        lines = b.exchange(self.client, sql)
        require(self.verify() == receipt, "Changed session during execution")
        rows = [{k: ref.canonical(k, v) for k, v in zip(allowed["columns"], line.split("\t"), strict=True)}
                for line in lines]
        return dict(shard=receipt["shard"], identity=receipt["identity"], key=allowed["key"],
                    rows=rows, rowCount=len(rows), complete=True)

    def finish(self):
        self.verify()
        b.exchange(self.client, "COMMIT;")
        self.closed = True


def compare(case, plan, trace, reply):
    tag = case["scenario"]
    expected = targets(case)
    require(reply.get("scenario") == tag and reply.get("destinations") == expected, "Reader route mismatch")
    denied = tag in DENIALS
    require(reply.get("denied", False) is denied, f"Unexpected access result for {tag}")
    keys = [stmt["key"] for stmt in plan["statements"]]
    if denied:
        keys = keys[:keys.index(DENIALS[tag]) + 1]
    actual = sorted(trace, key=lambda t: t["shard"])
    require([(x["shard"], x["key"]) for x in actual] == [(i, key) for i in expected for key in keys],
            f"Wrong or incomplete dispatch for {tag}")
    if denied:
        require(actual[-1]["rows"] == 0 and all(x["rows"] == 1 for x in actual[:-1]),
                "Denial without verified empty scope or resource")
    else:
        require(reply.get("trace") == actual, f"Reader and SQL trace disagree for {tag}")
    digest = ref.digest(reply["result"])
    require(reply["result"] == case["answer"] and digest == case["answer_sha256"],
            f"Answer mismatch for {tag}: {digest} expected {case['answer_sha256']}")
    return dict(scenario=tag, contract=case["contract"], expected_shards=expected,
                bridge_trace=trace, reader_trace=reply.get("trace"), expected_denial=denied, denial_enforced=denied,
                actual_sha256=digest, reference_sha256=case["answer_sha256"], complete=True, match=True)


def dispatch(case, plan, sessions, trace, message):
    index = message["shard"]
    require(type(index) is int and index in targets(case), "Unauthorized shard dispatch")
    session = sessions[index]
    require(session.role == ROLES[index], "Substituted shard handle")
    if message["statement"] is None:
        return session.verify()
    position = sum(t["shard"] == index for t in trace)
    require(position < len(plan["statements"]), "Excess statement")
    allowed = plan["statements"][position]
    result = session.execute(message["statement"], allowed)
    require(result["shard"] == index and result["complete"] is True and result["key"] == allowed["key"]
            and result["rowCount"] == len(result["rows"]), "Wrong or incomplete SQL reply")
    trace.append(dict(shard=result["shard"], key=result["key"], rows=result["rowCount"]))
    return result


def replay(sessions, cases, payload, plans):
    results = []
    with subprocess.Popen([shutil.which("node"), "live-reader.mjs", "--read"], env={}, cwd=b.HERE,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0) as child:
        try:
            # Buffered writer for full frames even when the daily result exceeds pipe capacity.
            writer = io.BufferedWriter(child.stdin)
            writer.write(payload)
            writer.flush()
            serial = 0
            for case, plan in zip(cases, plans, strict=True):
                trace = []
                while True:
                    require(select.select([child.stdout], [], [], 20)[0], "Reader timeout")
                    line = child.stdout.readline(1024 * 1024)
                    require(line.endswith(b"\n"), "Reader disconnected or incomplete")
                    msg = json.loads(line)
                    require(msg["scenario"] == case["scenario"], "Out-of-order request")
                    if "id" not in msg:
                        results.append(compare(case, plan, trace, msg))
                        break
                    serial += 1
                    require(msg["id"] == serial, "Replayed request")
                    value = dispatch(case, plan, sessions, trace, msg)
                    writer.write((b.compact({"id": serial, "value": value}) + "\n").encode())
                    writer.flush()
            writer.write(b'{"done":true}\n')
            writer.close()
            require(child.wait(timeout=10) == 0 and child.stdout.read() == b"", "Bridge did not finish")
        finally:
            if child.poll() is None:
                child.kill()
                child.wait()
    return results


def run(factory=None, preflight=None):
    cases, payload, plans = inputs()
    shards.preflight_data()
    (preflight or smoke.preflight)()
    initial = smoke.listeners()
    with (factory or lab.Lab)(shards_only=True) as runtime:
        root = runtime._root
        with runtime.phase(ROLES):
            pids = [runtime._children[r].pid for r in ROLES]
            current = smoke.listeners()
            require(initial[0] == current[0] and initial[1] <= current[1], "Listener drift")
            with ExitStack() as stack:
                clients = shards.setup(runtime, stack)
                populated = shards.transactions(runtime, clients)
                prior = json.loads(b.SOURCE.with_name("s3c2.json").read_text())
                require(all(prior[k] == v for k, v in populated.items()), "S3C.2 readback mismatch")
                sessions = [Session(runtime, r, clients[r]) for r in ROLES]
                smoke.distinct_shards(runtime)
                results = replay(sessions, cases, payload, plans)
                for session in sessions:
                    session.finish()
            smoke.distinct_shards(runtime)
        require(runtime.exits == dict.fromkeys(ROLES, 0) and
                all(not Path("/proc", str(pid)).exists() for pid in pids), "Unclean exit")
    require(not os.path.lexists(root) and smoke.listeners() == initial, "Cleanup mismatch")
    counts = Counter(row["contract"] for row in results)
    require(len(results) == 34 and len(counts) == 13, "Incomplete comparison")
    return dict(checkpoint="S4B.2", mysql="8.0.46", baseline_started=False, reference_sha256=REFERENCE,
                ordered_reference_sha256=SCENARIOS, schema_sha256=smoke.DIGEST, s3c2_sha256=ref.PINS["s3c2"],
                rows_by_shard={r: populated["instances"][r]["rows"] for r in ROLES},
                logical_sha256=populated["logical"]["sha256"], physical=populated["physical_rows"],
                logical=populated["logical"]["rows"], extra_shared=populated["extra_shared_rows"],
                s3c2_verified=True, private_sessions_verified=True, read_only_repeatable_read=True,
                passed=len(results), contracts={k: dict(passed=n, failed=0) for k, n in counts.items()},
                wrong_routes=0, incomplete_results=0, discrepancies=0, runtime_removed=True,
                listeners_unchanged=True, cases=results)


if __name__ == "__main__":
    require(sys.argv[1:] == ["--s4b2-shards-only"], "Explicit S4B.2 authorization required")
    lab.RUNTIME_ENABLED = True
    try:
        print(json.dumps(run(), indent=2))
    finally:
        lab.RUNTIME_ENABLED = False
