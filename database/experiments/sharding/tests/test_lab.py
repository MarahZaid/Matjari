import os
import signal
import subprocess
import unittest
from unittest.mock import Mock, patch
import lab


class Safety(unittest.TestCase):
    def setUp(self):
        self.guard = patch("lab.subprocess.Popen", side_effect=AssertionError("No processes"))
        self.guard.start()
        self.addCleanup(self.guard.stop)
        self.lab = lab.Lab()
        self.addCleanup(self.lab.close)

    def test_commands(self):
        sockets = set()
        for role in ("baseline", "shard0", "shard1"):
            base = self.lab.prepare(role)
            args = self.lab.command(role, initialize=False)
            self.assertEqual(args[:2], ["/usr/sbin/mysqld", "--no-defaults"])
            self.assertEqual(self.lab.command(role, initialize=True), args + ["--initialize-insecure"])
            for flag in ("--skip-networking", "--mysqlx=OFF", "--skip-log-bin",
                         "--skip-replica-start", "--persisted-globals-load=OFF",
                         "--local-infile=OFF", "--secure-file-priv=NULL"):
                self.assertIn(flag, args)
            for flag, path in (("datadir", "data"), ("tmpdir", "tmp"), ("socket", "run/mysql.sock"),
                               ("log-error", "log/error.log"), ("pid-file", "run/mysql.pid")):
                self.assertIn(f"--{flag}={base}/{path}", args)
            sockets.add(next(a for a in args if a.startswith("--socket=")))
            self.assertFalse(any(a.startswith(("--host", "--port", "--defaults-file", "--user")) for a in args))
        self.assertEqual(len(sockets), 3)

    def test_no_launch_or_unowned_connection(self):
        self.assertFalse(lab.RUNTIME_ENABLED)
        with self.assertRaisesRegex(lab.Unsafe, "disabled"):
            with self.lab.phase(lab.PHASES[0]):
                self.fail()
        with self.assertRaises(lab.Unsafe):
            self.lab.verified_socket("baseline")

    def test_bad_role_and_existing_data(self):
        for role in ("../mysql", "/tmp", "shard2", ""):
            with self.assertRaises(lab.Unsafe):
                self.lab.prepare(role)
        base = self.lab.prepare("baseline")
        (base / "data/existing").touch()
        with self.assertRaises(lab.Unsafe):
            self.lab.command("baseline", initialize=True)
        with self.assertRaises(FileExistsError):
            self.lab.prepare("baseline")

    def test_permissions_and_owner(self):
        base = self.lab.prepare("baseline")
        base.chmod(0o755)
        try:
            with self.assertRaises(lab.Unsafe):
                self.lab.close()
        finally:
            base.chmod(0o700)
        with patch("lab.os.geteuid", return_value=os.geteuid() + 1):
            with self.assertRaises(lab.Unsafe):
                self.lab.close()

    def test_substituted_directory(self):
        base = self.lab.prepare("baseline")
        data = base / "data"
        saved = base / "saved"
        data.rename(saved)
        data.symlink_to(saved)
        try:
            with self.assertRaises(lab.Unsafe):
                self.lab.close()
        finally:
            data.unlink()
            saved.rename(data)

    def test_cleanup_does_not_follow_links(self):
        with lab.Lab() as other:
            target = other.prepare("baseline") / "data/sentinel"
            target.touch()
            (self.lab.prepare("shard0") / "tmp/link").symlink_to(target.parent)
            self.lab.close()
            self.lab.close()
            self.assertTrue(target.is_file())

    def test_stop_timeout_retains_files(self):
        child = Mock()
        child.poll.return_value = None
        child.wait.side_effect = subprocess.TimeoutExpired("mock", 60)
        self.lab._children["baseline"] = child
        try:
            with self.assertRaises(ExceptionGroup):
                self.lab.close()
            self.assertTrue(self.lab._root.exists())
        finally:
            child.poll.return_value = 0

    def test_simulated_phases(self):
        def fake_spawn(role, *, initialize):
            child = Mock()
            child.returncode = 0
            child.wait.return_value = 0
            child.poll.return_value = 0 if initialize else None
            self.lab._children[role] = child
        with patch.object(self.lab, "_spawn", fake_spawn), patch.object(self.lab, "verified_socket"):
            for roles in lab.PHASES:
                with self.lab.phase(roles):
                    self.assertEqual(tuple(self.lab._children), roles)
                    with self.assertRaises(lab.Unsafe):
                        with self.lab.phase(lab.PHASES[1]):
                            self.fail()
                self.assertFalse(self.lab._children)

    def test_interruption(self):
        old = signal.getsignal(signal.SIGTERM)
        with self.assertRaises(InterruptedError):
            with self.lab:
                self.lab._interrupt(signal.SIGTERM, None)
                self.lab._interrupt(signal.SIGTERM, None)
        self.assertFalse(self.lab._root.exists())
        self.assertEqual(signal.getsignal(signal.SIGTERM), old)

    def test_no_inherited_credentials_or_socket(self):
        base = self.lab.prepare("baseline")
        with patch.dict(os.environ, {"MYSQL_UNIX_PORT": "/other/socket", "MYSQL_PWD": "example",
                                    "MYSQL_HOME": "/other", "DB_HOST": "example"}):
            self.assertEqual(self.lab._environment(base),
                             {"HOME": str(base), "TMPDIR": str(base / "tmp"), "PATH": "/usr/bin:/bin"})

    def test_shards_cannot_start_first(self):
        with self.assertRaisesRegex(lab.Unsafe, "Baseline"):
            with self.lab.phase(lab.PHASES[1]):
                self.fail()


