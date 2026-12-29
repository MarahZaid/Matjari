"""Offline integrity of the saved S8 evidence. Every published number is recomputed."""
import gzip
from hashlib import sha256
import json
import re
import unittest

import bench_smoke as live
import benchmark as m
import fair
import fair_stats as stats

ROOT = live.b.SOURCE.parent
# The S7 files as they were before S8 began.
S7 = {
    "s7a-equivalence.json": "f218289698bafb04d1d22769270eaaffd4dcfbd4964403f771e316a2e6e2edcb", "s7b-summary.json": "9e909edb1cb8f672eaa1ec6bc042af0427dc3d3c995038248ad0975b33c6fbdb", "s7c-outage.json": "efc3b4f48b7a2f27e38d5a0a0ce63030091e3c6418c9d0f44dc57e6e9ae08ce7",
    "s7b-aa48dafc676fc069ea9bce64/PASSED.json": "27e41c1f9bf558016bd92bab924acde52a3059b3c6c8a4c62cca104e5257a600",
}


def load(name):
    return json.loads((ROOT / name).read_bytes())


class Evidence(unittest.TestCase):
    def test_s7_is_unchanged(self):
        for name, digest in S7.items():
            self.assertEqual(sha256((ROOT / name).read_bytes()).hexdigest(), digest, name)

    def check_profile(self, name):
        summary, profile = load(f"s8-{name}.json"), fair.PROFILES[name]
        self.assertEqual((summary["status"], summary["design"]), ("PASSED", profile))
        folder = ROOT / summary["raw"]
        self.assertEqual({p.name for p in folder.iterdir()}, set(summary["raw_sha256"]))
        records = []
        for file, digest in summary["raw_sha256"].items():
            raw = (folder / file).read_bytes()
            self.assertEqual(sha256(raw).hexdigest(), digest)
            records.append(json.loads(gzip.decompress(raw)))
        self.assertEqual([[r["arm"] for r in records if r["round"] == n] for n in range(profile["rounds"])],
                         [list(o) for o in fair.arm_order(profile["rounds"])])
        cases = summary["cases"]
        valid = [i for i, c in enumerate(cases) if c["scenario"] not in live.e.DENIALS]
        for r in records:
            self.assertTrue(r["unrelated_services_unchanged"])
            self.assertEqual(r["columns"], list(stats.COLUMNS))
            self.assertEqual([(c["workload"], c["clients"]) for c in r["cells"]], fair.cell_order(r["round"]))
            for c in r["cells"]:
                members = [i for i in valid if c["workload"] in ("mixed", cases[i]["kind"])]
                # No call may be missing, repeated, reordered or dropped as unfavorable.
                self.assertEqual([row[0] for row in c["rows"]],
                                 m.schedule(members, r["round"], c["clients"], "s8-" + c["workload"], profile["blocks"]))
                for row in c["rows"]:
                    d = dict(zip(stats.COLUMNS, row, strict=True))
                    servers = 2 if r["arm"] == "shards" and cases[d["case"]]["kind"] == "global" else 1
                    self.assertEqual(len(d["server_ns"]), servers)
                    # Equal policy: every statement on every contacted server is bracketed.
                    self.assertEqual(d["attestations"] % (2 * servers), 0)
        inputs = [dict(input={"tenantId": 1} if c["kind"] == "local" else {}) for c in cases]
        comparison, used = fair.summarize(records, inputs)
        self.assertEqual(json.loads(json.dumps(comparison)), summary["comparison"])
        self.assertEqual(json.loads(json.dumps(used)), summary["resources"])
        return summary, records

    def test_smoke(self):
        summary, _ = self.check_profile("smoke")
        self.assertEqual([c["answer_sha256"] for c in summary["cases"]], [c["answer_sha256"] for c in live.evidence()])

    def test_scaled(self):
        summary, _ = self.check_profile("scaled")
        fair.reconcile(summary["dataset"])
        self.assertEqual(summary["dataset"]["baseline"]["orders"]["rows"], 200000)
        self.assertEqual(summary["dataset"]["baseline"]["events"]["rows"], 800000)

    def test_local_calls_cost_the_same_checks_in_both_arms(self):
        for name in fair.PROFILES:
            folder = ROOT / load(f"s8-{name}.json")["raw"]
            seen = {}
            for arm in stats.ARMS:
                record = json.loads(gzip.decompress(next(folder.glob(f"round0-*-{arm}.json.gz")).read_bytes()))
                seen[arm] = {row[0]: row[stats.COLUMNS.index("attestations")] for c in record["cells"] for row in c["rows"]}
            kinds = load(f"s8-{name}.json")["cases"]
            for i, n in seen["baseline"].items():
                self.assertEqual(seen["shards"][i], n * (2 if kinds[i]["kind"] == "global" else 1))

    def test_overhead_profile(self):
        record = load("s8-overhead.json")
        self.assertEqual(record["status"], "PASSED")
        for c in record["cells"]:
            self.assertLess(abs(c["unattributed_share"]), 0.01)
            self.assertAlmostEqual(sum(c["mean_part_ns"].values()) / c["mean_call_ns"], 1, delta=0.01)
        # The profiler ran the same number of checks that the S7 source requires.
        source = record["per_block_from_source"]
        for c in record["cells"]:
            self.assertAlmostEqual(c["operations_per_call"]["identity_sql"] * 31, source[c["arm"] + "_identity_sql"])

    def test_contention_diagnosis_is_balanced(self):
        cells = load("s8-contention.json")["cells"]
        loaded = [c["variant"] for c in cells if c["clients"] == 8]
        self.assertEqual(loaded, loaded[::-1])  # mirrored order cancels linear drift
        self.assertEqual(sorted(loaded), sorted(["default", "no-adaptive-hash", "no-spin"] * 2))

    def test_sanitized(self):
        texts = [p.read_text() for p in ROOT.glob("s8*.json")]
        texts += [gzip.decompress(p.read_bytes()).decode() for p in ROOT.glob("s8-*/*.json.gz")]
        self.assertGreater(len(texts), 3)
        for text in texts:
            self.assertIsNone(re.search(r"/home/|/tmp/|\.sock|password|@localhost", text))


if __name__ == "__main__":
    unittest.main()
