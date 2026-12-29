"""Offline integrity of the saved container lab evidence. No servers are started."""
from hashlib import sha256
import json
import re
import unittest

import bench_smoke as live
import benchmark as m

ROOT = live.b.SOURCE.parent


def load(name):
    return json.loads((ROOT / name).read_bytes())


class Evidence(unittest.TestCase):
    def test_benchmark_chain_and_recomputed_statistics(self):
        summary = load("s7b-summary.json")
        folder = ROOT / summary["raw"]
        final = json.loads((folder / "PASSED.json").read_bytes())
        self.assertTrue(final["publishable"])
        for i, digest in enumerate(final["checkpoint_sha256"]):
            self.assertEqual(sha256((folder / f"{i:03d}-INVALID.json").read_bytes()).hexdigest(), digest)
        report, cases = final["report"], live.evidence()
        ids = [i for i, c in enumerate(cases) if c["scenario"] not in live.e.DENIALS]
        stored = [r["groups"]["all"] for r in report["shards_over_baseline"]]
        phases = {k: report["phases"][k] for k in ("baseline", "shards")}
        ratios = m.comparison(phases, cases, ids)  # recomputed from every raw sample
        self.assertEqual([r["groups"]["all"] for r in ratios], stored)
        self.assertEqual([r["groups"]["all"] for r in summary["shards_over_baseline"]], stored)
        self.assertEqual(len(summary["resources"]), 18)

    def test_equivalence(self):
        record = load("s7a-equivalence.json")
        self.assertEqual((record["baseline_scenarios"], record["routed"]["passed"]), (34, 34))
        reference = {c["scenario"]: c["answer_sha256"] for c in live.evidence()}
        self.assertEqual({c["scenario"]: c["actual_sha256"] for c in record["routed"]["cases"]}, reference)

    def test_outage(self):
        record = load("s7c-outage.json")
        self.assertEqual([c["mode"] for c in record["cycles"]], ["graceful"] * 3 + ["crash"] * 3)
        self.assertFalse(record["automatic_failover"])
        for cycle in record["cycles"]:
            self.assertEqual(cycle["degraded"], {"even/match": 6, "global/unavailable": 14, "odd/unavailable": 14})
            self.assertEqual(cycle["healthy_before"], cycle["healthy_after"])
            self.assertEqual(cycle["connection_attempt"]["client_error"], 2002)

    def test_sanitized(self):
        for path in [*ROOT.glob("s7*.json"), *ROOT.glob("s7b-*/*.json")]:
            with self.subTest(path=path.name):
                self.assertIsNone(re.search(r"/home/|/tmp/|\.sock|password|@localhost", path.read_text()))
