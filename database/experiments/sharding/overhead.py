"""S8 diagnosis of S7. Times the unchanged S7 workers from outside, one part at a time.

Wrappers record exclusive wall time per thread, so nested calls are never counted twice.
The only variant replaces the runner's unbuffered pipe reads with buffered ones, in memory,
to price that single implementation detail. The S7 sources and evidence are not modified.
"""
from collections import Counter, defaultdict
from contextlib import ExitStack
import json
import os
import select
from statistics import mean, median
import sys
import threading
from time import perf_counter_ns

import baseline as b
import bench_smoke as live
import benchmark as m
import equivalence as e
import lab
from lab import require
import podlab
import podrun
import shards
import smoke

BLOCKS = 6
CLIENTS = (1, 8)


class Meter:
    def __init__(self):
        self.local, self.lock = threading.local(), threading.Lock()
        self.reset()

    def reset(self):
        self.time, self.count = Counter(), Counter()

    def wrap(self, name, function):
        def timed(*args, **options):
            stack = getattr(self.local, "stack", None)
            if stack is None:
                stack = self.local.stack = []
            stack.append(0)
            began = perf_counter_ns()
            try:
                return function(*args, **options)
            finally:
                spent = perf_counter_ns() - began
                inner = stack.pop()
                if stack:
                    stack[-1] += spent
                with self.lock:
                    self.time[name] += spent - inner
                    self.count[name] += 1
        return timed


def buffered_receive(self):
    # A global read sends two requests at once, so look in the buffer before waiting.
    held = self.__dict__.setdefault("held", bytearray())
    while (end := held.find(b"\n")) < 0:
        if not select.select([self.node.stdout], [], [], 20)[0]:
            raise TimeoutError
        chunk = os.read(self.node.stdout.fileno(), 1 << 16)
        require(chunk and len(held) < 1 << 20, "Truncated reply")
        held += chunk
    line = bytes(held[:end])
    del held[:end + 1]
    return json.loads(line)


TARGETS = (("kernel_identity_scan", lab.Lab, "verified_socket"), ("identity_sql", smoke, "probe"),
           ("business_sql_round_trip", b, "exchange"), ("bridge_receive_and_node", live.Worker, "receive"),
           ("bridge_send", live.Worker, "send"), ("rest_of_controller", live.Worker, "execute"))


def measure(runtime, name, roles, inputs, indices, variant):
    originals = {(owner, attr): getattr(owner, attr) for _, owner, attr in TARGETS}
    meter, cells = Meter(), []
    if variant == "buffered-pipe":
        live.Worker.receive = buffered_receive
    try:
        for label, owner, attr in TARGETS:
            setattr(owner, attr, meter.wrap(label, getattr(owner, attr)))
        for count in CLIENTS:
            with ExitStack() as stack:
                identities = set()
                workers = [live.Worker(stack, runtime, roles, inputs, identities) for _ in range(count)]
                m.batch(workers, m.schedule(indices, 0, count, "warm", 1))
                order = m.schedule(indices, 0, count, "measure", BLOCKS)
                before = podrun.Telemetry.counters(runtime, workers)
                meter.reset()
                samples = m.batch(workers, order)
                spent, calls = dict(meter.time), dict(meter.count)
                after = podrun.Telemetry.counters(runtime, workers)
                for worker in workers:
                    require(not getattr(worker, "held", b""), "Unread bridge reply")
                    worker.finish()
            total = sum(s["ns"] for s in samples)
            by_case = defaultdict(list)
            for s in samples:
                by_case[inputs[0][s["index"]]["scenario"]].append(s["ns"])
            cells.append(dict(
                arm=name, variant=variant, clients=count, calls=len(samples),
                mean_call_ns=total / len(samples), median_call_ns=median(s["ns"] for s in samples),
                mean_part_ns={k: spent.get(k, 0) / len(samples) for k, _, _ in TARGETS},
                unattributed_share=1 - sum(spent.values()) / total,
                operations_per_call={k: v / len(samples) for k, v in calls.items()},
                server_execution_ns=sum(after[r]["execute_ps"] - before[r]["execute_ps"] for r in roles) / 1000 / len(samples),
                server_statements=sum(after[r]["executed"] - before[r]["executed"] for r in roles),
                daily_year_mean_ns=mean(by_case["daily-year"])))
    finally:
        for (owner, attr), original in originals.items():
            setattr(owner, attr, original)
    return cells


def pipe_microbenchmark(size=120000):
    """The same line read from a real pipe with and without a buffer."""
    result = {}
    for name, buffering in (("unbuffered", 0), ("buffered", -1)):
        times = []
        for _ in range(5):
            r, w = os.pipe()
            writer = threading.Thread(target=lambda fd=w: (os.write(fd, b"x" * size + b"\n"), os.close(fd)))
            with open(r, "rb", buffering=buffering) as stream:
                writer.start()
                began = perf_counter_ns()
                line = stream.readline(1 << 20)
                times.append(perf_counter_ns() - began)
                writer.join()
            require(len(line) == size + 1, "Short pipe read")
        result[name + "_ns"] = median(times)
    return dict(line_bytes=size, **result)


def expected_operations(cases, plans, indices):
    """Checks required by the S7 source code for one block of 31 calls."""
    row = Counter()
    for i in indices:
        n, d = len(plans[i]["statements"]), len(plans[i]["shards"])
        row["baseline_statements"] += n
        row["baseline_attestations"] += n                # ReferenceSession.select: one guard
        row["baseline_identity_sql"] += 2 * n            # b.guard: two probes
        row["shards_statements"] += n * d
        row["shards_attestations"] += d * (4 * n + 1)    # createReader 2n+1, Session.execute 2n
        row["shards_identity_sql"] += 3 * d * (4 * n + 1)  # shards.guard two probes, Session.verify one
    return dict(row)


def run():
    cases = live.evidence()
    inputs = e.inputs()
    shards.preflight_data()
    indices = [i for i, c in enumerate(cases) if c["scenario"] not in e.DENIALS]
    cells = []
    for name in ("baseline", "shards"):
        roles = live.BASE if name == "baseline" else e.ROLES
        with podlab.PodLab(shards_only=name == "shards") as runtime, runtime.phase(roles):
            with ExitStack() as loading:
                if name == "baseline":
                    b.load(runtime, loading.enter_context(smoke.session(runtime, "baseline")))
                else:
                    shards.transactions(runtime, shards.setup(runtime, loading))
            for variant in ("original",) if name == "baseline" else ("original", "buffered-pipe"):
                cells += measure(runtime, name, roles, inputs, indices, variant)
    return dict(checkpoint="S8 overhead", subject="unchanged S7 workers", blocks=BLOCKS, cells=cells,
                per_block_from_source=expected_operations(cases, inputs[2], indices),
                pipe=pipe_microbenchmark())


if __name__ == "__main__":
    require(sys.argv[1:] == ["--isolated-lab"], "Use --isolated-lab")
    podrun.publish("s8-overhead.json", podrun.guarded(run))
