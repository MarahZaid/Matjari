"""Fake Podman replies and proc trees. No container engine is contacted."""
import copy
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import lab
import podlab as p

CID, OTHER = "a" * 64, "b" * 64


class Fake(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.rows = {}
        for target, value in (("podman", self.podman), ("containers", lambda: [{"Id": OTHER}])):
            patcher = patch.object(p, target, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.lab = p.PodLab(shards_only=True)
        self.addCleanup(self.finish)
        for role in lab.PHASES[1]:
            self.lab.prepare(role)
        self.args = self.lab.command("shard1", initialize=False)

    def finish(self):
        self.lab._children.clear()
        self.lab.down.clear()
        self.lab.created.clear()
        self.lab.close()

    def podman(self, *args, timeout=90):
        self.calls.append(args)
        if args[0] == "create":
            self.flags = args
            self.rows[CID] = self.row()
            return CID + "\n"
        if args[:2] == ("container", "inspect"):
            return p.json.dumps([self.rows[args[2]]])
        if args[0] == "wait":
            return "0\n"
        return ""

    def row(self):
        base = str(self.lab._root / "shard1")
        return dict(Id=CID, Image=p.IMAGE, Path=self.args[0], Args=self.args[1:], EffectiveCaps=None,
                    BoundingCaps=None, Mounts=[dict(Type="bind", Source=base, Destination=base)],
                    Config=dict(Labels={p.LABEL: self.lab.nonce, p.LABEL + ".role": "shard1"}),
                    State=dict(Status="created", Pid=0, ConmonPid=0, ExitCode=0, OOMKilled=False),
                    HostConfig=dict(NetworkMode="none", Privileged=False, ReadonlyRootfs=True, PortBindings={},
                                    Devices=[], RestartPolicy=dict(Name="no"), Memory=p.GIB, NanoCpus=2 * 10**9))

    def create(self):
        return p.Container(self.lab, "shard1", self.args)

    def verbs(self):
        return [c[0] for c in self.calls]


class Ownership(Fake):
    def test_budget_totals_match(self):
        one, two = p.BUDGET["baseline"], [p.BUDGET[r] for r in lab.PHASES[1]]
        self.assertEqual(one, tuple(map(sum, zip(*two))))

    def test_creation_flags(self):
        self.create()
        for flag in ("--pull=never", "--network=none", "--cap-drop=ALL", "--read-only", "--image-volume=ignore",
                     "--security-opt=no-new-privileges", "--cpus=2", f"--memory={p.GIB}", f"--memory-swap={p.GIB}"):
            self.assertIn(flag, self.flags)
        self.assertFalse([f for f in self.flags if f.startswith(("--privileged", "--publish", "-p", "--name"))])
        self.assertEqual(self.flags[self.flags.index(p.IMAGE) + 1:], tuple(self.args[1:]))
        self.assertEqual(self.args[1:3], ["--no-defaults", "--user=root"])

    def test_every_mutation_rejects_changed_identity(self):
        child = self.create()
        changes = (("Image", OTHER), ("Path", "/bin/sh"), ("Mounts", []), ("EffectiveCaps", ["CAP_SYS_ADMIN"]),
                   (("Config", "Labels"), {}), (("HostConfig", "NetworkMode"), "host"),
                   (("HostConfig", "Privileged"), True), (("HostConfig", "ReadonlyRootfs"), False),
                   (("HostConfig", "Memory"), 0), (("HostConfig", "PortBindings"), {"3306/tcp": []}))
        for path, value in changes:
            self.rows[CID] = row = copy.deepcopy(self.row())
            row["State"]["Status"] = "running"
            target = row if isinstance(path, str) else row[path[0]]
            target[path if isinstance(path, str) else path[1]] = value
            self.calls.clear()
            for action in (child.start, child.terminate, child.remove, lambda: child.signal("KILL")):
                with self.subTest(path=path), self.assertRaises(lab.Unsafe):
                    action()
            self.assertEqual(set(self.verbs()), {"container"})

    def test_foreign_container_never_touched(self):
        child = self.create()
        child.id = OTHER
        self.calls.clear()
        for action in (child.start, child.terminate, child.remove):
            with self.assertRaisesRegex(lab.Unsafe, "Not a container created"):
                action()
        self.lab.created.add(OTHER)  # still excluded by the snapshot taken before creation
        with self.assertRaisesRegex(lab.Unsafe, "Not a container created"):
            child.remove()
        self.assertFalse(self.calls)
        for name in ("matjari-redis", CID[:12], "--all"):
            with self.assertRaisesRegex(lab.Unsafe, "complete"):
                p.inspect(name)

    def test_failed_creation_is_tracked_and_removed(self):
        with patch.object(p.Container, "owned", side_effect=lab.Unsafe("mismatch")), self.assertRaises(lab.Unsafe):
            self.create()
        self.assertEqual(self.lab.created, {CID})
        self.lab._stop_all()
        self.assertIn("rm", self.verbs())
        self.assertNotIn("kill", self.verbs())
        self.assertFalse(self.lab.created or self.lab._children)

    def test_exit_status(self):
        child = self.create()
        state = self.rows[CID]["State"]
        state.update(Status="exited", ExitCode=137, OOMKilled=True)
        with self.assertRaisesRegex(lab.Unsafe, "Unverified container exit"):
            child.wait(5)
        state.update(ExitCode=0, OOMKilled=False)
        self.assertEqual(child.wait(5), 0)

    def test_disabled_runtime(self):
        with self.assertRaisesRegex(lab.Unsafe, "Runtime disabled"):
            self.lab._spawn("shard1", initialize=True)
        self.assertNotIn("create", self.verbs())

    def test_outage_target_is_restricted(self):
        with self.assertRaisesRegex(lab.Unsafe, "Outage limited"):
            self.lab.take_down("shard0", False)
        self.lab._children = {"shard1": Mock()}
        with self.assertRaisesRegex(lab.Unsafe, "Outage limited"):
            self.lab.take_down("shard1", True)
        with self.assertRaisesRegex(lab.Unsafe, "No recorded outage"):
            self.lab.bring_back("shard1")
        self.assertNotIn("kill", self.verbs())

    def test_engine_cannot_be_redirected(self):
        done = Mock(returncode=0, stdout="")
        with patch.dict(os.environ, {"CONTAINER_HOST": "ssh://other", "MYSQL_PWD": "x"}), \
                patch.object(p.subprocess, "run", return_value=done) as run:
            REAL("ps")
        self.assertIn("--remote=false", run.call_args.args[0])
        self.assertFalse({"CONTAINER_HOST", "MYSQL_PWD"} & set(run.call_args.kwargs["env"]))


REAL = p.podman


class Isolation(Fake):
    """A fabricated proc and cgroup tree for one running shard."""

    def setUp(self):
        super().setUp()
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.child = self.create()
        self.child.pid = 70
        self.proc = root / "proc/70"
        base = self.lab._root / "shard1"
        scope = f"user.slice/user-{os.geteuid()}.slice/libpod-{CID}.scope/container"
        self.group = root / "cgroup" / scope
        self.group.mkdir(parents=True)
        for pid, salt in (("70", 1), ("self", 2)):
            (root / "proc" / pid / "ns").mkdir(parents=True)
            for kind in (*p.ISOLATED, "user"):
                (root / "proc" / pid / "ns" / kind).symlink_to(f"{kind}:[{salt}]")
        for folder in ("net", "attr"):
            (self.proc / folder).mkdir()
        uid = os.geteuid()
        self.files = {
            self.proc / "status": "".join(f"{k}:\t0000000000000000\n" for k in
                ("CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb")) + f"NoNewPrivs:\t1\nSeccomp:\t2\nUid:\t{uid} {uid} {uid} {uid}\n",
            self.proc / "net/dev": "header\nheader\n    lo: 0 0\n",
            self.proc / "net/route": "header\n",
            self.proc / "attr/current": "system_u:system_r:container_t:s0:c1,c2\0",
            self.proc / "cgroup": f"0::/{scope}\n",
            self.proc / "mountinfo": f"1 0 0:9 / / ro - overlay overlay rw\n2 1 253:0 /x {base} rw - xfs /dev/x rw\n"
                                     "3 1 0:72 /h /etc/hosts ro - tmpfs tmpfs rw\n",
            self.group / "cpu.max": "200000 100000\n", self.group / "memory.max": f"{p.GIB}\n",
            self.group / "memory.swap.max": "0\n", self.group / "pids.max": f"{p.PIDS}\n"}
        for path, text in self.files.items():
            path.write_text(text)
        for target, value in (("podlab.lab.PROC", root / "proc"), ("podlab.CGROUP", root / "cgroup")):
            patcher = patch(target, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_accepts_only_complete_isolation(self):
        proof = self.lab.isolation("shard1")
        self.assertEqual((proof["cpu_quota"], proof["memory_max_bytes"], proof["swap_max_bytes"]), (2, p.GIB, 0))
        self.assertNotIn(CID, str(proof))
        for name, old, new in (("status", "CapEff:\t0000000000000000", "CapEff:\t0000000000000400"),
                               ("status", "NoNewPrivs:\t1", "NoNewPrivs:\t0"), ("status", "Seccomp:\t2", "Seccomp:\t0"),
                               ("dev", "    lo: 0 0\n", "    lo: 0 0\n  eth0: 0 0\n"),
                               ("route", "header\n", "header\neth0 0\n"), ("current", "container_t", "unconfined_t"),
                               ("mountinfo", "/ / ro", "/ / rw"), ("mountinfo", "3 1 0:72 /h /etc/hosts ro", "3 1 0:72 /h /etc/hosts rw"),
                               ("mountinfo", "3 1 0:72", "3 1 253:0"), ("cpu.max", "200000", "max"),
                               ("memory.max", str(p.GIB), "max"), ("memory.swap.max", "0", "max"),
                               ("pids.max", str(p.PIDS), "max"), ("cgroup", CID, OTHER)):
            path = next(f for f in self.files if f.name == name)
            self.assertIn(old, self.files[path])
            path.write_text(self.files[path].replace(old, new))
            with self.subTest(name=name, new=new), self.assertRaises(lab.Unsafe):
                self.lab.isolation("shard1")
            path.write_text(self.files[path])

    def test_shared_namespaces(self):
        for kind in (*p.ISOLATED, "user"):
            link = self.proc / "ns" / kind
            link.unlink()
            link.symlink_to(f"{kind}:[2]")
            with self.subTest(kind=kind), self.assertRaisesRegex(lab.Unsafe, "Shared host namespace"):
                self.lab.isolation("shard1")
            link.unlink()
            link.symlink_to(f"{kind}:[1]")


class Boundary(unittest.TestCase):
    def setUp(self):
        self.journal = p.PodJournal.__new__(p.PodJournal)
        self.clean = dict(containers={"a": "1"}, processes={"b": "2"}, tcp={}, nodes={}, unverifiable=["x"], ambiguous=[])

    def test_changes_block(self):
        log = self.journal
        self.assertTrue(log.complete(self.clean))
        self.assertFalse(log.blocked(log.difference(self.clean, self.clean)))
        for key, value in (("containers", {"a": "restarted"}), ("containers", {}), ("processes", {"b": "2", "c": "3"}),
                           ("tcp", {"d": "4"}), ("nodes", {"e": "5"}), ("unverifiable", []), ("ambiguous", ["y"])):
            with self.subTest(key=key):
                self.assertTrue(log.blocked(log.difference(self.clean, dict(self.clean, **{key: value}))))

    def test_uncertainty_blocks(self):
        self.assertFalse(self.journal.complete({}))
        self.assertFalse(self.journal.complete(dict(self.clean, ambiguous=["unreadable-inventory"])))
        with patch.object(p, "containers", side_effect=lab.Unsafe("engine")):
            self.assertIn("unreadable-inventory", p.protected()["ambiguous"])
        with patch.object(p, "protected", side_effect=[copy.deepcopy(self.clean), dict(self.clean, tcp={"n": "1"}, ambiguous=[])]):
            self.assertFalse(self.journal.complete(self.journal.observe()))

    def test_unapproved_arguments(self):
        import podrun
        for args in ([], ["benchmark"], ["--isolated-lab"], ["--isolated-lab", "all"], ["--isolated-lab", "outage", "x"]):
            with self.assertRaises(lab.Unsafe):
                podrun.main(args)
        self.assertFalse(lab.RUNTIME_ENABLED)

    def test_evidence_is_never_replaced(self):
        import podrun
        with tempfile.TemporaryDirectory() as folder, patch.object(podrun.bench_journal, "ROOT", Path(folder)):
            (Path(folder) / "s7.json").write_text("historical")
            with self.assertRaises(FileExistsError):
                podrun.publish("s7.json", {})
            self.assertEqual((Path(folder) / "s7.json").read_text(), "historical")
