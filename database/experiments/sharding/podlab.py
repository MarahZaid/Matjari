"""Rootless Podman backend for the private lab. One container per server.

Reuses every Lab identity check (exact argv, start time, PID file, private socket,
kernel listener ownership, UUID) and adds container ownership and kernel isolation
proofs. Never addresses a container by name, pattern or filter. Only a full ID that
this process created, whose random label still matches, can be started, stopped or
removed.
"""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import time

import bench_journal
import host_inventory as host
import lab
from lab import require
import smoke

PODMAN = "/usr/bin/podman"
IMAGE = "6cd09145362dfe6831b14545de3d5fd6cc75c37cfd6ef8561429c1fc73518b39"  # mysql:8.0.46
LABEL = "matjari.t06.lab"
GIB = 1 << 30
# Equal totals: one 4 CPU / 2 GiB baseline against two 2 CPU / 1 GiB shards.
BUDGET = {"baseline": (4, 2 * GIB), "shard0": (2, GIB), "shard1": (2, GIB)}
PIDS = 512
ISOLATED = ("net", "pid", "mnt", "ipc", "uts", "cgroup")
CGROUP = Path("/sys/fs/cgroup")
SERVERS = ("mysqld", "mariadbd", "mysqld-debug", "redis-server", "postgres", "mongod")
# MySQL, MySQL X, Redis, Elasticsearch, Kibana and the published lab equivalents.
PORTS = (3306, 33060, 6379, 9200, 9300, 5601, 19200, 15601)
NODES = (Path("/run/mysqld"), Path("/var/lib/mysql/mysql.sock"), Path("/tmp/mysql.sock"))


def podman(*args, timeout=90):
    # CONTAINER_HOST and similar variables could redirect commands to another engine.
    env = {k: os.environ[k] for k in ("HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS") if k in os.environ}
    done = subprocess.run([PODMAN, "--remote=false", *args], env=dict(env, PATH="/usr/bin:/usr/sbin"),
                          stdin=subprocess.DEVNULL, capture_output=True, text=True,
                          timeout=timeout, start_new_session=True)
    require(done.returncode == 0, "Podman command failed: " + args[0])
    return done.stdout


def inspect(cid):
    require(re.fullmatch("[0-9a-f]{64}", cid), "Container ID must be complete")
    rows = json.loads(podman("container", "inspect", cid))
    require(len(rows) == 1 and rows[0]["Id"] == cid, "Container identity mismatch")
    return rows[0]


def preflight():
    require(os.getuid() == os.geteuid() != 0, "Non-root user required")
    for tool in (PODMAN, smoke.CLIENT):
        info = Path(tool).stat()
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022,
                "Untrusted " + Path(tool).name)
    state = json.loads(podman("info", "--format", "json"))["host"]
    require(state["security"]["rootless"] is True and state["cgroupVersion"] == "v2",
            "Rootless Podman with cgroup v2 required")
    # Local image only. Creation uses --pull=never and this complete ID.
    require(json.loads(podman("image", "inspect", IMAGE))[0]["Id"] == IMAGE, "Unreviewed image")