class ProcessIdentity(unittest.TestCase):
    """Exercise verification against a fabricated proc tree without opening sockets."""

    def setUp(self):
        import uuid
        self.runtime = lab.Lab()
        self.addCleanup(self.runtime.close)
        self.base = self.runtime.prepare("baseline")
        self.proc = self.base / "proc/123"
        for folder in ("fd", "net"):
            (self.proc / folder).mkdir(parents=True)
        self.child = Mock(pid=123)
        self.child.poll.return_value = None
        self.runtime._children["baseline"] = self.child
        self.executable = self.base / "mock-server"
        self.executable.touch()
        self.patch_value("lab.SERVER", str(self.executable))
        self.patch_value("lab.PROC", self.proc.parent)
        (self.proc / "exe").symlink_to(self.executable)
        (self.proc / "cwd").symlink_to(self.base)
        self.write_stat(123, 42)
        self.runtime._starts["baseline"] = (123, 42)
        self.args = self.runtime.command("baseline", initialize=False)
        self.write_args(self.args)
        (self.base / "run/mysql.pid").write_text("123\n")
        self.sock = self.base / "run/mysql.sock"
        self.sock.touch()
        self.listener(678)
        for family in ("tcp", "tcp6"):
            (self.proc / "net" / family).write_text("header\n")
        identity = uuid.uuid4()
        self.runtime._uuids["baseline"] = identity
        (self.base / "data/auto.cnf").write_text(f"server-uuid={identity}\n")

    def patch_value(self, name, value):
        patcher = patch(name, value)
        patcher.start()
        self.addCleanup(patcher.stop)

    def write_stat(self, pid, ticks):
        fields = ["S", str(os.getpid())] + ["0"] * 17 + [str(ticks), "0"]
        (self.proc / "stat").write_text(f"{pid} (test ) server) " + " ".join(fields))

    def write_args(self, args):
        (self.proc / "cmdline").write_bytes(b"\0".join(map(os.fsencode, args)) + b"\0")

    def listener(self, inode):
        (self.proc / "net/unix").write_text(f"0: 2 0 00010000 0001 01 {inode} {self.sock}\n")
        fd = self.proc / "fd/3"
        fd.unlink(missing_ok=True)
        fd.symlink_to(f"socket:[{inode}]")

    def verify(self, endpoint=(1, 2)):
        with patch("lab.socket_key", return_value=endpoint):
            return self.runtime.verified_socket("baseline")

    def test_launch_directory_and_private_datadir(self):
        self.assertEqual(self.verify(), self.sock)
        cwd = self.proc / "cwd"
        cwd.unlink()
        cwd.symlink_to(self.base / "data")
        self.assertEqual(self.verify(), self.sock)
        cwd.unlink()
        cwd.symlink_to(self.base / "tmp")
        with self.assertRaisesRegex(lab.Unsafe, "working directory"):
            self.verify()

    def test_identity_mismatch(self):
        # Use real file identities in the fake proc tree, including a same-name impostor.
        expected = self.base / "vendor/bin/mysqld"
        expected.parent.mkdir(parents=True)
        expected.touch()
        other = self.base / "other/bin/mysqld"
        other.parent.mkdir(parents=True)
        other.touch()
        link = self.proc / "exe"
        with patch.object(lab, "SERVER", str(expected)):
            self.write_args(self.runtime.command("baseline", initialize=False))
            link.unlink()
            link.symlink_to(expected)
            self.assertEqual(self.verify(), self.sock)
            link.unlink()
            link.symlink_to(other)
            with self.assertRaisesRegex(lab.Unsafe, "Wrong server process"):
                self.verify()

    def test_missing_server_executable_fails_closed(self):
        with patch.object(lab, "SERVER", str(self.base / "missing-server")):
            with self.assertRaises(FileNotFoundError):
                self.verify()

    def test_substituted_executable(self):
        (self.proc / "exe").unlink()
        (self.proc / "exe").symlink_to(self.sock)
        with self.assertRaisesRegex(lab.Unsafe, "Wrong server process"):
            self.verify()

    def test_unexpected_flags_or_datadir(self):
        for args in (self.args + ["--port=1234"], [arg if not arg.startswith("--datadir=")
                     else "--datadir=/unexpected" for arg in self.args]):
            self.write_args(args)
            with self.assertRaisesRegex(lab.Unsafe, "Unexpected arguments"):
                self.verify()

    def test_pid_and_start_time(self):
        for pid, ticks in ((123, 43), (124, 42)):
            self.write_stat(pid, ticks)
            with self.assertRaisesRegex(lab.Unsafe, "process"):
                self.verify()
        self.write_stat(123, 42)
        (self.base / "run/mysql.pid").write_text("124")
        with self.assertRaisesRegex(lab.Unsafe, "Wrong PID"):
            self.verify()

    def test_regular_file_cannot_impersonate_socket(self):
        with self.assertRaisesRegex(lab.Unsafe, "Wrong socket"):
            self.runtime.verified_socket("baseline")

    def test_listener_replacement(self):
        self.verify()
        with self.assertRaisesRegex(lab.Unsafe, "Changed socket"):
            self.verify((1, 3))
        self.listener(679)
        with self.assertRaisesRegex(lab.Unsafe, "Changed socket"):
            self.verify()

    def test_unowned_listener_and_cleanup(self):
        root = self.runtime._root
        (self.proc / "fd/3").unlink()
        with self.assertRaisesRegex(lab.Unsafe, "Listener does not belong"):
            with self.runtime:
                self.verify()
        self.child.terminate.assert_called_once_with()
        self.child.wait.assert_called_once_with(timeout=60)
        self.assertFalse(root.exists())

    def test_tcp_and_uuid_rejected(self):
        tcp = self.proc / "net/tcp"
        tcp.write_text("header\n" + "0 " * 9 + "678\n")
        with self.assertRaisesRegex(lab.Unsafe, "TCP"):
            self.verify()
        tcp.write_text("header\n")
        self.runtime._uuids.clear()
        with self.assertRaisesRegex(lab.Unsafe, "UUID"):
            self.verify()

    def intercept_fd(self, action):
        real = os.readlink
        calls = Mock(side_effect=action)

        def readlink(path, *args, **kwargs):
            if lab.Path(path).parent == self.proc / "fd":
                calls()
            return real(path, *args, **kwargs)

        self.patch_value("lab.os.readlink", readlink)
        return calls

    def test_disappearing_fd_requires_fresh_complete_scan(self):
        calls = self.intercept_fd([FileNotFoundError(), None])
        self.assertEqual(self.verify(), self.sock)
        self.assertEqual(calls.call_count, 2)

    def test_partial_listener_not_carried_forward(self):
        (self.proc / "fd/19").symlink_to("socket:[678]")
        def vanish():
            for fd in (self.proc / "fd").iterdir():
                fd.unlink()
            raise FileNotFoundError
        # Remove both links when the second read fails, after seeing the target.
        calls = self.intercept_fd(None)
        calls.side_effect = lambda: vanish() if calls.call_count == 2 else None
        with self.assertRaisesRegex(lab.Unsafe, "Listener does not belong"):
            self.verify()

    def test_fd_exhaustion_and_cleanup(self):
        root = self.runtime._root
        calls = self.intercept_fd(FileNotFoundError())
        with self.assertRaisesRegex(lab.Unsafe, "Incomplete descriptor snapshot"):
            with self.runtime:
                self.verify()
        self.assertEqual(calls.call_count, 3)
        self.child.terminate.assert_called_once_with()
        self.assertFalse(root.exists())

    def test_fd_deadline(self):
        calls = self.intercept_fd(FileNotFoundError())
        with patch("lab.time.monotonic", side_effect=[0, 0, 0, 1]), \
                self.assertRaisesRegex(lab.Unsafe, "timed out"):
            self.verify()
        self.assertEqual(calls.call_count, 1)

    def test_fd_errors_propagate(self):
        calls = self.intercept_fd([PermissionError(), OSError(5, "I/O error")])
        with self.assertRaises(PermissionError):
            self.verify()
        with self.assertRaises(OSError) as error:
            self.verify()
        self.assertEqual(error.exception.errno, 5)
        self.assertEqual(calls.call_count, 2)

    def test_missing_fd_directory_is_not_retried(self):
        (self.proc / "fd").rename(self.proc / "gone")
        with self.assertRaises(FileNotFoundError):
            self.verify()
        self.assertEqual(self.child.poll.call_count, 1)

    def reject_change(self, change, message):
        def disappear():
            change()
            raise FileNotFoundError
        calls = self.intercept_fd(disappear)
        with self.assertRaisesRegex(lab.Unsafe, message):
            self.verify()
        self.assertEqual(calls.call_count, 1)

    def test_exit_before_retry(self):
        self.reject_change(lambda: setattr(self.child.poll, "return_value", 1), "No live")

    def test_start_change_before_retry(self):
        self.reject_change(lambda: self.write_stat(123, 43), "Changed process")

    def test_listener_change_before_retry(self):
        self.reject_change(lambda: self.listener(679), "Changed process, socket or listener")

    def test_other_process_owns_listener(self):
        other = self.proc.parent / "124/fd"
        other.mkdir(parents=True)
        (self.proc / "fd/3").rename(other / "3")
        (self.proc / "fd/3").symlink_to("socket:[679]")
        calls = self.intercept_fd([None])
        with self.assertRaisesRegex(lab.Unsafe, "Listener does not belong"):
            self.verify()
        self.assertEqual(calls.call_count, 1)

    def test_executable_change_before_retry(self):
        def replace():
            exe = self.proc / "exe"
            exe.unlink()
            exe.symlink_to(self.sock)
        self.reject_change(replace, "Wrong server process")

    def test_parent_change_before_retry(self):
        def reparent():
            path = self.proc / "stat"
            path.write_text(path.read_text().replace(f"S {os.getpid()} ", "S 0 "))
        self.reject_change(reparent, "Invalid child process metadata")

    def test_socket_replaced_before_retry(self):
        calls = self.intercept_fd([FileNotFoundError()])
        with patch("lab.socket_key", side_effect=[(1, 2), (1, 3)]), \
                self.assertRaisesRegex(lab.Unsafe, "Changed process, socket or listener"):
            self.runtime.verified_socket("baseline")
        self.assertEqual(calls.call_count, 1)
