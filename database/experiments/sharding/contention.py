"""S8 diagnosis: why one scaled server burns extra CPU with eight clients.

One disposable baseline, the same local workload, one server variable changed at a time.
Diagnostic only. The published S8 comparison always uses the default settings.
"""
import sys

import baseline as b
import fair
import fair_stats as stats
import benchmark as m
from lab import require
import podlab
import podrun
import smoke

DEFAULT = {"innodb_adaptive_hash_index": "ON", "innodb_sync_spin_loops": "30"}
VARIANTS = {"default": {}, "no-adaptive-hash": {"innodb_adaptive_hash_index": "OFF"},
            "no-spin": {"innodb_sync_spin_loops": "0"}}
SEQUENCE = ("default", "no-adaptive-hash", "no-spin", "no-spin", "no-adaptive-hash", "default")


def run():
    profile = fair.PROFILES["scaled"]
    cases, manifest = fair.prepare(profile)
    members = [i for i, c in enumerate(cases) if "tenantId" in c["input"] and c["scenario"] not in fair.e.DENIALS]
    cells = []
    with podlab.PodLab() as runtime, runtime.phase(("baseline",)):
        fair.populate(runtime, "baseline", profile["orders"], manifest)

        def cell(variant, count):
            settings = dict(DEFAULT, **VARIANTS[variant])
            with smoke.session(runtime, "baseline") as control:
                b.exchange(control, "".join(f"SET GLOBAL {k}={v};\n" for k, v in settings.items()))
                seen = b.exchange(control, "SELECT @@innodb_adaptive_hash_index,@@innodb_sync_spin_loops;")
                require(seen == ["%d\t%s" % (settings["innodb_adaptive_hash_index"] == "ON",
                                              settings["innodb_sync_spin_loops"])], "Setting not applied")
            with fair.clients(runtime, "baseline", cases, count) as group:
                fair.run_batch("baseline", cases, group, m.schedule(members, 0, count, "contention-warm", 1))
                before = fair.usage(runtime, ("baseline",))["baseline"]
                rows, _ = fair.run_batch("baseline", cases, group, m.schedule(members, 0, count, "contention", profile["blocks"]))
                after = fair.usage(runtime, ("baseline",))["baseline"]
            result = stats.cell(rows, [True] * len(cases))
            cells.append(dict(variant=variant, clients=count, calls=len(rows), calls_per_second=result["calls_per_second"],
                              mean_net_ns=result["groups"]["all"]["net"]["mean_ns"],
                              server_cpu_us=after["cpu_us"] - before["cpu_us"],
                              throttled_us=after["throttled_us"] - before["throttled_us"]))

        for variant in VARIANTS:
            cell(variant, 1)
        for variant in SEQUENCE:
            cell(variant, 8)
    return dict(checkpoint="S8 contention", workload="local", orders=profile["orders"], cells=cells)


if __name__ == "__main__":
    require(sys.argv[1:] == ["--isolated-lab"], "Use --isolated-lab")
    podrun.publish("s8-contention.json", podrun.guarded(run))
