"""Offline checks of the S8 design, statistics and answer gate. No servers are started."""
import copy
import os
from types import SimpleNamespace
import unittest

import bench_smoke as live
import fair
import fair_oracle
import fair_stats as stats
import lab
import overhead
import podlab
import reference as ref


def row(case=0, start=0, total=100, route=1, kernel=20, session=30, database=40, validate=2, merge=3,
        server=(25, 35), client=0):
    return [case, start, total, route, kernel, session, database, validate, merge, list(server), [1, 1], 4, client]


class Design(unittest.TestCase):
    def test_each_arm_runs_first_equally_often(self):
        for profile in fair.PROFILES.values():
            orders = fair.arm_order(profile["rounds"])
            self.assertGreaterEqual(len(orders), 3)
            self.assertEqual(sum(o[0] == "baseline" for o in orders) * 2, len(orders))
            self.assertTrue(all(sorted(o) == ["baseline", "shards"] for o in orders))
        with self.assertRaises(lab.Unsafe):
            fair.arm_order(3)

    def test_cells_cover_every_combination_in_varied_order(self):
        orders = [fair.cell_order(r) for r in range(6)]
        for order in orders:
            self.assertEqual(sorted(order), sorted((w, c) for w in stats.WORKLOADS for c in (1, 4, 8)))
        self.assertGreater(len(set(map(tuple, orders))), 1)

    def test_equal_total_budgets(self):
        whole, parts = podlab.BUDGET["baseline"], [podlab.BUDGET[r] for r in fair.ROLES["shards"]]
        self.assertEqual(whole, tuple(map(sum, zip(*parts))))

    def test_oracle_matches_every_pinned_answer(self):
        built, pinned = fair_oracle.build(1000), live.evidence()
        self.assertEqual([(c["input"], c["answer_sha256"]) for c in built],
                         [(c["input"], c["answer_sha256"]) for c in pinned])

    def test_reconcile_rejects_lost_duplicated_or_divergent_rows(self):
        whole = {"orders": dict(rows=3, sum="6"), "users": dict(rows=1, sum="9")}
        good = dict(baseline=whole, shard0={"orders": dict(rows=1, sum="2"), "users": whole["users"]},
                    shard1={"orders": dict(rows=2, sum="4"), "users": whole["users"]})
        fair.reconcile(good)
        for role, table, change in (("shard0", "orders", dict(rows=0, sum="2")), ("shard1", "orders", dict(rows=2, sum="5")),
                                    ("shard1", "users", dict(rows=1, sum="8"))):
            bad = copy.deepcopy(good)
            bad[role][table] = change
            with self.assertRaises(lab.Unsafe):
                fair.reconcile(bad)


class Answers(unittest.TestCase):
    def setUp(self):
        self.cases = live.evidence()

    def item(self, index, **changes):
        case = self.cases[index]
        trace = [dict(destination=d, key="x", rows=1) for d in case["expected_shards"]]
        body = dict(dict(result=case["answer"], denied=case["scenario"] in live.e.DENIALS, trace=trace), **changes)
        return {"k": dict(index=index, body=ref.b.compact(body))}

    def test_accepts_only_exact_answers_from_the_right_servers(self):
        index = next(i for i, c in enumerate(self.cases) if c["scenario"] == "revenue-year")
        self.assertEqual(fair.verify_answers("shards", self.cases, self.item(index)), {"k": index})
        for changes in (dict(result=[]), dict(denied=True), dict(trace=[dict(destination=0, key="x", rows=1)])):
            with self.subTest(changes), self.assertRaises(lab.Unsafe):
                fair.verify_answers("shards", self.cases, self.item(index, **changes))

    def test_denials_are_required(self):
        index = next(i for i, c in enumerate(self.cases) if c["scenario"] == "foreign-order")
        fair.verify_answers("baseline", self.cases, self.item(index, trace=[]))
        with self.assertRaises(lab.Unsafe):
            fair.verify_answers("baseline", self.cases, self.item(index, denied=False, trace=[]))


class Statistics(unittest.TestCase):
    def test_nearest_rank(self):
        d = stats.distribution(range(1, 101))
        self.assertEqual((d["median_ns"], d["p95_ns"], d["p99_ns"]), (50.5, 95, 99))
        self.assertEqual(stats.distribution([7])["p99_ns"], 7)

    def test_components_are_exclusive_and_complete(self):
        c = stats.components(row())
        self.assertEqual((c["net"], c["verification"], c["server_slowest"], c["server_sum"], c["transport"], c["other"]),
                         (50, 50, 35, 60, 5, 4))
        self.assertEqual(c["kernel"] + c["session"] + c["server_slowest"] + c["transport"] + c["routing"]
                         + c["validation"] + c["merging"] + c["other"], c["total"])
        with self.assertRaises(ValueError):
            stats.components(row(total=50))

    def test_throughput_uses_the_common_window(self):
        rows = [row(start=0), row(case=1, start=50, total=150)]
        cell = stats.cell(rows, [True, False])
        self.assertEqual((cell["window_ns"], cell["calls_per_second"]), (200, 1e7))
        self.assertEqual(set(cell["groups"]), {"all", "local", "global"})
        self.assertEqual(set(stats.cell(rows[:1], [True])["groups"]), {"all"})

    def test_ratio_is_the_median_of_same_round_ratios(self):
        r = stats.paired([10, 20, 40], [20, 20, 60])
        self.assertEqual((r["per_round"], r["median"], r["low"], r["high"], r["rounds_above_one"]), ([2, 1, 1.5], 1.5, 1, 2, 2))

    def test_missing_cells_are_rejected(self):
        with self.assertRaises(ValueError):
            stats.compare({(0, "baseline", "mixed", 1): {}})


class Overhead(unittest.TestCase):
    def test_exclusive_time_excludes_nested_calls(self):
        ticks = iter([0, 10, 40, 100])
        original, overhead.perf_counter_ns = overhead.perf_counter_ns, lambda: next(ticks)
        try:
            meter = overhead.Meter()
            meter.wrap("outer", meter.wrap("inner", lambda: 1))()
        finally:
            overhead.perf_counter_ns = original
        self.assertEqual(meter.time, {"outer": 70, "inner": 30})

    def test_buffered_variant_returns_messages_that_arrived_together(self):
        r, w = os.pipe()
        os.write(w, b'{"id":1}\n{"id":2}\n{"i')
        with open(r, "rb", buffering=0) as stdout:
            worker = SimpleNamespace(node=SimpleNamespace(stdout=stdout))
            self.assertEqual([overhead.buffered_receive(worker)["id"] for _ in range(2)], [1, 2])
            os.write(w, b'd":3}\n')
            os.close(w)
            self.assertEqual(overhead.buffered_receive(worker), {"id": 3})
            with self.assertRaises(lab.Unsafe):
                overhead.buffered_receive(worker)

    def test_s7_check_counts_match_the_recorded_statement_counters(self):
        cases, _, plans = live.e.inputs()
        ids = [i for i, c in enumerate(cases) if c["scenario"] not in live.e.DENIALS]
        row = overhead.expected_operations(cases, plans, ids)
        self.assertEqual(row, dict(baseline_statements=52, baseline_attestations=52, baseline_identity_sql=104,
                                   shards_statements=66, shards_attestations=309, shards_identity_sql=927))
        cells = live.json.loads(live.b.SOURCE.with_name("s7b-summary.json").read_bytes())["resources"]
        for cell in cells:
            self.assertEqual(sum(s["executed"] for s in cell["servers"].values()), 30 * row[cell["phase"] + "_statements"])


if __name__ == "__main__":
    unittest.main()
