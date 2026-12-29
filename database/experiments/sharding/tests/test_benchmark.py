"""Synthetic timestamps and fake requests only. No fixtures or real timers."""
import json
from threading import Barrier
import unittest
from unittest.mock import Mock, patch

import benchmark as m
import bench_smoke as live


class Fake:
    def __init__(self, sync=None):
        self.sync = sync

    def execute(self, i):
        if self.sync:
            self.sync.wait(timeout=5)
        return i

    def validate(self, i, result):
        return result == i


def sample(i, j, clients, scale=1):
    return dict(index=i, worker=j % clients, ns=scale*10,
                start_ns=scale*10*(j//clients), status="ok")


class Benchmark(unittest.TestCase):
    def test_stats(self):
        vals = [dict(ns=i, status="ok") for i in range(1, 21)]
        result = m.stats(vals, 2_000_000_000)
        self.assertEqual((result["median_ns"], result["p95_ns"], result["completed_per_second"]),
                         (10.5, 19, 10))
        self.assertEqual(m.stats(vals[:3], 100)["p95_ns"], 3)
        with self.assertRaises(ValueError):
            m.stats([], 1)

    def test_failure_metrics(self):
        vals = [dict(ns=10, status=s) for s in ("ok", "timeout", "mismatch", "error")]
        row = m.stats(vals, 1_000_000_000)
        self.assertEqual((row["completed"], row["error_rate"], row["timeouts"], row["mismatches"]),
                         (1, .75, 1, 1))
        self.assertIsNone(m.stats(vals[1:], 50)["median_ns"])

    def test_overlap(self):
        barrier = Barrier(4)
        values = iter([0]*4 + [100]*4)
        samples = m.batch([Fake(barrier) for _ in range(4)], list(range(4)), lambda: next(values))
        self.assertEqual([s["worker"] for s in samples], list(range(4)))
        self.assertEqual([s["ns"] for s in samples], [100]*4)
        with self.assertRaises(ValueError):
            m.batch([Fake()]*2, [0, 1], lambda: 0)

    def test_timeout_error_and_mismatch(self):
        for status in ("timeout", "mismatch", "error"):
            worker = Fake()
            if status == "error":
                worker.execute = lambda i: 1/0
            if status == "mismatch":
                worker.validate = lambda *args: False
            clock = iter([0, m.LIMIT_NS if status == "timeout" else 1])
            with self.assertRaises(m.InvalidRun) as caught:
                m.batch([worker], [0, 1], lambda: next(clock))
            self.assertEqual(caught.exception.status, status)

    def test_barrier(self):
        calls = []
        def run(name):
            calls.append(name)
            return dict(cleanup=False, correct=True)
        with self.assertRaises(ValueError):
            m.sequential(run)
        self.assertEqual(calls, ["baseline"])
        phases = m.sequential(lambda name: dict(cleanup=True, correct=True))
        self.assertEqual(list(phases), ["baseline", "shards"])

    def test_schedule_and_pins(self):
        cases = live.evidence()
        ids = [i for i,c in enumerate(cases) if c["scenario"] not in live.e.DENIALS]
        order = m.schedule(ids, 0, 8, "measure", 30)
        self.assertEqual(len(order), 930)
        self.assertEqual(set(m.Counter(order).values()), {30})
        self.assertEqual(order, m.schedule(ids, 0, 8, "measure", 30))
        self.assertNotEqual(order, m.schedule(ids, 1, 8, "measure", 30))
        self.assertEqual(len({cases[i]["contract"] for i in ids}), 13)

    def test_report_and_rejection(self):
        cases = [dict(scenario="a", contract="one", input={"tenantId":"1"}),
                 dict(scenario="b", contract="two", input={})]
        phases = {}
        for scale, name in enumerate(("baseline", "shards"), 1):
            runs = []
            for r in range(3):
                for c in m.CLIENTS:
                    order = m.schedule([0, 1], r, c, "measure", 30)
                    runs.append(dict(round=r, clients=c, samples=[
                        sample(i, j, c, scale) for j, i in enumerate(order)]))
            phases[name] = dict(runs=runs, cleanup=True, correct=True, plans=[{}])
        result = m.comparison(phases, cases, [0, 1])
        groups = json.loads(m.encode(result))[0]["groups"]
        self.assertEqual(groups["all"]["median_ns"], 2)
        self.assertEqual(groups["global"]["completed_per_second"], .5)
        self.assertEqual(groups["local"]["p95_ns"], 2)
        runs[-1]["samples"].pop()
        with self.assertRaises(ValueError):
            m.comparison(phases, cases, [0, 1])
        with self.assertRaises(ValueError):
            m.encode({"x": float("nan")})

    def test_disabled_profiles(self):
        for arg in ("--large", "--baseline", "--shards", "--smoke"):
            with patch("sys.argv", ["bench_smoke.py", arg]), self.assertRaises(live.lab.Unsafe):
                live.main()
        self.assertFalse(live.lab.RUNTIME_ENABLED)

    def budget_fixture(self, *, cpus=2, free=5 * live.GIB, **overrides):
        # Only fixture paths are readable. Unexpected probes fail the test.
        files = {
            "/proc/meminfo": "MemAvailable: 8388608 kB",
            "/proc/cpuinfo": "model name: fixture",
            "/proc/self/cgroup": "0::/fixture",
            "/proc/self/mountinfo": "1 0 0:1 / /sys/fs/cgroup rw - cgroup2 cgroup2 rw",
            "/sys/fs/cgroup/cgroup.subtree_control": "cpu memory",
            "/sys/fs/cgroup/fixture/cgroup.controllers": "cpu memory",
            "/sys/fs/cgroup/fixture/memory.max": "max",
            "/sys/fs/cgroup/fixture/memory.high": "max",
            "/sys/fs/cgroup/fixture/cpu.max": "max 100000",
        }
        files.update({"/sys/fs/cgroup/fixture/" + key.replace("_", "."): value
                      for key, value in overrides.items()})

        def read(path):
            value = files[str(path)]
            if isinstance(value, Exception):
                raise value
            return value

        with (patch.object(live.Path, "read_text", autospec=True, side_effect=read),
              patch.object(live.Path, "resolve", autospec=True, side_effect=lambda p: p),
              patch.object(live.Path, "is_file", return_value=False),
              patch.object(live.resources.os.path, "lexists", return_value=False),
              patch.object(live, "os") as host,
              patch.object(live.shutil, "disk_usage", return_value=Mock(free=free, total=16 * live.GIB)),
              patch.object(live.subprocess, "check_output", return_value="fixturefs"),
              patch.object(live.platform, "machine", return_value="fixture")):
            host.sched_getaffinity.return_value = set(range(cpus))
            host.stat.return_value.st_dev = 1
            host.major.return_value, host.minor.return_value = 0, 1
            host.getloadavg.return_value = (0.0, 0.0, 0.0)
            return live.environment()

    def test_budget(self):
        for limits in (dict(cpus=1), dict(cpu_max="199999 100000"),
                       dict(free=5 * live.GIB - 1),
                       dict(memory_max=str(6 * live.GIB), memory_current=str(2 * live.GIB + 1))):
            with self.subTest(limits=limits), self.assertRaisesRegex(live.lab.Unsafe, "Insufficient smoke headroom"):
                self.budget_fixture(**limits)

    def test_budget_finite_and_unlimited(self):
        unlimited = self.budget_fixture()  # memory.current deliberately absent
        self.assertEqual(unlimited["available_bytes"], 8 * live.GIB)
        self.assertIsNone(unlimited["cpu_limit"])
        for cap, expected in ((6, 4), (12, 8)):
            with self.subTest(cap=cap):
                result = self.budget_fixture(memory_max=str(cap * live.GIB),
                                             memory_current=str(2 * live.GIB), cpu_max="200000 100000")
                self.assertEqual(result["available_bytes"], expected * live.GIB)
                self.assertEqual(result["cpu_limit"], 2)

    def test_budget_unverifiable_cgroup(self):
        for field in ("memory_max", "memory_current", "cpu_max"):
            for error in (FileNotFoundError, PermissionError, ValueError):
                limits = dict(memory_max=str(6 * live.GIB), memory_current="0")
                limits[field] = "invalid" if error is ValueError else error()
                with self.subTest(field=field, error=error), self.assertRaises(live.lab.Unsafe):
                    self.budget_fixture(**limits)

    def test_persistent_reader_with_fake_restricted_sessions(self):
        from contextlib import ExitStack
        import subprocess
        import shutil
        class Session:
            def __init__(self, shard):
                self.role = live.e.ROLES[shard]
                self.shard = shard

            def verify(self):
                return dict(verified=True, transport="private-unix", shard=self.shard,
                            database=live.shards.DB[self.role], identity=self.role)

            def execute(self, statement, allowed):
                live.e.prepare(statement, allowed)
                return dict(complete=True, shard=self.shard, identity=self.role,
                            key=statement["key"], rowCount=0, rows=[])

            def finish(self):
                pass

        cases = [c for c in live.evidence() if c["scenario"] in ("foreign-store", "empty-revenue")]
        payload = (json.dumps([{k:c[k] for k in ("scenario","contract","input")} for c in cases])+"\n").encode()
        cmd = [shutil.which("node"), "live-reader.mjs"]
        plans = json.loads(subprocess.check_output(cmd+["--plans"], cwd=live.b.HERE, input=payload, timeout=10))
        worker = live.Worker.__new__(live.Worker)
        worker.sessions = [Session(0), Session(1)]
        worker.serial, worker.cases, worker.catalog = 0, cases, plans
        with ExitStack() as stack:
            worker.node = stack.enter_context(subprocess.Popen(cmd+["--bench"], cwd=live.b.HERE,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0))
            stack.callback(worker.stop)
            worker.send(payload)
            self.assertEqual(worker.receive(), {"ready":True})
            for i in (0,1,0):
                self.assertTrue(worker.validate(i, worker.execute(i)))
            worker.finish()

    def test_closed_output_schema(self):
        row = sample(0, 0, 1)
        m.validate_shape(row, m.SAMPLE)
        m.validate_shape(m.stats([row], 10), m.SUMMARY)
        with self.assertRaises(ValueError):
            m.validate_shape(dict(row, socket="hidden"), m.SAMPLE)
        with self.assertRaises(ValueError):
            m.render(profile="smoke")

    def test_explain_projection(self):
        import subprocess
        import shutil
        cases = [c for c in live.evidence() if c["scenario"] in ("odd-first", "orderCounts-year")]
        payload = json.dumps([{k:c[k] for k in ("scenario","contract","input")} for c in cases]).encode()
        catalog = json.loads(subprocess.check_output([shutil.which("node"), "live-reader.mjs", "--plans"],
                             cwd=live.b.HERE, input=payload+b"\n", timeout=10))
        with patch("baseline.exchange", return_value=["1\tSIMPLE\to\tNULL\trange\tNULL\tix\t4\tNULL\t5\t100\tNULL"]) as sql:
            for role, count in zip(("baseline","shard0","shard1"), (2,1,2)):
                result = live.plans(None, role, cases, catalog)
                self.assertEqual(len(result), count)
                m.validate_shape(result, [m.PLAN])
            for call in sql.call_args_list:
                self.assertIn(b"EXPLAIN FORMAT=TRADITIONAL SELECT ".hex(), call.args[1])

    def test_full_report_with_synthetic_samples(self):
        import io
        from contextlib import redirect_stdout
        cases = live.evidence()
        host = dict(cpu_affinity_count=4, cpu_limit=None, cpu_model="test", available_bytes=10,
                    disk_free=10, disk_total=20, rotational_hint="unknown", filesystem="fake",
                    load_average=[0.0]*3, python="test", mysql="test")

        import tempfile
        import bench_journal as journal
        from pathlib import Path
        temp = tempfile.TemporaryDirectory(dir=journal.ROOT)
        self.addCleanup(temp.cleanup)
        empty = dict(processes={}, tcp={}, unix={}, ambiguous=[], nodes={}, visibility="verified-empty",
                     scope={k:journal.host.token(k) for k in ("pid","net","mnt")})

        def fake_phase(name, inputs, ids, log):
            runs = []
            servers = 1 if name == "baseline" else 2
            for r in range(m.ROUNDS):
                for c in m.CLIENTS:
                    order = m.schedule(ids, r, c, "measure", m.REPEATS)
                    runs.append(dict(round=r, clients=c, mysql_clients=c*servers,
                                     processes=c+2 if servers == 1 else 3*c+3,
                                     load_average=[0.0]*3, samples=[
                        sample(i, j, c) for j, i in enumerate(order)]))
            plan = dict(role=name, scenario="odd-first", table="o", access="range",
                        index="ix", estimated_rows="2")
            for end in (3, 6, 9):
                log.checkpoint(name, runs[:end], [plan], host)
            return dict(cleanup=True, correct=True, plans=[plan], runs=runs, environment=host,
                        servers=servers, pool_bytes_each=live.GIB//servers)

        output = io.StringIO()
        with patch.object(journal, "ROOT", Path(temp.name)), \
                patch.object(journal.host, "inventory", return_value=empty) as scan, \
                patch("sys.argv", ["bench_smoke.py", "--approved-s5b-smoke"]), \
                patch.object(live.e, "inputs", return_value=(cases, None, None)), \
                patch.object(live.shards, "preflight_data"), patch.object(live.smoke, "preflight"), \
                patch.object(live, "phase", fake_phase), patch.object(live.lab, "Lab", side_effect=AssertionError), \
                patch.object(live.Path, "glob", return_value=iter(())), \
                patch("subprocess.Popen", side_effect=AssertionError), redirect_stdout(output):
            live.main()
            scan.side_effect = [empty]*3 + [dict(empty, processes={"extra":None})]
            with self.assertRaises(live.lab.Unsafe):
                live.main()
        folders = list(Path(temp.name).iterdir())
        self.assertEqual(len(folders), 2)
        passed = [d for d in folders if (d/"PASSED.json").exists()]
        self.assertEqual(len(passed), 1)
        failed = next(d for d in folders if d not in passed)
        records = [json.loads(f.read_text()) for f in sorted(failed.iterdir())]
        self.assertTrue(all(r["status"]=="INVALID" and r["comparison"] is None for r in records))
        self.assertEqual(sum("runs" in r for r in records), 6)
        self.assertEqual(records[-1]["delta"]["processes"]["appeared"], ["extra"])
        self.assertEqual(json.loads((passed[0]/"PASSED.json").read_text())["report"], json.loads(output.getvalue()))
        report = json.loads(output.getvalue())
        self.assertEqual(len(report["shards_over_baseline"]), 9)
        for phase in report["phases"].values():
            self.assertEqual(sum(r["groups"]["all"]["completed"] for r in phase["runs"]), 8370)
        self.assertFalse(live.lab.RUNTIME_ENABLED)
