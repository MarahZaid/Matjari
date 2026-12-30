from contextlib import ExitStack
import unittest
from unittest.mock import Mock, patch

import lab
import shards as s


class Shards(unittest.TestCase):
    def test_deterministic_shard_streams_and_independent_merge(self):
        s.preflight_data()
        self.assertEqual(s.BASE["rows"], 8785)
        self.assertEqual([s.PLAN[r]["rows"] for r in s.ROLES], [4658, 4901])

    def test_snapshot_or_placement_drift(self):
        row = {"id": "9007199254740993", "email": "a"}
        for bad in ([], [("users", dict(row, email="b"))], [("users", dict(row, id="1"))]):
            with patch.object(s.b, "fixtures", return_value=[("users", row)]), self.assertRaises(lab.Unsafe):
                list(s.logical({"shard0": iter([("users", row)]), "shard1": iter(bad)}))

    def test_wrong_shard_manifest(self):
        with self.assertRaisesRegex(lab.Unsafe, "digest mismatch"):
            s.b.reconcile(s.routed("shard0"), s.PLAN["shard1"])

    def test_role_socket_and_database_restrictions(self):
        runtime = Mock()
        runtime._children = dict.fromkeys(s.ROLES)
        runtime._uuids = dict.fromkeys(s.ROLES)
        with self.assertRaises(lab.Unsafe):
            s.guard(runtime, "baseline", Mock())
        with patch.object(s.smoke, "check_identity"), patch.object(s.smoke, "probe",
                side_effect=["identity", "t06_lab_odd\t1\t1\t1\t1\tt06_lab_odd"]), self.assertRaises(lab.Unsafe):
            s.guard(runtime, "shard0", Mock())
        with patch.object(s.smoke, "distinct_shards"), patch.object(s.smoke, "subprocess") as proc, \
                patch.object(runtime, "verified_socket", side_effect=lab.Unsafe("socket")), ExitStack() as stack:
            with self.assertRaisesRegex(lab.Unsafe, "socket"):
                s.setup(runtime, stack)
            proc.Popen.assert_not_called()

    def test_insert_verification_and_commit_failures(self):
        for stage, rollback in [("insert", list(s.ROLES)), ("verify", list(s.ROLES)),
                                ("commit0", list(s.ROLES)), ("commit1", ["shard1"]), ("after", [])]:
            calls = []

            def exchange(role, sql):
                calls.append((role, sql))
                if sql == "COMMIT;" and stage == "commit" + role[-1]:
                    raise lab.Unsafe("commit")

            failure = lab.Unsafe(stage)
            results = [failure] if stage == "verify" else [{}, failure]
            with self.subTest(stage=stage), patch.object(s, "guard"), patch.object(s.b, "exchange", exchange), \
                    patch.object(s.b, "insert_all", side_effect=failure if stage == "insert" else None), \
                    patch.object(s, "verify", side_effect=results), self.assertRaises(lab.Unsafe):
                s.transactions(Mock(), {r: r for r in s.ROLES})
            self.assertEqual([r for r, query in calls if query == "ROLLBACK;"], rollback)
            if stage in ("insert", "verify"):
                self.assertFalse(any(q == "COMMIT;" for _, q in calls))

    def test_failure_closes_both_sessions_and_removes_owned_tree(self):
        clients = [Mock(), Mock()]
        servers = []
        for cm in clients:
            cm.__enter__ = Mock(return_value=Mock())
            cm.__exit__ = Mock(return_value=False)
        runtime = lab.Lab(shards_only=True)
        self.addCleanup(runtime.close)

        def spawn(role, *, initialize):
            child = Mock(returncode=0)
            child.wait.return_value = 0
            child.poll.return_value = 0 if initialize else None
            runtime._children[role] = child
            if not initialize:
                servers.append(child)

        with patch.object(s, "preflight_data"), patch.object(s.smoke, "preflight"), \
                patch.object(s.smoke, "listeners", return_value=(set(), set())), \
                patch.object(s.lab, "Lab", return_value=runtime) as factory, \
                patch.object(runtime, "_spawn", spawn), patch.object(runtime, "verified_socket"), \
                patch.object(s.smoke, "session", side_effect=clients), patch.object(s.smoke, "distinct_shards"), \
                patch.object(s.smoke, "select_fresh_database", side_effect=lab.Unsafe("reject")), \
                self.assertRaisesRegex(lab.Unsafe, "reject"):
            s.run()
        factory.assert_called_once_with(shards_only=True)
        for cm in clients:
            cm.__exit__.assert_called_once()
        self.assertEqual(len(servers), 2)
        for server in servers:
            server.terminate.assert_called_once()
        self.assertFalse(runtime._root.exists())
