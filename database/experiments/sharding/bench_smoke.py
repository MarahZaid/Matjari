"""Future S5B only. No arbitrary targets, SQL, datasets, or concurrency options."""
from contextlib import ExitStack, nullcontext
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import re
import select
import shutil
import subprocess
import sys

import benchmark as m
from bench_journal import Journal
import equivalence as e
from equivalence import b, lab, ref, shards, smoke, require
import resources

SUCCESS = "6708276a3badaa5062ec2a5de172f2b31d6067fa31e4752395f485975783e34e"
ABORT = "56df0f0ee3f7826e07db562f240aab71b2152e9786727256ebe98bd18ce51303"
GIB = 1 << 30
BASE = ("baseline",)


def evidence():
    pins = {**ref.PINS, "s4b1": e.REFERENCE, "s4b2-aborted": ABORT, "s4b2": SUCCESS}
    pins["s5b-aborted"] = "08400d3a6a29437b3102de1572995827fde0ad0ed0657e389fb051644b874568"
    for name, pin in pins.items():
        require(sha256(b.SOURCE.with_name(name + ".json").read_bytes()).hexdigest() == pin,
                "Historical evidence drift")
    require(sha256((b.HERE / "fixtures.mjs").read_bytes()).hexdigest() == b.FIXTURE_SHA,
            "Fixture source drift")
    cases = json.loads(b.SOURCE.with_name("s4b1.json").read_bytes())["scenarios"]
    require(ref.digest(cases) == e.SCENARIOS and len(cases) == 34, "Scenario drift")
    return cases


def environment():
    memory = resources.available_memory()
    limits = resources.limits()
    if limits["memory_headroom"] is not None:
        memory = min(memory, limits["memory_headroom"])
    cpus = len(os.sched_getaffinity(0))
    disk = shutil.disk_usage("/tmp")
    require(memory >= 4 * GIB and disk.free >= 5 * GIB and cpus >= 2 and
            (limits["cpus"] is None or limits["cpus"] >= 2), "Insufficient smoke headroom")
    dev = os.stat("/tmp").st_dev
    device = Path(f"/sys/dev/block/{os.major(dev)}:{os.minor(dev)}").resolve()
    rotation = next((p.read_text().strip() for p in (device / "queue/rotational",
                     device.parent / "queue/rotational") if p.is_file()), "unknown")
    return dict(cpu_affinity_count=cpus, cpu_limit=limits["cpus"],
                cpu_model=next((s.split(":", 1)[1].strip() for s in Path("/proc/cpuinfo").read_text().splitlines()
                               if s.startswith("model name")), platform.machine()),
                available_bytes=memory, disk_free=disk.free, disk_total=disk.total,
                rotational_hint=rotation, filesystem=subprocess.check_output(
                    ["findmnt", "-n", "-o", "FSTYPE", "-T", "/tmp"], text=True).strip(),
                load_average=list(os.getloadavg()), python=platform.python_version(), mysql="8.0.46")


def plans(client, role, cases, catalog):
    # Only two fixed corresponding reads. Preserve plan shape, never values or SQL.
    output = []
    for tag in ("odd-first", "orderCounts-year"):
        i = next(i for i, c in enumerate(cases) if c["scenario"] == tag)
        if role != "baseline" and e.ROLES.index(role) not in e.targets(cases[i]):
            continue
        key = cases[i]["contract"]
        stmt = next(s for s in catalog[i]["statements"] if s["key"] == key)
        if role == "baseline":
            sql = ref.CATALOG[key][0]
            bound = ref.prepared(key, stmt["params"])
        else:
            sql = stmt["sql"]
            bound = e.prepare(stmt, stmt)
        require(bound.count(b.binding(sql)) == 1, "Unexpected plan template")
        lines = b.exchange(client, bound.replace(b.binding(sql), b.binding("EXPLAIN FORMAT=TRADITIONAL " + sql)))
        require(lines, "No plan")
        for line in lines:
            fields = line.split("\t")
            require(len(fields) == 12 and all(re.fullmatch(r"[\w.$<>-]+", fields[j])
                    for j in (2, 4, 6, 9)), "Unknown plan shape")
            output.append(dict(role=role, scenario=tag, table=fields[2], access=fields[4],
                               index=fields[6], estimated_rows=fields[9]))
    return output


