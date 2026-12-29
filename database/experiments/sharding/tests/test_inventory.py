"""Fabricated procfs and isolated journal tests only."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import bench_journal as journal
import host_inventory as h


class Inventory(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=journal.ROOT)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.proc = self.root / "proc"
        net = self.proc / "self/net"
        net.mkdir(parents=True)
        (self.proc/"net").symlink_to("self/net")
        for pid in ("self", "1", "2", "123"):
            ns = self.proc/pid/"ns"
            ns.mkdir(parents=True)
            for kind in ("pid", "net", "mnt"):
                (ns/kind).symlink_to(kind + ":[123]")
        (self.proc/"self/stat").write_text(str(os.getpid())+" (fake)")
        (self.proc/"self/mountinfo").write_text("1 0 0:1 / /proc rw - proc proc rw")
        (self.proc/"2/stat").write_text("2 (kthreadd) S 0 0 0 0 0 2097152")
        for pid in ("1","2"):
            (self.proc/pid/"comm").write_text("init" if pid=="1" else "kthreadd")
        (net/"unix").write_text("Num RefCount Protocol Flags Type St Inode Path\n")
        for family in ("tcp", "tcp6"):
            (net/family).write_text("sl local_address st inode\n")
        self.tcp = net/"tcp"
        self.tcp.write_text("sl local_address st inode\n0: 0100007F:0CEA 0 0A 0 0 0 0 0 51\n")
        self.server = self.proc/"123"
        (self.server/"fd").mkdir(parents=True)
        (self.server/"comm").write_text("mysqld")
        (self.server/"stat").write_text("123 (mysqld) S " + "0 "*18 + "777")
        (self.server/"status").write_text("Uid: 42 42 42 42")
        (self.server/"exe").symlink_to(self.server/"comm")
        (self.server/"fd/4").symlink_to("socket:[51]")
        for mod, key, path in [(h,"PROC",self.proc), (h,"RUN",self.root/"run"),
                               (h,"DEFAULT_SOCKET",self.root/"mysql.sock"), (journal,"ROOT",self.root)]:
            p = patch.object(mod,key,path)
            p.start()
            self.addCleanup(p.stop)
        self.before = h.inventory()
        self.assertFalse(self.before["ambiguous"])

    def test_unrelated(self):
        (self.proc/"456").mkdir()
        (self.proc/"456/comm").write_text("unrelated")
        self.assertFalse(h.blocked(h.changes(self.before,h.inventory())))
        self.assertNotIn(str(self.root),json.dumps(self.before))

    def test_reused_pid(self):
        path = self.server/"stat"
        path.write_text(path.read_text().replace("777","888"))
        self.assertEqual(h.changes(self.before,h.inventory())["processes"]["changed"], [h.token("123")])

    def test_disappearance(self):
        (self.server/"comm").write_text("other")
        self.assertTrue(h.changes(self.before,h.inventory())["processes"]["disappeared"])

    def test_foreign_mysql(self):
        (self.proc/"456").mkdir()
        (self.proc/"456/comm").write_text("mysqld")
        delta = h.changes(self.before,h.inventory())
        self.assertTrue(h.blocked(delta))
        self.assertEqual(delta["processes"]["appeared"], [h.token("456")])
        self.assertTrue(delta["ambiguous"])
        self.assertFalse(delta["tcp"]["changed"])

    def test_missing_executable(self):
        (self.server/"exe").unlink()
        self.assertTrue(h.inventory()["ambiguous"])

    def test_listener_owner_lost(self):
        (self.server/"fd/4").unlink()
        self.assertTrue(h.inventory()["ambiguous"])

    def test_tcp_changed(self):
        self.tcp.write_text(self.tcp.read_text().replace("51","52"))
        self.assertTrue(h.changes(self.before,h.inventory())["tcp"]["changed"])

    def test_unix_replaced(self):
        a = dict(self.before, unix={"x":{"inode":"1","filesystem":"a"}})
        b = dict(self.before, unix={"x":{"inode":"1","filesystem":"b"}})
        self.assertEqual(h.changes(a,b)["unix"]["changed"], ["x"])

    def test_unstable(self):
        with patch.object(h,"scan",side_effect=[self.before,dict(self.before,tcp={})]):
            self.assertIn("unstable-inventory", h.inventory()["ambiguous"])

    def test_interrupt_and_recovery(self):
        log = journal.Journal()
        log.invalid(stage="first")
        with patch("bench_journal.os.link",side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            log.invalid(stage="second")
        files = list(log.folder.iterdir())
        self.assertEqual(len(files),1)
        record = json.loads(files[0].read_text())
        self.assertEqual(record["status"],"INVALID")
        self.assertFalse(record["publishable"])
        log.fail()
        self.assertFalse((log.folder/"PASSED.json").exists())

    def test_no_clobber(self):
        log = journal.Journal()
        target = log.folder/"000-INVALID.json"
        target.write_text("protected")
        with self.assertRaises(FileExistsError):
            log.invalid(stage="first")
        self.assertEqual(target.read_text(),"protected")
        with self.assertRaises(ValueError):
            log.promote({})

    def empty_host(self):
        (self.server/"comm").write_text("unrelated")
        self.tcp.write_text("sl local_address st inode\n")
        return h.inventory()

    def test_empty_without_scope_is_unsafe(self):
        raw = dict(processes={}, tcp={}, unix={}, ambiguous=[])
        self.assertTrue(h.blocked(h.changes(raw, raw)))
        self.assertTrue(h.blocked(raw))

    def test_verified_empty(self):
        scan = self.empty_host()
        self.assertEqual(scan["visibility"], "verified-empty")
        self.assertFalse(h.blocked(h.changes(scan, scan)))

    def test_foreign_node_without_listener(self):
        from types import SimpleNamespace
        import stat
        self.empty_host()
        real = Path.lstat
        def metadata(path):
            if path == h.DEFAULT_SOCKET:
                return SimpleNamespace(st_mode=stat.S_IFSOCK, st_dev=11, st_ino=12, st_uid=99999)
            return real(path)
        with patch.object(Path,"lstat",metadata):
            scan = h.inventory()
        self.assertEqual(len(scan["nodes"]),1)
        self.assertFalse(scan["processes"])
        self.assertTrue(h.blocked(h.changes(scan, scan)))

    def test_pid_and_network_restrictions(self):
        self.empty_host()
        for kind in ("pid","net","mnt"):
            link = self.proc/"self/ns"/kind
            with self.subTest(kind=kind):
                link.unlink()
                link.symlink_to(kind+":[789]")
                self.assertFalse(h.complete(h.inventory()))
                link.unlink()
                link.symlink_to(kind+":[123]")

    def test_no_kernel_anchor(self):
        self.empty_host()
        (self.proc/"2/stat").unlink()
        self.assertFalse(h.complete(h.inventory()))

    def test_hidden_proc_mount(self):
        self.empty_host()
        (self.proc/"self/mountinfo").write_text("1 0 0:1 / /proc rw - proc proc rw,hidepid=2")
        self.assertFalse(h.complete(h.inventory()))

    def test_truncated_network_table(self):
        self.empty_host()
        (self.proc/"net/unix").write_text("truncated")
        self.assertFalse(h.complete(h.inventory()))

    def test_orphan_process(self):
        self.tcp.write_text("sl local_address st inode\n")
        self.assertIn("process-listener-conflict", h.inventory()["ambiguous"])

    def test_stable_verified_service(self):
        self.assertTrue(h.complete(self.before))
        self.assertEqual(self.before["visibility"], "verified")
        self.assertFalse(h.blocked(h.changes(self.before,h.inventory())))

    def test_lost_scope_at_transition(self):
        log = journal.Journal()
        with patch.object(Path,"glob",return_value=[]):
            log.boundary("preflight")
            (self.proc/"self/ns/net").unlink()
            with self.assertRaises(journal.lab.Unsafe):
                log.boundary("baseline")
        self.assertEqual(log.verified, ["preflight"])
        self.assertTrue(log.closed)
        self.assertFalse((log.folder/"PASSED.json").exists())

    def test_blocked_before_phase(self):
        import bench_smoke as live
        self.empty_host()
        (self.proc/"self/ns/pid").unlink()
        with patch.object(live.sys,"argv",["bench_smoke.py","--approved-s5b-smoke"]), \
                patch.object(live.e,"inputs",return_value=(live.evidence(),None,None)), \
                patch.object(live.shards,"preflight_data"), patch.object(live.smoke,"preflight"), \
                patch.object(Path,"glob",return_value=[]), patch.object(live,"phase") as phase, \
                patch.object(live.lab,"Lab",side_effect=AssertionError), self.assertRaises(live.lab.Unsafe):
            live.main()
        phase.assert_not_called()
        self.assertFalse(live.lab.RUNTIME_ENABLED)
        files = list(self.root.glob("s5b-*/*"))
        self.assertEqual(len(files),1)
        record = json.loads(files[0].read_text())
        self.assertEqual(record["status"],"INVALID")
        self.assertFalse(record["delta"]["complete"])
        self.assertFalse(record["publishable"])

    def test_phase_requires_verified_scope(self):
        import bench_smoke as live
        log = journal.Journal()
        with patch.object(live.lab,"Lab",side_effect=AssertionError):
            for name in ("baseline","shards"):
                with self.assertRaises(journal.lab.Unsafe):
                    live.phase(name, None, None, log)

    def test_invalid_process_stat(self):
        statfile = self.server/"stat"
        statfile.write_text(statfile.read_text().replace("123 (","124 ("))
        self.assertFalse(h.complete(h.inventory()))

    def test_other_process_net_namespace(self):
        link = self.server/"ns/net"
        link.unlink()
        link.symlink_to("net:[777]")
        self.assertFalse(h.complete(h.inventory()))

    def test_reconciled_unix_endpoint(self):
        from types import SimpleNamespace
        import stat
        path = h.DEFAULT_SOCKET
        (self.proc/"net/unix").write_text(
            "Num RefCount Protocol Flags Type St Inode Path\n0: 2 0 00010000 0001 01 52 "+str(path)+"\n")
        (self.server/"fd/5").symlink_to("socket:[52]")
        real = Path.lstat
        def metadata(p):
            if p == path:
                return SimpleNamespace(st_mode=stat.S_IFSOCK, st_dev=11, st_ino=12, st_uid=42)
            return real(p)
        with patch.object(Path,"lstat",metadata):
            self.assertTrue(h.complete(h.inventory()))
            (self.server/"fd/5").unlink()
            self.assertFalse(h.complete(h.inventory()))