class Container:
    """The subset of Popen used by Lab, bound to one container this lab created."""

    def __init__(self, runtime, role, args):
        self.runtime, self.role, self.args = runtime, role, args
        self.returncode = self.pid = self.parent = self.start_ticks = None
        cpus, memory = BUDGET[role]
        base = runtime._root / role
        self.id = podman(
            "create", "--pull=never", "--network=none", "--ipc=private", "--pid=private", "--uts=private",
            "--cgroupns=private", "--image-volume=ignore", "--read-only", "--read-only-tmpfs=false",
            "--cap-drop=ALL", "--security-opt=no-new-privileges", "--restart=no", "--log-driver=none",
            f"--cpus={cpus}", f"--memory={memory}", f"--memory-swap={memory}", f"--pids-limit={PIDS}",
            f"--label={LABEL}={runtime.nonce}", f"--label={LABEL}.role={role}",
            f"--volume={base}:{base}:rw,Z", f"--workdir={base}", f"--entrypoint={args[0]}",
            IMAGE, *args[1:]).strip()
        require(re.fullmatch("[0-9a-f]{64}", self.id), "Unexpected container ID")
        # Track before verification so that any later failure still reaches cleanup.
        runtime.created.add(self.id)
        runtime._children[role] = self
        self.owned()

    def owned(self):
        """Fresh proof, immediately before each state change, that this is our container."""
        require(self.id in self.runtime.created and self.id not in self.runtime.foreign,
                "Not a container created by this lab")
        info = inspect(self.id)
        labels, host_config = info["Config"]["Labels"], info["HostConfig"]
        base = str(self.runtime._root / self.role)
        mounts = [(m["Type"], m["Source"], m["Destination"]) for m in info["Mounts"]]
        cpus, memory = BUDGET[self.role]
        require(labels.get(LABEL) == self.runtime.nonce and labels.get(LABEL + ".role") == self.role
                and info["Image"] == IMAGE and [info["Path"], *info["Args"]] == self.args
                and mounts == [("bind", base, base)], "Container ownership mismatch")
        require(host_config["NetworkMode"] == "none" and host_config["Privileged"] is False
                and host_config["ReadonlyRootfs"] is True and not host_config["PortBindings"]
                and not host_config["Devices"] and not info["EffectiveCaps"] and not info["BoundingCaps"]
                and host_config["RestartPolicy"]["Name"] == "no"
                and (host_config["Memory"], host_config["NanoCpus"]) == (memory, cpus * 10**9),
                "Container isolation settings mismatch")
        return info["State"]

    def start(self):
        require(self.owned()["Status"] in ("created", "exited"), "Container already active")
        self.returncode = None
        podman("start", self.id)

    def pin(self):
        """Bind to the server process as the host kernel reports it."""
        deadline = time.monotonic() + 15
        while True:
            state = self.owned()
            require(state["Status"] == "running" and state["Pid"] > 1 and state["ConmonPid"] > 1,
                    "Server container is not running")
            try:
                if os.readlink(lab.PROC / str(state["Pid"]) / "exe") == lab.SERVER:
                    break
            except FileNotFoundError:
                pass
            require(time.monotonic() < deadline, "Server executable never started")
            time.sleep(0.01)
        self.pid, self.parent = state["Pid"], state["ConmonPid"]
        proc = lab.PROC / str(self.pid)
        self.start_ticks = lab.process_key(proc, self.pid, self.parent)[1]
        require(f"/libpod-{self.id}.scope" in (proc / "cgroup").read_text(), "Process outside owned container")

    def poll(self):
        if self.returncode is None and self.pid is not None:
            try:
                fields = (lab.PROC / str(self.pid) / "stat").read_text().rpartition(")")[2].split()
                if fields[0] not in ("Z", "X") and int(fields[19]) == self.start_ticks:
                    return None
            except (FileNotFoundError, ProcessLookupError):
                pass
            return self.wait(timeout=30)
        return self.returncode

    def wait(self, timeout):
        if self.returncode is None:
            code = podman("wait", "--condition=exited", self.id, timeout=timeout).strip()
            state = self.owned()
            require(state["Status"] == "exited" and str(state["ExitCode"]) == code
                    and not state["OOMKilled"], "Unverified container exit")
            self.returncode = int(code)
        return self.returncode

    def signal(self, name):
        require(name in ("TERM", "KILL") and self.owned()["Status"] == "running", "Unexpected signal state")
        podman("kill", "--signal", name, self.id)

    def terminate(self):
        self.signal("TERM")

    def remove(self):
        require(self.owned()["Status"] in ("created", "exited"), "Refusing to remove an active container")
        podman("rm", self.id)
        self.runtime.created.discard(self.id)