class Worker:
    def __init__(self, stack, runtime, roles, inputs, identities):
        self.cases, payload, self.catalog = inputs
        self.sessions = []
        self.runtime = runtime
        self.clients = {}
        for role in roles:
            client = stack.enter_context(smoke.session(runtime, role))
            self.clients[role] = client
            db = smoke.DATABASES[role]
            require(smoke.probe(client, f"USE {db}; SELECT DATABASE();\n".encode()) == db, "Wrong database")
            if roles == BASE:
                b.guard(runtime, client)
                b.exchange(client, "SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY;\n"
                           "START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;")
                self.reader = ref.ReferenceSession(runtime, client)
            else:
                self.sessions.append(e.Session(runtime, role, client))
            state = smoke.probe(client, b"SELECT CONNECTION_ID(),@@innodb_buffer_pool_size,"
                                b"@@session.transaction_read_only,@@session.transaction_isolation;\n").split("\t")
            require(state[0].isdecimal() and state[1:] == [str(GIB//len(roles)), "1", "REPEATABLE-READ"]
                    and (role, state[0]) not in identities, "Shared session or wrong budget")
            identities.add((role, state[0]))
        if self.sessions:
            self.serial = 0
            self.node = stack.enter_context(subprocess.Popen(
                [shutil.which("node"), "live-reader.mjs", "--bench"], cwd=b.HERE, env={},
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0))
            stack.callback(self.stop)
            self.send(payload)
            require(self.receive() == {"ready": True}, "Bridge not ready")

    def stop(self):
        if self.node.poll() is None:
            self.node.kill()
            self.node.wait()

    def send(self, data):
        with memoryview(data) as view:
            while view:
                n = self.node.stdin.write(view)
                require(n, "Bridge closed")
                view = view[n:]

    def receive(self):
        if not select.select([self.node.stdout], [], [], 20)[0]:
            raise TimeoutError
        line = self.node.stdout.readline(1 << 20)
        require(line.endswith(b"\n"), "Truncated reply")
        return json.loads(line)

    def execute(self, i):
        case = self.cases[i]
        if not self.sessions:
            return ref.answer(self.reader.select, case["contract"], case["input"])
        self.send((b.compact({"start": i}) + "\n").encode())
        trace = []
        while True:
            msg = self.receive()
            require(msg["scenario"] == case["scenario"], "Out-of-order response")
            if "id" not in msg:
                return trace, msg
            self.serial += 1
            require(msg["id"] == self.serial, "Unexpected bridge sequence")
            value = e.dispatch(case, self.catalog[i], self.sessions, trace, msg)
            self.send((b.compact(dict(id=self.serial, value=value)) + "\n").encode())

    def validate(self, i, reply):
        case = self.cases[i]
        if self.sessions:
            try:
                return e.compare(case, self.catalog[i], *reply)["match"]
            except lab.Unsafe as error:
                if str(error).startswith("Answer mismatch"):
                    return False
                raise
        return reply == case["answer"] and ref.digest(reply) == case["answer_sha256"]

    def finish(self):
        if self.sessions:
            self.send(b'{"done":true}\n')
            self.node.stdin.close()
            require(self.node.wait(timeout=10) == 0 and not self.node.stdout.read(), "Bridge exit")
            for session in self.sessions:
                session.finish()
        else:
            b.guard(self.runtime, self.reader.client)
            b.exchange(self.reader.client, "COMMIT;")


def phase(name, inputs, indices, journal, factory=None, observer=None):
    require(name in ("baseline", "shards"), "Unknown phase")
    journal.require_visibility(name)
    roles = BASE if name == "baseline" else e.ROLES
    require(not any(Path("/tmp").glob(lab.PREFIX + "*")), "Lab overlap")
    host = environment()
    initial = smoke.listeners()
    runs, explains = [], []
    with (factory or lab.Lab)(shards_only=roles != BASE) as runtime:
        root = runtime._root
        with runtime.phase(roles):
            current = smoke.listeners()
            require(initial[0] == current[0] and initial[1] <= current[1], "Listener drift")
            pids = [runtime._children[r].pid for r in roles]
            with ExitStack() as loading:
                if roles == BASE:
                    result = b.load(runtime, loading.enter_context(smoke.session(runtime, "baseline")))
                    prior = json.loads(b.SOURCE.with_name("s3c1.json").read_bytes())
                    require(result["stored"] == prior["stored"] and result["inserted"] == 8785, "Data drift")
                else:
                    clients = shards.setup(runtime, loading)
                    result = shards.transactions(runtime, clients)
                    prior = json.loads(b.SOURCE.with_name("s3c2.json").read_bytes())
                    require(all(prior[k] == v for k, v in result.items()), "Shard drift")
            for r in range(m.ROUNDS):
                for c in m.CLIENTS:
                    with ExitStack() as stack:
                        identities = set()
                        workers = [Worker(stack, runtime, roles, inputs, identities) for _ in range(c)]
                        if not explains:
                            for role, client in workers[0].clients.items():
                                explains.extend(plans(client, role, inputs[0], inputs[2]))
                        m.batch(workers, list(range(len(inputs[0]))))
                        m.batch(workers, m.schedule(indices, r, c, "warm", m.WARM))
                        order = m.schedule(indices, r, c, "measure", m.REPEATS)
                        # Resource counters are read outside every timed interval.
                        with observer(name, runtime, r, c, workers) if observer else nullcontext():
                            samples = m.batch(workers, order)
                        runs.append(dict(round=r, clients=c, samples=samples, mysql_clients=c*len(roles),
                                         processes=1+len(roles)+c*(len(roles)+int(roles != BASE)),
                                         load_average=list(os.getloadavg())))
                        for worker in workers:
                            worker.finish()
                journal.checkpoint(name, runs, explains, host)
            if roles != BASE:
                smoke.distinct_shards(runtime)
        require(runtime.exits == dict.fromkeys(roles, 0), "Unclean shutdown")
    require(not os.path.lexists(root) and all(not Path("/proc", str(pid)).exists() for pid in pids)
            and initial == smoke.listeners(), "Cleanup barrier failed")
    return dict(cleanup=True, correct=True, runs=runs, plans=explains, environment=host,
                servers=len(roles), pool_bytes_each=GIB//len(roles))


def main():
    require(sys.argv[1:] == ["--approved-s5b-smoke"], "Separate S5B smoke authorization required")
    print(execute())


def execute(preflight=None, make_journal=Journal, factory=None, observer=None):
    cases = evidence()
    inputs = e.inputs()
    require(inputs[0] == cases, "Scenario mismatch")
    indices = [i for i, case in enumerate(cases) if case["scenario"] not in e.DENIALS]
    require(len(indices) == 31 and len({cases[i]["contract"] for i in indices}) == 13, "Missing cases")
    shards.preflight_data()
    (preflight or smoke.preflight)()
    require(not any(Path("/tmp").glob(lab.PREFIX + "*")), "Residual lab")
    journal = make_journal()
    try:
        journal.boundary("preflight")
        options = {k: v for k, v in dict(factory=factory, observer=observer).items() if v}
        def checked_phase(name):
            result = phase(name, inputs, indices, journal, **options)
            journal.boundary(name)
            return result
        lab.RUNTIME_ENABLED = True
        try:
            phases = m.sequential(checked_phase)
        finally:
            lab.RUNTIME_ENABLED = False
        report = assemble(phases, cases, indices)
        journal.promote(json.loads(report))
    except BaseException:
        journal.fail()
        raise
    return report


def assemble(phases, cases, indices):
    ratios = m.comparison(phases, cases, indices)
    evidence()
    return m.render(version=1, profile="smoke", seed=m.SEED, warmups=m.WARM, measured=m.REPEATS,
                        dataset=dict(logical=8785, physical=[4658, 4901], orders=1000, events=4000,
                                     manifest_sha256=b.SOURCE_SHA, schema_sha256=smoke.DIGEST),
                        scenarios=[c["scenario"] for c in cases], reference=e.REFERENCE,
                        equivalence=SUCCESS, phases=phases, shards_over_baseline=ratios)


if __name__ == "__main__":
    main()
