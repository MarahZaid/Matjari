"""Private Linux MySQL lab. Launch is gated by the S3A smoke entry point."""

from contextlib import contextmanager
import os
from pathlib import Path
import shutil
import signal
import stat
import subprocess
import tempfile
import time
import uuid

RUNTIME_ENABLED = False
SERVER = "/usr/sbin/mysqld"
PROC = Path("/proc")
FD_ATTEMPTS = 3
FD_TIMEOUT = 1.0
PHASES = (("baseline",), ("shard0", "shard1"))
PREFIX = "matjari-t06-sharding-"


class Unsafe(RuntimeError):
    pass


def require(condition, message):
    if not condition:
        raise Unsafe(message)


def private(path):
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and stat.S_IMODE(info.st_mode) == 0o700 and path.resolve() == path,
            f"Untrusted directory {path}")
    return info.st_dev, info.st_ino


def regular(path):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1
            and info.st_uid == os.geteuid(), f"Untrusted file {path}")
    return path.read_text()


def process_key(proc, pid, parent=None):
    # Linux stat field 22 is starttime. The parenthesized comm can contain spaces and ')'.
    head, sep, tail = (proc / "stat").read_text().rpartition(")")
    fields = tail.split()
    require(sep and head.startswith(f"{pid} (") and len(fields) >= 20
            and fields[1] == str(parent or os.getpid()) and fields[19].isdecimal(),
            "Invalid child process metadata")
    return pid, int(fields[19])


def socket_key(sock):
    info = sock.lstat()
    require(stat.S_ISSOCK(info.st_mode) and info.st_uid == os.geteuid(), "Wrong socket")
    return info.st_dev, info.st_ino


