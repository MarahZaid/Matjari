"""S8 only. Equal-cost comparison of one server against two shards in the container lab.

Both arms use the same worker, SQL, checks and merge code. Fixed profiles, no targets,
SQL or dataset options. Every arm of every round gets fresh servers, and only one arm
exists at a time.
"""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
import gzip
from hashlib import sha256
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import threading
import time

import baseline as b
import bench_journal
import bench_smoke as live
import benchmark as m
import equivalence as e
import fair_stats as stats
import lab
from lab import require
import podlab
import podrun
import reference as ref
import resources
import shards
import smoke

GIB = 1 << 30
ROLES = {"baseline": ("baseline",), "shards": shards.ROLES}
# blocks: every block holds each case of the workload once.
PROFILES = {"smoke": dict(orders=1000, rounds=6, warm=3, blocks=20, free=5 * GIB),
            "scaled": dict(orders=200000, rounds=4, warm=1, blocks=8, free=8 * GIB)}
NATIVE_REPEATS = 5


def arm_order(rounds):
    """Seeded AB/BA pairs: each arm goes first equally often."""
    require(rounds % 2 == 0, "Counterbalancing needs an even number of rounds")
    firsts = [sha256(f"{m.SEED}/s8/arm/{pair}".encode()).digest()[0] & 1 for pair in range(rounds // 2)]
    return [stats.ARMS if first ^ flip else stats.ARMS[::-1] for first in firsts for flip in (0, 1)]


def cell_order(round_id):
    """Seeded cell order, shared by both arms of a round."""
    cells = [(w, c) for w in stats.WORKLOADS for c in stats.CLIENTS]
    return sorted(cells, key=lambda x: sha256(f"{m.SEED}/s8/cell/{round_id}/{x[0]}/{x[1]}".encode()).digest())


def node(*args, **options):
    return [shutil.which("node"), *args], dict(cwd=b.HERE, env={}, **options)


def pin(runtime, role):
    """What the workers must find on every attestation, taken from a fresh verification."""
    sock = runtime.verified_socket(role)
    child, base = runtime._children[role], sock.parent.parent
    (device, inode), listener = runtime._listeners[role]
    return dict(role=role, pid=child.pid, parent=child.parent, start=child.start_ticks, base=str(base),
                argv=runtime.command(role, initialize=False), recordedPid=runtime._recorded_pid(child),
                socket=str(sock), device=device, inode=inode, listener=listener, uuid=str(runtime._uuids[role]),
                database=smoke.DATABASES[role], pool=GIB // len(runtime._children))


class Client:
    """One benchmark client process."""

    def __init__(self, arm, pins, cases):
        command, options = node("fair-worker.mjs")
        self.process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        stderr=subprocess.PIPE, **options)
        self.send(dict(arm=arm, pins=pins, inputs=[{k: c[k] for k in ("scenario", "contract", "input")} for c in cases]))

    def send(self, message):
        self.process.stdin.write((b.compact(message) + "\n").encode())
        self.process.stdin.flush()

    def receive(self, limit=300):
        timer = threading.Timer(limit, self.process.kill)
        timer.start()
        try:
            line = self.process.stdout.readline()
        finally:
            timer.cancel()
        if not line.endswith(b"\n"):
            detail = [x for x in self.process.stderr.read().decode(errors="replace").splitlines() if "Error: " in x]
            raise lab.Unsafe("Benchmark client failed: " + (detail or ["no reply"])[0].strip()[:160])
        return json.loads(line)

    def finish(self):
        self.send(dict(finish=True))
        require(self.receive() == {"finished": True} and self.process.wait(timeout=20) == 0, "Unclean client exit")

    def stop(self):
        if self.process.poll() is None:
            self.process.kill()
        self.process.wait()
        for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
            try:
                stream.close()
            except BrokenPipeError:
                pass


@contextmanager
def clients(runtime, arm, cases, count):
    pins = [pin(runtime, r) for r in ROLES[arm]]
    with ExitStack() as stack:
        group = []
        for _ in range(count):
            group.append(Client(arm, pins, cases))
            stack.callback(group[-1].stop)
        for client in group:
            require(client.receive() == {"ready": True}, "Client not ready")
        yield group
        for client in group:
            client.finish()


def verify_answers(arm, cases, answers):
    """Exact answers, denials, destinations and dispatch. Returns the accepted answer keys."""
    for item in answers.values():
        case, body = cases[item["index"]], json.loads(item["body"])
        denied = case["scenario"] in e.DENIALS
        require(body["denied"] is denied, "Unexpected access result for " + case["scenario"])
        require(body["result"] == case["answer"] and ref.digest(body["result"]) == case["answer_sha256"],
                "Answer mismatch for " + case["scenario"])
        if not denied:
            tenant = case["input"].get("tenantId")
            expected = [0] if arm == "baseline" else [int(tenant) % 2] if tenant else [0, 1]
            require({t["destination"] for t in body["trace"]} == set(expected), "Wrong route")
    return {key: item["index"] for key, item in answers.items()}


def run_batch(arm, cases, group, order):
    """Closed loop with a common start. Position modulo client count selects the client."""
    count = len(group)
    at = time.monotonic_ns() + 80_000_000
    for i, client in enumerate(group):
        client.send(dict(run=order[i::count], at=str(at)))
    for i, client in enumerate(group):
        require(client.receive() == {"done": len(order[i::count])}, "Incomplete client run")
    rows, cpu = [None] * len(order), 0
    for i, client in enumerate(group):
        client.send(dict(report=True))
    for i, client in enumerate(group):
        reply = client.receive()
        accepted = verify_answers(arm, cases, reply["answers"])
        cpu += reply["cpu_us"]
        require(len(reply["samples"]) == len(order[i::count]), "Missing samples")
        for j, sample in enumerate(reply["samples"]):
            require(sample[0] == order[i::count][j] == accepted[sample[-1]], "Unverified sample")
            require(sample[2] < m.LIMIT_NS, "Call exceeded the limit")
            rows[i + j * count] = [sample[0], int(sample[1]) - at, *sample[2:-1], i]
    return rows, cpu


def usage(runtime, roles):
    result = {}
    for role in roles:
        path = runtime.cgroup(role)
        cpu = dict(x.split() for x in (path / "cpu.stat").read_text().splitlines())
        memory = dict(x.split() for x in (path / "memory.stat").read_text().splitlines())
        result[role] = dict(cpu_us=int(cpu["usage_usec"]), throttled_us=int(cpu["throttled_usec"]),
                            memory_peak=int((path / "memory.peak").read_text()), memory_anon=int(memory["anon"]))
    return result


def populate(runtime, arm, orders, manifest):
    """Fresh schema and data, verified row by row against the generator."""
    began = time.monotonic()
    with ExitStack() as stack:
        if arm == "baseline":
            loaders = {"baseline": stack.enter_context(smoke.session(runtime, "baseline"))}
        if orders == 1000:  # the unchanged S3C loaders and pinned evidence
            if arm == "baseline":
                stored = b.load(runtime, loaders["baseline"])["stored"]
                require(stored == json.loads(b.SOURCE.with_name("s3c1.json").read_bytes())["stored"], "Data drift")
            else:
                loaders = shards.setup(runtime, stack)
                result = shards.transactions(runtime, loaders)
                prior = json.loads(b.SOURCE.with_name("s3c2.json").read_bytes())
                require(all(prior[k] == v for k, v in result.items()), "Shard drift")
            for client in loaders.values():
                b.exchange(client, "ANALYZE TABLE " + ",".join(b.BLOCKS) + ";")
        else:
            if arm == "baseline":
                smoke.select_fresh_database(loaders["baseline"], b.DATABASE)
                b.guard(runtime, loaders["baseline"])
                empty = " + ".join(f"EXISTS(SELECT 1 FROM `{t}`)" for t in b.BLOCKS)
                smoke.verify_metadata("\n".join(b.exchange(loaders["baseline"], b.DDL + smoke.METADATA.format(nonempty=empty))))
            else:
                loaders = shards.setup(runtime, stack)

            def load(role):
                command, options = node("fair-load.mjs", "--load")
                done = subprocess.run(command, input=json.dumps(dict(pin=pin(runtime, role), role=role, orders=orders)),
                                      capture_output=True, text=True, timeout=1200, **options)
                errors = [x for x in done.stderr.splitlines() if "Error: " in x]
                require(done.returncode == 0, "Load failed: " + (errors or ["no detail"])[0][:160])
                return json.loads(done.stdout)

            # The two shards load at the same time. Nothing is measured here.
            with ThreadPoolExecutor(len(loaders)) as pool:
                for role, stored in zip(loaders, pool.map(load, loaders)):
                    require(stored == manifest[role], "Stored rows differ on " + role)
    size = {r: sum(f.stat().st_blocks * 512 for f in (runtime._root / r / "data").rglob("*") if f.is_file())
            for r in ROLES[arm]}
    return dict(seconds=round(time.monotonic() - began, 1), datadir_bytes=size)


def native(cases, client):
    """Single-server SQL for global cases, to price the decomposed statements shards need."""
    output = {}
    for case in cases:
        if "tenantId" in case["input"]:
            continue
        times = []
        for _ in range(NATIVE_REPEATS):
            spent = []

            def select(key, *values):
                sql, fields = ref.CATALOG[key]
                client.send(dict(query=dict(sql=sql, params=list(values))))
                reply = client.receive()
                spent.append(reply["server"])
                return [{k: ref.canonical(k, "NULL" if v is None else v) for k, v in zip(fields.split(), row, strict=True)}
                        for row in reply["rows"]]

            require(ref.answer(select, case["contract"], case["input"]) == case["answer"], "Native answer mismatch")
            times.append(sum(spent))
        output[case["scenario"]] = times
    return output


def run_arm(arm, round_id, profile, cases, manifest):
    """One fresh lab, all nine cells, then verified removal."""
    roles = ROLES[arm]
    require(not any(Path("/tmp").glob(lab.PREFIX + "*")), "Lab overlap")
    environment = live.environment()
    require(environment["disk_free"] >= profile["free"], "Insufficient disk headroom")
    local = ["tenantId" in c["input"] for c in cases]
    valid = [i for i, c in enumerate(cases) if c["scenario"] not in e.DENIALS]
    members = dict(mixed=valid, local=[i for i in valid if local[i]], **{"global": [i for i in valid if not local[i]]})
    cells, extra = [], {}
    with podlab.PodLab(shards_only=arm == "shards") as runtime:
        root = runtime._root
        with runtime.phase(roles):
            data = populate(runtime, arm, profile["orders"], manifest)
            if arm == "shards":
                smoke.distinct_shards(runtime)
            for workload, count in cell_order(round_id):
                with clients(runtime, arm, cases, count) as group:
                    # All 34 answers, including the three denials, before anything is timed.
                    run_batch(arm, cases, group, list(range(len(cases))))
                    if not extra:
                        group[0].send(dict(explain=True))
                        extra["plans"] = group[0].receive()
                        if arm == "baseline":
                            extra["native_server_ns"] = native(cases, group[0])
                    tag = f"s8-{workload}"
                    run_batch(arm, cases, group, m.schedule(members[workload], round_id, count, tag + "-warm", profile["warm"]))
                    order = m.schedule(members[workload], round_id, count, tag, profile["blocks"])
                    for role in roles:
                        runtime.verified_socket(role)
                    before = usage(runtime, roles)
                    rows, cpu = run_batch(arm, cases, group, order)
                    after = usage(runtime, roles)
                    for role in roles:
                        runtime.verified_socket(role)
                cells.append(dict(
                    workload=workload, clients=count, rows=rows, client_cpu_us=cpu, load_average=list(os.getloadavg()),
                    servers={r: dict(cpu_us=after[r]["cpu_us"] - before[r]["cpu_us"],
                                     throttled_us=after[r]["throttled_us"] - before[r]["throttled_us"],
                                     memory_peak=after[r]["memory_peak"], memory_anon=after[r]["memory_anon"])
                             for r in roles}))
            isolation = dict(runtime.proofs)
        require(runtime.exits == dict.fromkeys(roles, 0), "Unclean shutdown")
    require(not os.path.lexists(root), "Runtime remains")
    return dict(arm=arm, round=round_id, columns=list(stats.COLUMNS), cells=cells, data=data, environment=environment,
                isolation=isolation, **extra)


def prepare(profile):
    """Expected answers and row digests. Independent jobs, finished before any server starts."""
    if profile["orders"] == 1000:
        return live.evidence(), None
    command, options = node("fair-load.mjs", "--manifest", str(profile["orders"]))
    jobs = [subprocess.Popen([sys.executable, "-E", "-s", "-B", "fair_oracle.py", str(profile["orders"])],
                             cwd=b.HERE, stdout=subprocess.PIPE),
            subprocess.Popen(command, stdout=subprocess.PIPE, **options)]
    cases, manifest = [json.loads(job.communicate(timeout=600)[0]) for job in jobs]
    require(all(job.returncode == 0 for job in jobs), "Preparation failed")
    reconcile(manifest)
    return cases, manifest


def reconcile(manifest):
    """Two shards hold exactly the logical rows plus one extra copy of the shared tables."""
    for table, whole in manifest["baseline"].items():
        parts = [manifest[r].get(table, dict(rows=0, sum="0")) for r in shards.ROLES]
        if table in shards.SHARED:
            require(parts == [whole, whole], "Divergent shared copy")
        else:
            require(sum(p["rows"] for p in parts) == whole["rows"]
                    and sum(int(p["sum"], 16) for p in parts) % 2**256 == int(whole["sum"], 16), "Placement mismatch")


def summarize(records, cases):
    local = ["tenantId" in c["input"] for c in cases]
    cells = {(r["round"], r["arm"], c["workload"], c["clients"]): stats.cell(c["rows"], local)
             for r in records for c in r["cells"]}
    resources_used = [dict(round=r["round"], arm=r["arm"], **{k: v for k, v in c.items() if k != "rows"})
                      for r in records for c in r["cells"]]
    return stats.compare(cells), resources_used


def rounds(name, profile, cases, manifest, folder, policy, before):
    records, files = [], {}
    for round_id, order in enumerate(arm_order(profile["rounds"])):
        for position, arm in enumerate(order):
            began = time.monotonic()
            lab.RUNTIME_ENABLED = True
            try:
                record = run_arm(arm, round_id, profile, cases, manifest)
            finally:
                lab.RUNTIME_ENABLED = False
            after = policy.observe()
            unchanged = policy.complete(after) and not policy.blocked(policy.difference(before, after))
            record.update(position=position, unrelated_services_unchanged=unchanged)
            raw = gzip.compress((b.compact(record) + "\n").encode(), mtime=0)
            path = folder / f"round{round_id}-{position}-{arm}.json.gz"
            with path.open("xb") as stream:  # saved even when the next check fails
                stream.write(raw)
            files[path.name] = sha256(raw).hexdigest()
            require(unchanged and not any(Path("/tmp").glob(lab.PREFIX + "*")), "Unrelated service or cleanup changed")
            records.append(record)
            print(name, "round", round_id, arm, round(time.monotonic() - began), "s", flush=True)
    return records, files


def experiment(name):
    profile = PROFILES[name]
    podlab.preflight()
    shards.preflight_data()
    cases, manifest = prepare(profile)
    require(not any(Path("/tmp").glob(lab.PREFIX + "*")), "Residual lab")
    policy = podlab.PodJournal.__new__(podlab.PodJournal)  # inventory rules only
    before = policy.observe()
    require(policy.complete(before), "Unrelated services could not be inventoried")
    folder = bench_journal.ROOT / f"s8-{name}-{secrets.token_hex(6)}"
    folder.mkdir(mode=0o700)
    try:
        records, files = rounds(name, profile, cases, manifest, folder, policy, before)
    except BaseException as error:
        # Completed rounds stay for inspection, but this folder can never look successful.
        with (folder / "FAILED.json").open("x") as stream:
            json.dump(dict(status="FAILED", publishable=False, error=type(error).__name__), stream)
        raise
    comparison, used = summarize(records, cases)
    calls = Counter()
    for r in records:
        for c in r["cells"]:
            calls[r["arm"]] += len(c["rows"])
    live.evidence()
    podrun.publish(f"s8-{name}.json", dict(
        checkpoint="S8", profile=name, status="PASSED", image=podlab.IMAGE, mysql="8.0.46", seed=m.SEED,
        design=dict(profile), arm_order=arm_order(profile["rounds"]),
        cell_order=[cell_order(r) for r in range(profile["rounds"])],
        budgets={k: dict(cpus=c, memory_bytes=n) for k, (c, n) in podlab.BUDGET.items()},
        inherited_limits=resources.limits(), dataset=manifest or dict(profile="S3B smoke", logical=8785, physical=[4658, 4901]),
        cases=[dict(scenario=c["scenario"], contract=c["contract"], answer_sha256=c["answer_sha256"],
                    kind="local" if "tenantId" in c["input"] else "global") for c in cases],
        measured_calls=dict(calls), incorrect_calls=0, failed_calls=0, raw=folder.name, raw_sha256=files,
        data=[dict(round=r["round"], arm=r["arm"], **r["data"]) for r in records],
        native_server_ns=[r["native_server_ns"] for r in records if "native_server_ns" in r],
        resources=used, comparison=comparison))


if __name__ == "__main__":
    require(len(sys.argv) == 3 and sys.argv[1] == "--isolated-lab" and sys.argv[2] in PROFILES,
            "Use --isolated-lab with smoke or scaled")
    experiment(sys.argv[2])