class PodLab(lab.Lab):
    def __init__(self, *, shards_only=False):
        super().__init__(shards_only=shards_only)
        self.nonce = secrets.token_hex(16)
        self.created = set()
        self.foreign = {row["Id"] for row in containers()}
        self.down = {}
        self.proofs = {}

    def command(self, role, *, initialize):
        args = super().command(role, initialize=initialize)
        # Container root is this unprivileged host user, with every capability dropped.
        args.insert(2, "--user=root")
        return args

    def _spawn(self, role, *, initialize):
        require(lab.RUNTIME_ENABLED, "Runtime disabled outside an authorized run")
        require(self._handlers and not self._interrupted, "Inactive or interrupted lab")
        require(os.geteuid() != 0 and role not in self._children and role not in self.down, "Unsafe process owner")
        require(initialize == (role not in self._initialized), "Unexpected initialization state")
        args = self.command(role, initialize=initialize)
        require(not any((self._root / role / "run").iterdir()), "Unexpected runtime files")
        child = Container(self, role, args)
        child.start()
        if not initialize:
            self._adopt(role, child)

    def _adopt(self, role, child):
        child.pin()
        self._starts[role] = (child.pid, child.start_ticks)
        self.proofs[role] = self.isolation(role)

    def _key(self, proc, child):
        return lab.process_key(proc, child.pid, child.parent)

    def _is_server(self, proc):
        # The path is resolved in the container's read-only image, pinned by complete ID.
        return os.readlink(proc / "exe") == lab.SERVER

    def _recorded_pid(self, child):
        ids = re.search(r"^NSpid:\s+(.+)$", (lab.PROC / str(child.pid) / "status").read_text(), re.M)[1].split()
        require(ids == [str(child.pid), "1"], "Unexpected PID namespace mapping")
        return ids[1]

    def isolation(self, role):
        """Kernel evidence that this server cannot reach unrelated services."""
        child = self._children[role]
        proc = lab.PROC / str(child.pid)
        spaces = {kind: os.readlink(proc / "ns" / kind) for kind in (*ISOLATED, "user")}
        peers = [lab.PROC / str(c.pid) for r, c in self._children.items() if r != role and c.pid]
        for kind, value in spaces.items():
            require(value != os.readlink(lab.PROC / "self/ns" / kind), "Shared host namespace: " + kind)
            if kind != "user":  # One rootless user namespace serves all of this user's containers.
                require(all(value != os.readlink(p / "ns" / kind) for p in peers), "Shared shard namespace")
        status = dict(line.split(":", 1) for line in (proc / "status").read_text().splitlines())
        require(all(int(status[k], 16) == 0 for k in ("CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"))
                and status["NoNewPrivs"].strip() == "1" and status["Seccomp"].strip() == "2"
                and status["Uid"].split() == [str(os.geteuid())] * 4, "Unexpected process privileges")
        links = [line.split(":")[0].strip() for line in (proc / "net/dev").read_text().splitlines()[2:]]
        require(links == ["lo"] and len((proc / "net/route").read_text().splitlines()) <= 1,
                "Unexpected network device or route")
        disks = []
        for line in (proc / "mountinfo").read_text().splitlines():
            fields = line.split()
            kind = fields[fields.index("-", 6) + 1]
            require(fields[4] != "/" or "ro" in fields[5].split(","), "Writable container root")
            if not fields[2].startswith("0:"):
                disks.append(fields[4])
            elif kind == "tmpfs" and fields[3] != "/":
                require("ro" in fields[5].split(","), "Writable shared runtime mount")
        require(disks == [str(self._root / role)], "Unexpected host filesystem in container")
        context = (proc / "attr/current").read_text().strip("\0\n")
        contexts = [(p / "attr/current").read_text().strip("\0\n") for p in peers]
        require(":container_t:" in context and context not in contexts, "Unexpected SELinux confinement")
        cpus, memory = BUDGET[role]
        cgroup = self.cgroup(role)
        quota, period = (cgroup / "cpu.max").read_text().split()
        applied = [(cgroup / f).read_text().strip() for f in ("memory.max", "memory.swap.max", "pids.max")]
        require(quota.isdecimal() and int(quota) == cpus * int(period)
                and applied == [str(memory), "0", str(PIDS)], "Resource budget not enforced")
        return dict(role=role, container=host.token(child.id), private_namespaces=list(ISOLATED),
                    host_user_namespace=False, capabilities=0, no_new_privileges=True, seccomp_filter=True,
                    selinux_type="container_t", distinct_selinux_categories=True, network_devices=links,
                    routes=0, writable_host_mounts=1, read_only_root=True, cpu_quota=cpus,
                    memory_max_bytes=memory, swap_max_bytes=0, pids_max=PIDS)

    def cgroup(self, role):
        path = CGROUP / "user.slice" / f"user-{os.geteuid()}.slice"
        text = (lab.PROC / str(self._children[role].pid) / "cgroup").read_text().strip()
        scope = f"libpod-{self._children[role].id}.scope"
        require(text.startswith("0::/") and scope in text.split("/"), "Process outside owned container")
        # The server's own cgroup. crun enforces the swap limit here, below the systemd scope.
        found = CGROUP / text[4:]
        require(found.is_relative_to(path) and found.is_dir(), "Unexpected container cgroup")
        return found

    def _stop(self, role):
        child = self._children[role]
        if child.owned()["Status"] == "created":  # never ran
            self.exits[role] = None
            del self._children[role]
        else:
            super()._stop(role)
        child.remove()

    def _stop_all(self):
        super()._stop_all()
        for role in list(self.down):
            self.down.pop(role).remove()

    def close(self):
        if self._closed:
            return
        super().close()
        require(not self.created, "Lab containers remain")

    # Controlled outage. Only shard1 is eligible, and only while shard0 is healthy.
    def take_down(self, role, crash):
        require(role == "shard1" and set(self._children) == set(lab.PHASES[1]) and not self.down,
                "Outage limited to one healthy disposable shard")
        for name in lab.PHASES[1]:
            self.verified_socket(name)
        child = self._children[role]
        began = time.perf_counter_ns()
        child.signal("KILL" if crash else "TERM")
        code = child.wait(timeout=60)
        elapsed = time.perf_counter_ns() - began
        require(code == (137 if crash else 0) and not (lab.PROC / str(child.pid)).exists(), "Unexpected shard exit")
        self.down[role] = self._children.pop(role)
        self._listeners.pop(role)
        self._starts.pop(role)
        self.verified_socket("shard0")
        return dict(exit_code=code, stop_ns=elapsed)

    def bring_back(self, role):
        """Restart the same container and data directory. No initialization or reload."""
        require(set(self.down) == {role} and set(self._children) == {"shard0"}, "No recorded outage")
        self._check()  # data directory identity is unchanged
        child, old = self.down[role], self.down[role].pid
        began = time.perf_counter_ns()
        child.start()
        self._children[role] = self.down.pop(role)
        self._adopt(role, child)
        require(child.pid != old, "Process was not replaced")
        base = self._root / role
        deadline = time.monotonic() + 60
        # A crash leaves a stale socket and PID file, so wait for a live kernel listener.
        while True:
            rows = [line.split() for line in (lab.PROC / str(child.pid) / "net/unix").read_text().splitlines()]
            if any(r[-1] == str(base / "run/mysql.sock") and r[3] == "00010000" for r in rows) \
                    and (base / "run/mysql.pid").exists():
                break
            require(child.poll() is None and time.monotonic() < deadline and not self._interrupted,
                    "Shard did not recover")
            time.sleep(0.005)
        listening = time.perf_counter_ns() - began
        self.verified_socket(role)
        smoke.distinct_shards(self)
        return began, listening