class Lab:
    def __init__(self, *, shards_only=False):
        self._shards_only = shards_only
        self._root = Path(tempfile.mkdtemp(prefix=PREFIX, dir="/tmp"))
        self._dirs = {self._root: private(self._root)}
        self._anchor = os.open(self._root, os.O_DIRECTORY | os.O_NOFOLLOW)
        self._children = {}
        self._starts = {}
        self._listeners = {}
        self._used = set()
        self._initialized = set()
        self._uuids = {}
        self._closed = False
        self.exits = {}
        self._interrupted = False
        self._handlers = {}

    def _interrupt(self, signum, frame):
        # Defer interruption until a created process has been registered.
        self._interrupted = True

    def __enter__(self):
        self._check()
        require(not self._handlers, "Already entered")
        for sig in (signal.SIGINT, signal.SIGTERM):
            self._handlers[sig] = signal.signal(sig, self._interrupt)
        return self

    def __exit__(self, *exc):
        try:
            self.close()
        finally:
            for sig, handler in self._handlers.items():
                signal.signal(sig, handler)
            self._handlers.clear()
        if self._interrupted and exc[0] is None:
            raise InterruptedError("Lab interrupted")

    def _check(self):
        require(not self._closed and self._root.parent == Path("/tmp")
                and self._root.name.startswith(PREFIX), "Invalid runtime root")
        require(os.path.samestat(os.fstat(self._anchor), self._root.lstat()),
                "Runtime directory replaced")
        for path, identity in self._dirs.items():
            require(private(path) == identity, "Directory replaced")

    def prepare(self, role):
        self._check()
        require(role in (PHASES[1] if self._shards_only else PHASES[0] + PHASES[1]), "Forbidden role")
        base = self._root / role
        for path in (base, base / "data", base / "tmp", base / "run", base / "log"):
            path.mkdir(mode=0o700, exist_ok=False)
            self._dirs[path] = private(path)
        return base

    def command(self, role, *, initialize):
        self._check()
        require(role in (PHASES[1] if self._shards_only else PHASES[0] + PHASES[1]), "Forbidden role")
        base = self._root / role
        require(base / "log" in self._dirs, "Unprepared role")
        sock = base / "run/mysql.sock"
        require(len(bytes(sock)) < 108, "Socket path too long")
        args = [SERVER, "--no-defaults", "--persisted-globals-load=OFF",
                "--skip-networking", "--mysqlx=OFF", "--skip-log-bin",
                "--skip-replica-start", "--local-infile=OFF", "--secure-file-priv=NULL",
                "--event-scheduler=OFF", "--symbolic-links=0",
                f"--datadir={base}/data", f"--tmpdir={base}/tmp",
                f"--socket={sock}", f"--pid-file={base}/run/mysql.pid",
                f"--log-error={base}/log/error.log",
                "--innodb-buffer-pool-size=" + ("1G" if role == "baseline" else "512M")]
        if initialize:
            require(not any((base / "data").iterdir()), "Initialization requires empty data")
            args.append("--initialize-insecure")
        return args

    def _spawn(self, role, *, initialize):
        require(RUNTIME_ENABLED, "Runtime disabled outside S3A")
        require(self._handlers and not self._interrupted, "Inactive or interrupted lab")
        require(os.geteuid() != 0 and role not in self._children, "Unsafe process owner")
        require(initialize == (role not in self._initialized), "Unexpected initialization state")
        args = self.command(role, initialize=initialize)
        base = self._root / role
        binary = Path(SERVER).stat()
        require(stat.S_ISREG(binary.st_mode) and binary.st_uid == 0
                and not binary.st_mode & 0o022, "Untrusted binary")
        require(not any((base / "run").iterdir()), "Unexpected runtime files")
        self._children[role] = subprocess.Popen(
            args, cwd=base, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, start_new_session=True, close_fds=True,
            env=self._environment(base))
        if not initialize:
            pid = self._children[role].pid
            self._starts[role] = process_key(PROC / str(pid), pid)

    @staticmethod
    def _environment(base):
        return {"HOME": str(base), "TMPDIR": str(base / "tmp"), "PATH": "/usr/bin:/bin"}

    # Identity rules for a directly spawned child. podlab.py supplies the container rules.
    def _key(self, proc, child):
        return process_key(proc, child.pid)

    def _is_server(self, proc):
        return os.path.samefile(proc / "exe", SERVER)

    def _recorded_pid(self, child):
        return str(child.pid)

    def _listener_identity(self, role):
        self._check()
        if self._interrupted:
            raise InterruptedError("Interrupted lab")
        child = self._children.get(role)
        require(child is not None and child.poll() is None, "No live owned child")
        base = self._root / role
        proc = PROC / str(child.pid)
        require(proc.stat().st_uid == os.geteuid() and self._is_server(proc),
                "Wrong server process")
        require(self._key(proc, child) == self._starts.get(role), "Changed process identity")
        expected = self.command(role, initialize=False)
        require((proc / "cmdline").read_bytes().split(b"\0") ==
                [os.fsencode(arg) for arg in expected] + [b""], "Unexpected arguments")
        # Popen starts in base. A server chdir into the private datadir is also safe.
        # Exact argv above and the same-session metadata probe enforce the actual datadir.
        require((proc / "cwd").resolve(strict=True) in (base, base / "data"),
                "Unexpected process working directory")
        require(regular(base / "run/mysql.pid").strip() == self._recorded_pid(child), "Wrong PID")
        sock = base / "run/mysql.sock"
        endpoint = socket_key(sock)
        rows = [line.split() for line in (proc / "net/unix").read_text().splitlines()
                if line.split()[-1:] == [str(sock)] and line.split()[3] == "00010000"]
        require(len(rows) == 1 and rows[0][3:6] == ["00010000", "0001", "01"],
                "Missing or ambiguous Unix listener")
        target = f"socket:[{rows[0][6]}]"
        require(self._listeners.get(role, (endpoint, target)) == (endpoint, target),
                "Changed socket or listener")
        return child, proc, base, sock, endpoint, target

    def verified_socket(self, role):
        """Only a vanished fd link permits a fresh, independently verified scan."""
        deadline = time.monotonic() + FD_TIMEOUT

        def check_budget():
            require(time.monotonic() < deadline, "Descriptor verification timed out")

        pinned = None
        for attempt in range(FD_ATTEMPTS):
            check_budget()
            current = self._listener_identity(role)
            if pinned is None:
                pinned = current
            require(current == pinned, "Changed process, socket or listener during scan")
            child, proc, base, sock, endpoint, target = current
            handles = set()
            for fd in (proc / "fd").iterdir():
                check_budget()
                try:
                    link = os.readlink(fd)
                except FileNotFoundError as error:
                    # Never combine partial scans, even if the listener was seen.
                    if attempt + 1 == FD_ATTEMPTS:
                        raise Unsafe("Incomplete descriptor snapshot") from error
                    break
                handles.add(link)
            else:
                check_budget()
                require(target in handles, "Listener does not belong to child")
                break
        else:
            raise Unsafe("No complete descriptor snapshot")
        for family in ("tcp", "tcp6"):
            for line in (proc / "net" / family).read_text().splitlines()[1:]:
                require(f"socket:[{line.split()[9]}]" not in handles, "Unexpected TCP socket")
        ids = [line.split("=", 1)[1] for line in regular(base / "data/auto.cnf").splitlines()
               if line.startswith("server-uuid=")]
        require(len(ids) == 1, "Missing server UUID")
        identity = uuid.UUID(ids[0])
        require(identity.int and self._uuids.get(role) == identity
                and len(set(self._uuids.values())) == len(self._uuids), "UUID mismatch")
        require(self._listener_identity(role) == pinned, "Changed listener after scan")
        check_budget()
        require(socket_key(sock) == endpoint and
                self._listeners.setdefault(role, (endpoint, target)) == (endpoint, target),
                "Changed socket or listener")
        require(child.poll() is None and self._key(proc, child) == self._starts[role],
                "Child exited or changed")
        return sock

    def _stop(self, role):
        child = self._children[role]
        # Only foreground Popen children, never a PID read from disk.
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=60)
        self.exits[role] = child.returncode
        del self._children[role]

    @contextmanager
    def phase(self, roles):
        self._check()
        require(roles in PHASES and not self._children and not self._used.intersection(roles),
                "Invalid, overlapping or repeated phase")
        if self._shards_only:
            require(roles == PHASES[1], "Only the shard pair is authorized")
        elif roles == PHASES[1]:
            require("baseline" in self._used, "Baseline must finish first")
        try:
            for role in roles:
                self.prepare(role)
                self._spawn(role, initialize=True)
                require(self._children[role].wait(timeout=120) == 0, "Initialization failed")
                self._stop(role)
                self._check()
                # Pin the initialized UUID before starting the foreground server.
                config = self._root / role / "data/auto.cnf"
                if not os.path.lexists(config):
                    with config.open("x") as file:
                        file.write(f"[auto]\nserver-uuid={uuid.uuid4()}\n")
                values = [line.partition("=")[2] for line in regular(config).splitlines()
                          if line.startswith("server-uuid=")]
                require(len(values) == 1, "Missing initialization UUID")
                identity = uuid.UUID(values[0])
                require(identity.int and identity not in self._uuids.values(), "Duplicate UUID")
                self._uuids[role] = identity
                self._initialized.add(role)
                self._spawn(role, initialize=False)
                deadline = time.monotonic() + 60
                while True:
                    try:
                        self.verified_socket(role)
                        break
                    except FileNotFoundError:
                        if self._interrupted or time.monotonic() >= deadline or self._children[role].poll() is not None:
                            raise
                        time.sleep(0.1)
            yield self
        finally:
            self._stop_all()
        self._check()
        require(shutil.rmtree.avoids_symlink_attacks, "Unsafe deletion platform")
        for role in roles:
            base = self._root / role
            require(self.exits[role] == 0 and not os.path.lexists(base / "run/mysql.sock")
                    and not os.path.lexists(base / "run/mysql.pid"), "Unclean server exit")
            shutil.rmtree(base)
            self._dirs = {p: info for p, info in self._dirs.items() if not p.is_relative_to(base)}
            require(not os.path.lexists(base), "Role directory remains")
        require(not any(self._root.iterdir()), "Unexpected runtime files")
        self._used.update(roles)

    def _stop_all(self):
        errors = []
        for role in list(self._children):
            try:
                self._stop(role)
            except Exception as exc:
                errors.append(exc)
        if errors:
            raise ExceptionGroup("Retaining runtime for unfinished children", errors)

    def close(self):
        if self._closed:
            return
        self._stop_all()
        self._check()
        require(shutil.rmtree.avoids_symlink_attacks, "Unsafe deletion platform")
        shutil.rmtree(self._root)
        os.close(self._anchor)
        self._closed = True
