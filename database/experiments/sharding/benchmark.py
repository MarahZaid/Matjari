"""Offline schedule and statistics. No database imports or launch paths."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from statistics import median
from threading import Barrier, Event
from time import perf_counter_ns

SEED = 20261229
CLIENTS = (1, 4, 8)
ROUNDS = 3
WARM = 5
REPEATS = 30
LIMIT_NS = 30_000_000_000
PROFILES = {"smoke": (1000, 4000), "large-disabled": (200000, 800000)}


def check(condition):
    if not condition:
        raise ValueError("Invalid or incomplete benchmark")


def schedule(indices, round_id, clients, stage, repeats):
    # Each block contains every successful case once. Stable across Python versions.
    return [i for block in range(repeats) for i in sorted(indices, key=lambda i:
            sha256(f"{SEED}/{round_id}/{clients}/{stage}/{block}/{i}".encode()).digest())]


def stats(samples, elapsed_ns):
    check(samples and elapsed_ns > 0)
    times = sorted(s["ns"] for s in samples if s["status"] == "ok")
    failures = Counter(s["status"] for s in samples if s["status"] != "ok")
    check(set(failures) <= {"error", "timeout", "mismatch"} and
          all(type(s["ns"]) is int and s["ns"] >= 0 for s in samples))
    return dict(attempts=len(samples), completed=len(times), errors=sum(failures.values()),
                timeouts=failures["timeout"], mismatches=failures["mismatch"],
                error_rate=sum(failures.values()) / len(samples),
                median_ns=median(times) if times else None,
                p95_ns=times[(95 * len(times) - 1) // 100] if times else None,
                completed_per_second=len(times) * 1e9 / elapsed_ns)


class InvalidRun(RuntimeError):
    def __init__(self, status):
        self.status = status
        super().__init__("Discard comparison: " + status)


def batch(workers, order, clock=perf_counter_ns):
    check(len(set(map(id, workers))) == len(workers) and len(order) >= len(workers) > 0)
    start = Barrier(len(workers), timeout=60)
    cancelled = Event()
    samples = [None] * len(order)

    def lane(slot, worker):
        start.wait()
        for pos in range(slot, len(order), len(workers)):
            if cancelled.is_set():
                return
            i = order[pos]
            begin = clock()
            try:
                reply = worker.execute(i)
                end = clock()
                if end - begin >= LIMIT_NS:
                    raise TimeoutError
                if not worker.validate(i, reply):
                    raise InvalidRun("mismatch")
            except TimeoutError as exc:
                cancelled.set()
                raise InvalidRun("timeout") from exc
            except InvalidRun:
                cancelled.set()
                raise
            except Exception as exc:
                cancelled.set()
                raise InvalidRun("error") from exc
            samples[pos] = dict(index=i, worker=slot, start_ns=begin, ns=end-begin, status="ok")

    with ThreadPoolExecutor(max_workers=len(workers)) as pool:
        jobs = [pool.submit(lane, j, worker) for j, worker in enumerate(workers)]
        for job in jobs:
            job.result()
    origin = min(s["start_ns"] for s in samples)
    for sample in samples:
        sample["start_ns"] -= origin
    return samples


def summarize(samples, cases, order, clients):
    check([s["index"] for s in samples] == order and
          all(s["status"] == "ok" and s["worker"] == j % clients and
              0 < s["ns"] < LIMIT_NS and s["start_ns"] >= 0 for j, s in enumerate(samples)))
    elapsed = max(s["start_ns"] + s["ns"] for s in samples)
    groups = {"all": samples}
    for s in samples:
        case = cases[s["index"]]
        for key in ("contract/" + case["contract"], "scenario/" + case["scenario"], "local" if "tenantId" in case["input"] else "global"):
            groups.setdefault(key, []).append(s)
    return dict(elapsed_ns=elapsed, samples=samples,
                groups={k: stats(v, elapsed) for k, v in groups.items()})


def comparison(phases, cases, indices):
    check(list(phases) == ["baseline", "shards"])
    ratios = []
    for data in phases.values():
        check(data["cleanup"] is True and data["correct"] is True and data["plans"] and
              len(data["runs"]) == ROUNDS * len(CLIENTS))
        for n, run in enumerate(data["runs"]):
            r, c = divmod(n, len(CLIENTS))
            check((run["round"], run["clients"]) == (r, CLIENTS[c]))
            order = schedule(indices, r, CLIENTS[c], "measure", REPEATS)
            run.update(summarize(run["samples"], cases, order, CLIENTS[c]))
    for a, b in zip(*(p["runs"] for p in phases.values()), strict=True):
        ratios.append(dict(round=a["round"], clients=a["clients"], groups={
            k: {m: b["groups"][k][m] / row[m] for m in
                ("median_ns", "p95_ns", "completed_per_second")} for k, row in a["groups"].items()}))
    return ratios


def sequential(phase):
    result = {}
    for name in ("baseline", "shards"):
        data = phase(name)
        check(data["cleanup"] is True and data["correct"] is True)
        result[name] = data
    return result


def encode(report):
    return json.dumps(report, allow_nan=False, sort_keys=True, separators=(",", ":"))


# Closed report schema. Reject accidental raw rows, SQL, socket paths or credentials
# added as fields in any nested object. Lists contain one item schema.
NUMBER = (int, float)
METRICS = dict(median_ns=NUMBER, p95_ns=int, completed_per_second=NUMBER)
SUMMARY = dict(METRICS, attempts=int, completed=int, errors=int, mismatches=int,
               timeouts=int, error_rate=NUMBER)
SAMPLE = dict(index=int, worker=int, start_ns=int, ns=int, status=str)
PLAN = dict(role=str, scenario=str, table=str, access=str, index=str, estimated_rows=str)
HOST = dict(cpu_affinity_count=int, cpu_limit=(type(None), float), cpu_model=str,
            available_bytes=int, disk_free=int, disk_total=int, rotational_hint=str,
            filesystem=str, load_average=[float], python=str, mysql=str)
RUN = dict(round=int, clients=int, samples=[SAMPLE], mysql_clients=int, processes=int,
           load_average=[float], elapsed_ns=int, groups={"*": SUMMARY})
PHASE = dict(cleanup=bool, correct=bool, runs=[RUN], plans=[PLAN], environment=HOST,
             servers=int, pool_bytes_each=int)
REPORT = dict(version=int, profile=str, seed=int, warmups=int, measured=int,
              dataset=dict(logical=int, physical=[int], orders=int, events=int,
                           manifest_sha256=str, schema_sha256=str),
              scenarios=[str], reference=str, equivalence=str,
              phases=dict(baseline=PHASE, shards=PHASE),
              shards_over_baseline=[dict(round=int, clients=int, groups={"*": dict(METRICS, p95_ns=NUMBER)})])


def validate_shape(value, schema):
    if isinstance(schema, dict):
        check(type(value) is dict)
        if "*" in schema:
            check(bool(value))
            for item in value.values():
                validate_shape(item, schema["*"])
        else:
            check(value.keys() == schema.keys())
            for key, child in schema.items():
                validate_shape(value[key], child)
    elif isinstance(schema, list):
        check(type(value) is list and bool(value))
        for item in value:
            validate_shape(item, schema[0])
    else:
        check(type(value) in (schema if isinstance(schema, tuple) else (schema,)))


def render(**fields):
    validate_shape(fields, REPORT)
    return encode(fields)
