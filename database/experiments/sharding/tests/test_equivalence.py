import json
import unittest
from unittest.mock import Mock, patch

import equivalence as e
import lab


class Equivalence(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cases, cls.payload, plans = e.inputs()
        cls.catalog = {c["scenario"]: (c, p) for c, p in zip(cases, plans)}

    def test_no_reference_answers_pass_to_reader(self):
        self.assertEqual(len(self.catalog), 34)
        for entry in json.loads(self.payload):
            self.assertEqual(set(entry), {"contract", "scenario", "input"})

    def test_only_pinned_queries_and_bound_integer_limits(self):
        case, plan = self.catalog["odd-first"]
        stmt = plan["statements"][1]
        sql = e.prepare(stmt, stmt)
        self.assertIn("EXECUTE routed_read USING @v0,@v1,@v2", sql)
        self.assertIn("@v2=4", sql)
        self.assertIn(case["input"]["tenantId"].encode().hex(), sql)
        self.assertNotIn(case["input"]["tenantId"], sql)
        for mutation in (dict(params=[1]), dict(sql="SELECT 1"), dict(key="raw"), dict(columns=[])):
            with self.assertRaises(lab.Unsafe):
                e.prepare({**stmt, **mutation}, stmt)
        unsafe = dict(stmt, sql="USE other")
        with self.assertRaises(lab.Unsafe):
            e.prepare(unsafe, unsafe)

    def test_dispatch_checks_handle_and_actual_destination(self):
        case, plan = self.catalog["odd-first"]
        sessions = [Mock(role=r) for r in e.ROLES]
        msg = {"shard": 0, "statement": plan["statements"][0]}
        with self.assertRaises(lab.Unsafe):
            e.dispatch(case, plan, sessions, [], msg)
        sessions[0].execute.assert_not_called()
        msg["shard"] = 1
        for shard, complete in [(0, True), (1, False)]:
            sessions[1].execute.return_value = dict(shard=shard, complete=complete, rows=[], key="scope", rowCount=0)
            with self.assertRaises(lab.Unsafe):
                e.dispatch(case, plan, sessions, [], msg)

    def test_sql_failure_never_returns_envelope(self):
        case, plan = self.catalog["daily-year"]
        session = object.__new__(e.Session)
        session.verify = Mock()
        session.client = Mock()
        stmt = plan["statements"][0]
        with patch.object(e.b, "exchange", side_effect=lab.Unsafe("SQL failed")), self.assertRaisesRegex(lab.Unsafe, "SQL failed"):
            session.execute(stmt, stmt)

    def test_changed_or_closed_connection(self):
        runtime = Mock(_shards_only=True, _uuids={"shard0": "unique"})
        client = Mock()
        client.poll.return_value = None
        state = "t06_lab_even\t12\t1\tREPEATABLE-READ"
        with patch.object(e.shards, "guard"), patch.object(e.b, "exchange"), \
                patch.object(e.smoke, "probe", side_effect=[state, state.replace("12", "13"), state]):
            session = e.Session(runtime, "shard0", client)
            with self.assertRaisesRegex(lab.Unsafe, "Changed SQL connection"):
                session.verify()
            session.finish()
            with self.assertRaisesRegex(lab.Unsafe, "Expired"):
                session.verify()
            with self.assertRaises(lab.Unsafe):
                e.Session(runtime, "baseline", client)

    def test_trace_and_ordered_digest(self):
        case, plan = self.catalog["rank-first"]
        trace = [dict(shard=i, key="topProducts", rows=10) for i in (0, 1)]
        reply = dict(scenario="rank-first", result=case["answer"], destinations=[0, 1], trace=trace)
        self.assertTrue(e.compare(case, plan, trace, reply)["match"])
        for actual, patch_reply in [(trace[:1], {}), (trace, {"trace": []}),
                                    (trace, {"result": case["answer"][::-1]})]:
            with self.assertRaises(lab.Unsafe):
                e.compare(case, plan, actual, dict(reply, **patch_reply))

    def test_denial_requires_completed_empty_statement(self):
        case, plan = self.catalog["foreign-order"]
        reply = dict(scenario="foreign-order", result=case["answer"], destinations=[1], denied=True)
        trace = [dict(shard=1, key="scope", rows=1), dict(shard=1, key="orderDetail", rows=0)]
        self.assertTrue(e.compare(case, plan, trace, reply)["denial_enforced"])
        trace[-1]["rows"] = 1
        with self.assertRaises(lab.Unsafe):
            e.compare(case, plan, trace, reply)
