"""Entry point for the isolated container lab. Fixed experiments, no targets or SQL options."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import sys
import time

import bench_journal
import bench_smoke as live
import equivalence as e
import lab
from lab import require
import outage
import podlab
import reference as ref
import resources
import smoke

STATEMENTS = (b"SELECT SUM(COUNT_STAR),SUM(SUM_TIMER_WAIT) FROM performance_schema."
              b"events_statements_summary_global_by_event_name WHERE EVENT_NAME='statement/sql/execute_sql';\n")


def harness_cpu():
    """CPU ticks of this process and its live clients, excluding the servers."""
    parents, ticks = {}, {}
    for path in Path("/proc").iterdir():
        if path.name.isdecimal():
            try:
                fields = (path / "stat").read_text().rpartition(")")[2].split()
            except (FileNotFoundError, ProcessLookupError):
                continue
            parents[path.name], ticks[path.name] = fields[1], int(fields[11]) + int(fields[12])
    family = {str(os.getpid())}
    while more := {p for p, parent in parents.items() if parent in family} - family:
        family |= more
    return sum(ticks[p] for p in family) * 1_000_000 // os.sysconf("SC_CLK_TCK")


class Telemetry:
    """Counters read immediately before and after each measured batch."""

    def __init__(self):
        self.cells, self.proofs = [], {}

    @staticmethod
    def counters(runtime, workers):
        result = {}
        for role, client in workers[0].clients.items():
            path = runtime.cgroup(role)
            cpu = dict(line.split() for line in (path / "cpu.stat").read_text().splitlines())
            memory = dict(line.split() for line in (path / "memory.stat").read_text().splitlines())
            count, timer = smoke.probe(client, STATEMENTS).split("\t")
            result[role] = dict(cpu_us=int(cpu["usage_usec"]), throttled_us=int(cpu["throttled_usec"]),
                                executed=int(count), execute_ps=int(timer), memory_anon=int(memory["anon"]),
                                memory_current=int((path / "memory.current").read_text()),
                                memory_peak=int((path / "memory.peak").read_text()))
        return result

    @contextmanager
    def __call__(self, name, runtime, round_id, clients, workers):
        self.proofs[name] = dict(runtime.proofs)
        before, client_cpu, began = self.counters(runtime, workers), harness_cpu(), time.perf_counter_ns()
        yield
        elapsed, client_after, after = time.perf_counter_ns() - began, harness_cpu(), self.counters(runtime, workers)
        servers = {}
        for role, last in after.items():
            first = before[role]
            row = {k: last[k] - first[k] for k in ("cpu_us", "throttled_us", "executed")}
            row["mean_execute_us"] = (last["execute_ps"] - first["execute_ps"]) / 1e6 / max(1, row["executed"])
            servers[role] = dict(row, **{k: last[k] for k in ("memory_anon", "memory_current", "memory_peak")})
        self.cells.append(dict(phase=name, round=round_id, clients=clients, wall_ns=elapsed,
                               harness_cpu_us=client_after - client_cpu, servers=servers))


def publish(name, record):
    path = bench_journal.ROOT / name
    with path.open("x") as stream:  # never replaces earlier evidence
        json.dump(record, stream, indent=1, sort_keys=True)
        stream.write("\n")
    print("Wrote", path.name)


def guarded(experiment):
    """Same unrelated services before and after, enough headroom, no residual lab."""
    podlab.preflight()
    require(not any(Path("/tmp").glob(lab.PREFIX + "*")), "Residual lab")
    environment = live.environment()
    journal = podlab.PodJournal.__new__(podlab.PodJournal)  # policy only, no folder
    before = journal.observe()
    require(journal.complete(before), "Unrelated services could not be inventoried")
    lab.RUNTIME_ENABLED = True
    try:
        result = experiment()
    finally:
        lab.RUNTIME_ENABLED = False
    after = journal.observe()
    require(journal.complete(after) and not journal.blocked(journal.difference(before, after))
            and not any(Path("/tmp").glob(lab.PREFIX + "*")), "Unrelated service or cleanup changed")
    return dict(status="PASSED", image=podlab.IMAGE, mysql="8.0.46", environment=environment,
                inherited_limits=resources.limits(), protected_services=dict(
                    unchanged=True, containers=len(before["containers"]), processes=len(before["processes"]),
                    listeners=len(before["tcp"]), unverifiable=len(before["unverifiable"])), **result)


def equivalence():
    baseline = ref.run(podlab.PodLab, podlab.preflight)
    require(ref.digest(baseline["scenarios"]) == e.SCENARIOS, "Baseline differs from pinned reference")
    routed = e.run(podlab.PodLab, podlab.preflight)
    require(routed["passed"] == 34, "Incomplete equivalence")
    return dict(checkpoint="S7A", baseline_scenarios=len(baseline["scenarios"]),
                baseline_matches_pinned_reference=True, routed=routed)


def recovery():
    return dict(checkpoint="S7C", **outage.run(podlab.PodLab))


def benchmark():
    podlab.preflight()
    telemetry, journals = Telemetry(), []

    def journal():
        journals.append(podlab.PodJournal())
        return journals[-1]

    live.execute(podlab.preflight, journal, podlab.PodLab, telemetry)
    raw = json.loads((journals[0].folder / "PASSED.json").read_bytes())
    report = raw["report"]
    summary = {name: [dict(round=r["round"], clients=r["clients"], load_average=r["load_average"],
                           groups={k: v for k, v in r["groups"].items() if not k.startswith("scenario/")})
                      for r in phase["runs"]] for name, phase in report["phases"].items()}
    publish("s7b-summary.json", dict(
        checkpoint="S7B", status="PASSED", image=podlab.IMAGE, raw=journals[0].folder.name,
        budgets={k: dict(cpus=c, memory_bytes=n) for k, (c, n) in podlab.BUDGET.items()},
        inherited_limits=resources.limits(), isolation=telemetry.proofs, resources=telemetry.cells,
        environment={k: v["environment"] for k, v in report["phases"].items()}, cells=summary,
        shards_over_baseline=[dict(r, groups={k: v for k, v in r["groups"].items() if not k.startswith("scenario/")})
                              for r in report["shards_over_baseline"]]))


def main(args):
    if args == ["--isolated-lab", "equivalence"]:
        publish("s7a-equivalence.json", guarded(equivalence))
    elif args == ["--isolated-lab", "outage"]:
        publish("s7c-outage.json", guarded(recovery))
    elif args == ["--isolated-lab", "benchmark"]:
        benchmark()
    else:
        raise lab.Unsafe("Use --isolated-lab with equivalence, benchmark or outage")


if __name__ == "__main__":
    main(sys.argv[1:])
