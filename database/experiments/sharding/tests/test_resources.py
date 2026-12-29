"""Fabricated cgroup v2 trees. No host limits are read."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import bench_smoke as live
import lab
import resources as r

GIB = 1 << 30


class Limits(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.proc, self.top = root / "proc", root / "cgroup"
        (self.proc / "self").mkdir(parents=True)
        self.top.mkdir()
        self.member("/user.slice/app.scope")
        self.mount("/")
        self.put(self.top, controllers="cpuset cpu io memory", subtree_control="cpu memory")
        self.slice = self.level(self.top / "user.slice", "cpu memory", subtree="memory")
        # Same shape as the Rocky Linux session: cpu is not delegated to the leaf.
        self.leaf = self.level(self.slice / "app.scope", "memory")
        patcher = patch.object(r, "PROC", self.proc)
        patcher.start()
        self.addCleanup(patcher.stop)

    def member(self, path):
        (self.proc / "self/cgroup").write_text(f"0::{path}\n")

    def mount(self, root, extra=""):
        (self.proc / "self/mountinfo").write_text(
            f"22 1 0:21 / /proc rw shared:5 - proc proc rw\n"
            f"42 40 0:29 {root} {self.top} rw,nosuid shared:7 - cgroup2 cgroup2 rw\n" + extra)

    def put(self, path, controllers, subtree_control):
        (path / "cgroup.controllers").write_text(controllers + "\n")
        (path / "cgroup.subtree_control").write_text(subtree_control + "\n")

    def level(self, path, controllers, subtree="", memory="max", high="max", current=GIB, cpu="max 100000"):
        path.mkdir()
        self.put(path, controllers, subtree)
        (path / "cgroup.type").write_text("domain\n")
        if "memory" in controllers:
            for name, value in (("max", memory), ("high", high), ("current", current)):
                (path / f"memory.{name}").write_text(f"{value}\n")
        if "cpu" in controllers:
            (path / "cpu.max").write_text(cpu + "\n")
        return path

    def test_verified_unlimited(self):
        self.assertEqual(r.limits(), dict(memory_headroom=None, cpus=None, levels=2))

    def test_inherited_limits(self):
        (self.slice / "cpu.max").write_text("150000 100000\n")
        (self.slice / "memory.max").write_text(str(6 * GIB))
        (self.leaf / "memory.max").write_text(str(8 * GIB))
        self.assertEqual(r.limits(), dict(memory_headroom=5 * GIB, cpus=1.5, levels=2))
        (self.leaf / "memory.high").write_text(str(3 * GIB))
        self.assertEqual(r.limits()["memory_headroom"], 2 * GIB)
        (self.leaf / "memory.max").write_text("0")
        self.assertEqual(r.limits()["memory_headroom"], 0)

    def test_missing_is_not_unlimited(self):
        (self.leaf / "memory.max").write_text(str(4 * GIB))
        for path in (self.leaf / "memory.max", self.leaf / "memory.high", self.leaf / "memory.current",
                     self.slice / "cpu.max", self.leaf / "cgroup.controllers", self.top / "cgroup.subtree_control",
                     self.proc / "self/cgroup", self.proc / "self/mountinfo"):
            saved = path.read_text()
            path.unlink()
            with self.subTest(path=path.name), self.assertRaisesRegex(lab.Unsafe, "unreadable"):
                r.limits()
            path.write_text(saved)
        self.assertEqual(r.limits()["levels"], 2)

    def test_unreadable(self):
        with patch.object(Path, "read_text", side_effect=PermissionError), self.assertRaises(lab.Unsafe):
            r.limits()

    def test_contradictory_controllers(self):
        (self.leaf / "cpu.max").write_text("max 100000")
        with self.assertRaisesRegex(lab.Unsafe, "Inconsistent cpu"):
            r.limits()
        self.put(self.leaf, "cpu memory", "")
        with self.assertRaisesRegex(lab.Unsafe, "Inconsistent cgroup"):
            r.limits()

    def test_malformed_values(self):
        for path, values in ((self.slice / "cpu.max", ("", "max", "0 100000", "5 0", "-1 100000")),
                             (self.leaf / "memory.max", ("", "-1", "lots"))):
            saved = path.read_text()
            for value in values:
                path.write_text(value)
                with self.subTest(value=value), self.assertRaisesRegex(lab.Unsafe, "Invalid"):
                    r.limits()
            path.write_text(saved)

    def test_hierarchies(self):
        for text in ("4:memory:/x\n0::/user.slice\n", "1:name=systemd:/\n", "", "0::/../other\n", "0::/gone (deleted)\n"):
            (self.proc / "self/cgroup").write_text(text)
            with self.subTest(text=text), self.assertRaises(lab.Unsafe):
                r.limits()

    def test_mounts(self):
        self.mount("/", f"43 40 0:29 / {self.top}2 rw - cgroup2 cgroup2 rw\n")
        with self.assertRaisesRegex(lab.Unsafe, "ambiguous"):
            r.limits()
        self.mount("/elsewhere")
        with self.assertRaisesRegex(lab.Unsafe, "not mounted"):
            r.limits()

    def test_container_namespace_hides_ancestors(self):
        (self.top / "cgroup.type").write_text("domain\n")
        with self.assertRaisesRegex(lab.Unsafe, "Ancestor"):
            r.limits()

    def test_moved_process(self):
        with patch.object(r, "membership", side_effect=["/user.slice/app.scope"] * 2 + ["/other"]), \
                self.assertRaisesRegex(lab.Unsafe, "moved"):
            r.limits()

    def test_benchmark_applies_inherited_limits(self):
        with patch("bench_smoke.shutil.disk_usage") as usage, \
                patch("bench_smoke.os.sched_getaffinity", return_value=set(range(8))), \
                patch.object(live.resources, "available_memory", return_value=8 * GIB):
            usage.return_value.free = 8 * GIB
            for low in (dict(memory_headroom=3 * GIB, cpus=None), dict(memory_headroom=None, cpus=1.5)):
                with patch.object(live.resources, "limits", return_value=low), \
                        self.assertRaisesRegex(lab.Unsafe, "Insufficient smoke headroom"):
                    live.environment()
            with patch.object(live.resources, "limits", side_effect=lab.Unsafe("unverified")), \
                    self.assertRaisesRegex(lab.Unsafe, "unverified"):
                live.environment()
