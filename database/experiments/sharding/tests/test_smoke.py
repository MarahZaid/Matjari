from pathlib import Path
import unittest
from unittest.mock import Mock, patch
import uuid

import lab
import smoke


class Smoke(unittest.TestCase):
    def test_session_identity(self):
        base = Path("/tmp/example/baseline")
        identity = uuid.uuid4()
        fields = [str(identity), str(base / "data") + "/", str(base / "run/mysql.sock"),
                  str(base / "run/mysql.pid"), "8.0.46-ubuntu", "1", "0", "0", "0", "0"]
        smoke.check_identity("\t".join(fields), identity, base)
        for i in range(len(fields)):
            with self.subTest(field=i), self.assertRaises(lab.Unsafe):
                smoke.check_identity("\t".join(fields[:i] + ["wrong"] + fields[i+1:]), identity, base)

    def test_client_is_socket_only(self):
        args = smoke.client_args("/example/private.sock")
        self.assertEqual(args[1:4], ["--no-defaults", "--protocol=SOCKET", "--socket=/example/private.sock"])
        self.assertIn("--skip-reconnect", args)
        self.assertFalse(any(a.startswith(("--host", "--port", "--password")) for a in args))

    def test_schema_and_index_drift(self):
        counts = "25\t25\t29\t13\t22\t25\t0"
        rows = counts + "".join(f"\n{k}\t{v}" for k, v in smoke.INDEXES.items())
        self.assertEqual(smoke.verify_metadata(rows), smoke.COUNTS)
        for changed in (rows.replace("29", "28"), rows.replace("currency", "wrong"),
                        rows + "\norders.ix_orders_store_time\ttenant_id", rows.replace("\t0\n", "\t1\n")):
            with self.assertRaises(lab.Unsafe):
                smoke.verify_metadata(changed)

    def test_error_during_phase_reaps_only_child(self):
        child = Mock()
        child.poll.return_value = None
        init = Mock()
        init.poll.return_value = init.wait.return_value = 0
        with lab.Lab() as runtime:
            root = runtime._root

            def spawn(role, *, initialize):
                runtime._children[role] = init if initialize else child

            with patch.object(runtime, "_spawn", spawn), patch.object(runtime, "verified_socket"):
                with self.assertRaisesRegex(RuntimeError, "simulated"):
                    with runtime.phase(lab.PHASES[0]):
                        raise RuntimeError("simulated")
            init.terminate.assert_not_called()
            child.terminate.assert_called_once_with()
            child.wait.assert_called_once_with(timeout=60)
            self.assertFalse(runtime._children)
            self.assertFalse(runtime._used)
        self.assertFalse(root.exists())

    def test_rejected_socket_never_launches_client(self):
        with lab.Lab() as runtime, patch("smoke.subprocess.Popen") as client:
            with self.assertRaises(lab.Unsafe):
                with smoke.session(runtime, "baseline"):
                    self.fail()
            client.assert_not_called()

    def test_baseline_only_never_enters_shard_phase(self):
        from contextlib import contextmanager
        phases = []

        @contextmanager
        def phase(roles):
            phases.append(roles)
            base = runtime.prepare("baseline")
            runtime._children["baseline"] = Mock(pid=99999999)
            runtime.verified_socket = Mock(return_value=base / "run/mysql.sock")
            yield
            runtime._children.clear()
            runtime.exits["baseline"] = 0
            for folder in ("data", "tmp", "run", "log"):
                (base / folder).rmdir()
            base.rmdir()
            runtime._dirs = {runtime._root: runtime._dirs[runtime._root]}

        runtime = lab.Lab()
        self.addCleanup(runtime.close)
        with patch("smoke.preflight"), patch("smoke.listeners", return_value=(set(), set())), \
                patch("smoke.verify_phase", return_value={"baseline": {"pid": 99999999}}), \
                patch("smoke.lab.Lab", return_value=runtime), patch.object(runtime, "phase", phase), \
                patch("smoke.subprocess.Popen", side_effect=AssertionError("offline only")), patch("builtins.print"):
            report = smoke.run(baseline_only=True)
        self.assertEqual(phases, [("baseline",)])
        self.assertIsNone(report["distinct_shard_sockets_and_datadirs"])
        self.assertIsNone(report["baseline_clean_before_shards"])

    def test_only_fresh_selected_database_permits_ddl(self):
        db = "t06_lab_baseline"
        with patch("smoke.probe", side_effect=["1\t0", db]):
            smoke.select_fresh_database(None, db)
        for responses in (["0\t0"], ["1\t1"], ["1\t0", "other"]):
            with patch("smoke.probe", side_effect=responses), self.assertRaises(lab.Unsafe):
                smoke.select_fresh_database(None, db)


