"""Outage logic with fake sessions and the real Node reader. No servers are started."""
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import equivalence as e
import lab
import outage as o


class FakeSession:
    def __init__(self, role, rows):
        self.role, self.rows, self.client = role, rows, Mock()

    def verify(self):
        shard = e.ROLES.index(self.role)
        return dict(verified=True, transport="private-unix", shard=shard,
                    database=o.shards.DB[self.role], identity=self.role)

    def execute(self, statement, allowed):
        e.prepare(statement, allowed)
        rows = self.rows.get(statement["key"], [])
        return dict(complete=True, shard=e.ROLES.index(self.role), identity=self.role,
                    key=statement["key"], rowCount=len(rows), rows=rows)


class Outage(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cases, _, cls.plans = e.inputs()

    def setUp(self):
        self.sim = o.Experiment.__new__(o.Experiment)
        self.sim.runtime = SimpleNamespace(down={}, _children={"shard0": 1, "shard1": 1})
        self.sim.cases, self.sim.plans = self.cases, self.plans
        rows = {"orderCounts": [{"status": "pending", "n": "3"}]}
        self.sim.sessions = {role: FakeSession(role, rows) for role in e.ROLES}

    def fail_shard(self, trace=None):
        self.sim.runtime.down = {"shard1": self.sim.runtime._children.pop("shard1", None)}

    def test_odd_and_global_rejected_during_outage(self):
        self.fail_shard()
        names = {c["scenario"] for c in self.cases if 1 in e.targets(c)}
        with patch.object(o, "refused") as attempt:
            results = self.sim.replay(names)
        self.assertEqual(len(results), 28)
        self.assertEqual({r["outcome"] for r in results}, {"unavailable"})
        self.assertEqual({r["scope"] for r in results}, {"odd", "global"})
        self.assertEqual(attempt.call_count, 28)

    def test_rows_already_read_are_discarded(self):
        def trigger(trace):
            self.assertEqual([(t["shard"], t["rows"]) for t in trace], [(0, 1)])
            self.fail_shard()
        with patch.object(o, "refused"):
            row, = self.sim.replay({o.MIDFLIGHT}, trigger)
        self.assertEqual((row["outcome"], row["rows_discarded"]), ("unavailable", 1))

    def test_partial_or_mislabelled_answer_fails(self):
        self.fail_shard()
        case = next(c for c in self.cases if c["scenario"] == o.MIDFLIGHT)
        good = dict(scenario=case["scenario"], destinations=[0, 1], unavailable=True, error="Shard unavailable")
        self.assertEqual(self.sim.classify(case, None, [], good, 1)["outcome"], "unavailable")
        for bad in (dict(good, result={"total": "3"}), dict(good, unavailable=False), dict(good, destinations=[0]),
                    dict(scenario=case["scenario"], destinations=[0, 1], result={})):
            with self.assertRaisesRegex(lab.Unsafe, "leaked partial result"):
                self.sim.classify(case, None, [], bad, 1)

    def test_other_errors_are_not_reported_as_outage(self):
        with patch.object(self.sim.sessions["shard0"], "execute", side_effect=lab.Unsafe("identity")), \
                self.assertRaisesRegex(lab.Unsafe, "identity"):
            self.sim.replay({o.MIDFLIGHT})

    def test_topology(self):
        session = o.Session.__new__(o.Session)
        session.role, session.client = "shard0", None
        for up, down, ok in ((e.ROLES, (), True), (("shard0",), ("shard1",), True), (("shard0",), (), False),
                             (("shard1",), ("shard0",), False), (e.ROLES, ("shard1",), False)):
            session.runtime = SimpleNamespace(_children=dict.fromkeys(up), down=dict.fromkeys(down))
            with self.subTest(up=up, down=down), patch.object(o.shards, "session_guard") as check:
                if ok:
                    session.guard()
                    check.assert_called_once()
                else:
                    with self.assertRaisesRegex(lab.Unsafe, "topology"):
                        session.guard()

    def test_refusal_must_be_explicit(self):
        runtime = SimpleNamespace(down={"shard1": 1}, _root=lab.Path("/nonexistent"), _environment=lambda base: {})
        error = "ERROR 2002 (HY000): Can't connect to local MySQL server through socket 'x' (111)\n"
        for code, out, err, ok in ((1, "", error, True), (0, "1\n", "", False), (1, "", "ERROR 1045 (28000): x\n", False)):
            with patch.object(o.subprocess, "run", return_value=Mock(returncode=code, stdout=out, stderr=err)):
                if ok:
                    self.assertEqual(o.refused(runtime), dict(client_error=2002, errno=111))
                else:
                    with self.assertRaisesRegex(lab.Unsafe, "did not refuse"):
                        o.refused(runtime)

    def test_healthy_requires_all_cases(self):
        rows = [dict(scope="even", outcome="match")] * 31 + [dict(scope="odd", outcome="denied")] * 3
        self.assertEqual(o.healthy(rows), {"even/match": 31, "odd/denied": 3})
        for bad in (rows[1:], rows[:-1] + [dict(scope="odd", outcome="unavailable")]):
            with self.assertRaises(lab.Unsafe):
                o.healthy(bad)
