import unittest
from unittest.mock import Mock, patch

import lab
import reference as ref
import reference_cases as cases


class Reference(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = cases.records()
        cls.inputs = {tag: (name, a) for tag, name, a in cases.scenarios(cls.data)}

    def test_scenario_coverage_and_binding_arity(self):
        self.assertEqual(len(self.inputs), 34)
        self.assertEqual(len({name for name, _ in self.inputs.values()}), 13)
        def fake(key, *args):
            ref.prepared(key, args)
            if key in ("store", "member"):
                return [{"n": "1"}]
            return [{"n": "1"}]
        for name, args in self.inputs.values():
            ref.answer(fake, name, args)

    def test_allowlist_binding_and_host_gate(self):
        for key in ("USE other", "DROP TABLE orders", "raw"):
            with self.assertRaises(lab.Unsafe):
                ref.prepared(key, [])
        for key, (sql, _) in ref.CATALOG.items():
            self.assertTrue(sql.startswith("SELECT "))
            self.assertNotIn(";", sql)
            self.assertNotIn("t06_lab_", sql)
        statement = ref.prepared("customerHistory", ["9007199254740993", 3])
        self.assertNotIn("9007199254740993", statement)
        self.assertIn("@r1=3", statement)
        with patch("baseline.guard", side_effect=lab.Unsafe("identity")), patch("baseline.exchange") as send:
            with self.assertRaises(lab.Unsafe):
                ref.ReferenceSession(Mock(), Mock()).select("customerHistory", "1", 2)
            send.assert_not_called()

    def test_input_rejection(self):
        select = Mock()
        for value in ("001", "0", "1;USE bad", 9007199254740993, "18446744073709551616"):
            with self.assertRaises(lab.Unsafe):
                ref.answer(select, "customerHistory", {"customerId": value})
        with self.assertRaises(lab.Unsafe):
            ref.answer(select, "customerHistory", {"database": "other"})
        select.assert_not_called()

    def test_exact_format_and_hash(self):
        self.assertEqual(ref.canonical("placedAt", "2026-01-01 00:00:00"), "2026-01-01 00:00:00.000")
        self.assertEqual(ref.canonical("gross", "9999999999999.9"), "9999999999999.90")
        self.assertEqual(ref.canonical("orderId", "18446744073709551615"), "18446744073709551615")
        self.assertEqual(cases.money("1.005"), "1.01")
        self.assertEqual(ref.digest({"n": "2", "k": 1}), ref.digest({"k": 1, "n": "2"}))
        self.assertNotEqual(ref.digest([1, 2]), ref.digest([2, 1]))
        with self.assertRaises(lab.Unsafe):
            ref.canonical("average", "0.001")

    def test_paging_and_denials(self):
        def oracle(tag):
            return cases.expected(self.data, *self.inputs[tag])
        first, final = oracle("customer-first"), oracle("customer-last")
        self.assertEqual(first["nextCursor"], self.inputs["customer-last"][1]["cursor"])
        self.assertIsNone(final["nextCursor"])
        self.assertEqual(len({o["orderId"] for o in first["rows"] + final["rows"]}), 4)
        self.assertEqual(oracle("odd-end"), {"rows": [], "nextCursor": None})
        self.assertEqual(oracle("rank-first")[-1]["units"], oracle("rank-next")[0]["units"])
        for tag in ("foreign-store", "foreign-order", "foreign-product"):
            self.assertEqual(oracle(tag), cases.DENIED)

    def test_oracle_cancellation_and_currency(self):
        def order(value, status, payment, currency="USD"):
            return dict(store_id="1", tenant_id="2", status=status, payment_status=payment,
                        currency=currency, total_amount=value, placed_at="2026-01-01 23:59:59.999")
        data = {"orders": [order("2.00", "pending", "unpaid"), order("1.01", "delivered", "paid"),
                           order("7.00", "cancelled", "failed"), order("10.00", "pending", "unpaid", "ILS")]}
        self.assertEqual(cases.expected(data, "orderCounts", cases.DAY)["total"], "4")
        self.assertEqual(cases.expected(data, "averageOrder", cases.DAY),
                         [dict(currency="ILS", n="1", average="10.00"), dict(currency="USD", n="2", average="1.51")])
        self.assertEqual(cases.expected(data, "revenue", cases.DAY)[1]["gross"], "3.01")

    def test_answer_disagreement_and_incomplete_rows(self):
        with self.assertRaises(lab.Unsafe):
            ref.checked("case", "daily", cases.DAY, [], [{"n": "1"}])
        with patch("baseline.guard"), patch("baseline.exchange", return_value=["USD\t3"]):
            with self.assertRaises(ValueError):
                ref.ReferenceSession(Mock(), Mock()).select("revenue", *cases.YEAR.values())

    def test_saved_mysql_reference(self):
        artifact = ref.b.SOURCE.with_name("s4b1.json").read_bytes()
        self.assertEqual(ref.sha256(artifact).hexdigest(),
                         "77c2e4789a501ad4bdf775d3b2c642b704aa6c776ad1b30f0b15341bc9284243")
        report = ref.json.loads(artifact)
        self.assertEqual(report["baseline_sha256"], ref.b.EXPECTED["sha256"])
        self.assertEqual(report["scenarios_sha256"], ref.digest(report["scenarios"]))
        self.assertEqual([r["scenario"] for r in report["scenarios"]], list(self.inputs))
        for row in report["scenarios"]:
            tag = row["scenario"]
            name, args = self.inputs[tag]
            self.assertEqual(row, ref.checked(tag, name, args, row["answer"], cases.expected(self.data, name, args)))