class ShardPair(unittest.TestCase):
    def test_cli_shards_only(self):
        with patch("smoke.run", return_value={}) as run, patch("builtins.print"):
            smoke.main(["--s3a-shards-only"])
            run.assert_called_once_with(baseline_only=False, shards_only=True)
        self.assertFalse(lab.RUNTIME_ENABLED)

    def test_forbid_baseline_and_single_shard(self):
        with lab.Lab(shards_only=True) as runtime:
            with self.assertRaises(lab.Unsafe):
                runtime.prepare("baseline")
            for roles in (("baseline",), ("shard0",), ("shard1",)):
                with self.assertRaises(lab.Unsafe):
                    with runtime.phase(roles):
                        self.fail()

    def test_unique_fields(self):
        runtime = Mock()
        runtime._children = {"shard0": Mock(pid=1), "shard1": Mock(pid=2)}
        runtime._uuids = {"shard0": "a", "shard1": "b"}
        runtime._listeners = {"shard0": ((1, 1), "x"), "shard1": ((1, 2), "y")}
        runtime.verified_socket.side_effect = lambda role: Path(role, "run/mysql.sock")
        with patch("smoke.lab.private", side_effect=lambda path: str(path)):
            smoke.distinct_shards(runtime)
            for mapping, collision in ((runtime._children, Mock(pid=1)), (runtime._uuids, "a"),
                                       (runtime._listeners, ((1, 2), "x")),
                                       (runtime._listeners, ((1, 1), "y"))):
                with patch.dict(mapping, shard1=collision), self.assertRaises(lab.Unsafe):
                    smoke.distinct_shards(runtime)
        with patch("smoke.lab.private", return_value=(1, 2)), self.assertRaises(lab.Unsafe):
            smoke.distinct_shards(runtime)

    def test_exact_definitions(self):
        smoke.compare_manifests({"shard0": b"same", "shard1": b"same"})
        for other in (b"", b"different"):
            with self.assertRaises(lab.Unsafe):
                smoke.compare_manifests({"shard0": b"same", "shard1": other})

    def test_second_identity_failure_blocks_both_databases(self):
        first = Mock()
        first.__enter__ = Mock()
        first.__exit__ = Mock(return_value=False)
        with patch("smoke.distinct_shards"), patch("smoke.session", side_effect=[first, lab.Unsafe("bad")]), \
                patch("smoke.select_fresh_database") as create, self.assertRaises(lab.Unsafe):
            smoke.verify_phase(Mock(), lab.PHASES[1])
        first.__exit__.assert_called_once()
        create.assert_not_called()

    def test_both_children_cleaned_on_validation_error(self):
        children = []
        with lab.Lab(shards_only=True) as runtime:
            root = runtime._root

            def spawn(role, *, initialize):
                child = Mock(returncode=0)
                child.wait.return_value = 0
                child.poll.return_value = 0 if initialize else None
                runtime._children[role] = child
                if not initialize:
                    children.append(child)

            with patch.object(runtime, "_spawn", spawn), patch.object(runtime, "verified_socket"):
                with self.assertRaisesRegex(lab.Unsafe, "validation"):
                    with runtime.phase(lab.PHASES[1]):
                        raise lab.Unsafe("validation")
            self.assertEqual(len(children), 2)
            for child in children:
                child.terminate.assert_called_once_with()
                child.wait.assert_called_once_with(timeout=60)
            self.assertFalse(runtime._children)
        self.assertFalse(root.exists())
