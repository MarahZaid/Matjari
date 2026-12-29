import unittest
from unittest.mock import Mock, patch
from contextlib import contextmanager

import baseline as b
import lab


class Baseline(unittest.TestCase):
    def test_bound_values(self):
        value = "a'); DROP TABLE tenants; --"
        sql = b.insert_sql("store_categories", [{"id": "9007199254740993", "name": value, "slug": None}])
        self.assertNotIn(value, sql)
        self.assertIn(value.encode().hex(), sql)
        self.assertIn("@p2=NULL", sql)
        self.assertIn("VALUES (?,?,?)", sql)
        self.assertIn("EXECUTE fixture_insert USING @p0,@p1,@p2", sql)

    def test_allowlist(self):
        for name, rows in [("carts", [{}]), ("orders;DROP", [{}]), ("other.users", [{}]),
                           ("users", [{"unsafe": 1}]), ("orders", [{}] * 129), ("orders", [])]:
            with self.assertRaises(lab.Unsafe):
                b.insert_sql(name, rows)
        with self.assertRaises(lab.Unsafe):
            b.binding(1.1)

    def test_dependency_order_and_limit(self):
        self.assertEqual(list(map(len, b.batches(range(257)))), [128, 128, 1])
        groups = b.grouped([("payments", {}), ("orders", {}), ("stores", {})])
        self.assertEqual([t for t, _ in groups], ["stores", "orders", "payments"])

    def test_lossless_normalization(self):
        self.assertEqual(b.normalize("decimal", "12.3"), "12.30")
        self.assertEqual(b.normalize("decimal", "9999999999999.990"), "9999999999999.99")
        self.assertEqual(b.normalize("datetime", "2026-01-01T00:00:00.001000"), "2026-01-01 00:00:00.001")
        self.assertEqual(b.normalize("datetime", "2026-01-01 00:00:00"), "2026-01-01 00:00:00.000")
        self.assertEqual(b.normalize("bigint", "18446744073709551615"), "18446744073709551615")
        self.assertEqual(b.normalize("json", '{"orderId": "1", "source": "fixture"}'),
                         '{"source":"fixture","orderId":"1"}')
        for kind, value in [("decimal", "0.001"), ("bigint", "18446744073709551616"),
                            ("bigint", 9007199254740993), ("datetime", "2026-01-01T00:00:00.000001")]:
            with self.assertRaises(lab.Unsafe):
                b.normalize(kind, value)

    def test_manifest_and_drift(self):
        self.assertEqual(b.reconcile(b.fixtures())["tables"], b.TABLES)
        def altered():
            for t, row in b.fixtures():
                if t == "users":
                    row["full_name"] += "!"
                yield t, row
        with self.assertRaisesRegex(lab.Unsafe, "digest mismatch in users"):
            b.reconcile(altered())
        with patch("baseline.exchange", return_value=["orders\t1000"]), self.assertRaises(lab.Unsafe):
            b.integrity(None)

    def test_constraint_failure_prevents_commit(self):
        client = Mock()
        client.poll.return_value = None
        with patch("baseline.smoke.select_fresh_database"), patch("baseline.guard"), \
                patch("baseline.smoke.verify_metadata"), patch("baseline.exchange", return_value=[]) as send, \
                patch("baseline.insert_all", side_effect=lab.Unsafe("constraint")), self.assertRaises(lab.Unsafe):
            b.load(None, client)
        self.assertEqual([call.args[1] for call in send.call_args_list[1:]], ["START TRANSACTION;", "ROLLBACK;"])

    def test_only_baseline_and_cleanup_on_failure(self):
        runtime = lab.Lab()
        self.addCleanup(runtime.close)
        root = runtime._root
        child = Mock()
        child.poll.return_value = None
        @contextmanager
        def phase(roles):
            self.assertEqual(roles, ("baseline",))
            runtime._children["baseline"] = child
            yield
        with patch("baseline.lab.Lab", return_value=runtime), patch.object(runtime, "phase", phase), \
                patch("baseline.smoke.session", side_effect=lab.Unsafe("identity")), \
                patch("baseline.smoke.preflight"), patch("baseline.smoke.listeners"), \
                patch("baseline.reconcile", return_value={"rows": 8785}), self.assertRaises(lab.Unsafe):
            b.run()
        child.terminate.assert_called_once()
        self.assertFalse(root.exists())