def containers():
    return json.loads(podman("ps", "--all", "--no-trunc", "--format", "json")) or []


def protected():
    """Unrelated services as an unprivileged observer can prove them. Read-only.

    Another user's executable and descriptors stay unreadable without privileges.
    That gap is recorded, never treated as verified. Separate kernel namespaces and a
    single private mount, not this inventory, are what confine the lab.
    """
    result = dict(containers={}, processes={}, tcp={}, nodes={}, unverifiable=[], ambiguous=[])
    try:
        # A foreign PID namespace would hide host services from this process.
        require((lab.PROC / "2/stat").read_text().startswith("2 (kthreadd) "), "Not the host PID namespace")
        for row in containers():
            info = inspect(row["Id"])
            if LABEL in (info["Config"]["Labels"] or {}):
                result["ambiguous"].append("residual-lab-container")
                continue
            state = info["State"]
            result["containers"][host.token(info["Id"])] = host.token(
                state["Status"], state["Pid"], state["StartedAt"], info["RestartCount"], info["Image"])
        for proc in lab.PROC.iterdir():
            if not proc.name.isdecimal():
                continue
            try:
                if (proc / "comm").read_text().strip() not in SERVERS:
                    continue
                fields = (proc / "stat").read_text().rpartition(")")[2].split()
                uid = re.search(r"^Uid:\s+(.+)$", (proc / "status").read_text(), re.M)[1].split()
            except (FileNotFoundError, ProcessLookupError):
                continue
            key = host.token(proc.name)
            result["processes"][key] = host.token(fields[19], uid, (proc / "cgroup").read_text())
            try:
                os.readlink(proc / "exe")
            except PermissionError:
                result["unverifiable"].append("executable-and-descriptors-" + key)
        for family in ("tcp", "tcp6"):
            for line in (lab.PROC / "net" / family).read_text().splitlines()[1:]:
                f = line.split()
                if f[3] == "0A" and int(f[1].split(":")[1], 16) in PORTS:
                    result["tcp"][host.token(family, f[1])] = host.token(f[7], f[9])
        for node in NODES:
            for path in (sorted(node.iterdir()) if node.is_dir() else [node]):
                try:
                    f = path.lstat()
                except FileNotFoundError:
                    continue
                result["nodes"][host.token(str(path))] = host.token(f.st_mode, f.st_dev, f.st_ino, f.st_uid)
    except (OSError, ValueError, IndexError, KeyError, TypeError, lab.Unsafe):
        result["ambiguous"].append("unreadable-inventory")
    result["unverifiable"].sort()
    return result


class PodJournal(bench_journal.Journal):
    PREFIX = "s7b-"

    def observe(self):
        first, last = protected(), protected()
        if first != last:
            last["ambiguous"].append("unstable-inventory")
        return last

    def difference(self, before, after):
        return {k: before[k] != after[k] for k in before if k != "ambiguous"} | {"ambiguous": after["ambiguous"]}

    def complete(self, snapshot):
        return bool(snapshot.get("ambiguous") == [] and all(
            isinstance(snapshot.get(k), dict) for k in ("containers", "processes", "tcp", "nodes")))

    def blocked(self, delta):
        return bool(delta["ambiguous"] or any(v for k, v in delta.items() if k != "ambiguous"))
