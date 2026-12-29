"""Read-only boundary observations. Never connect or inspect command lines."""
import hashlib
import json
import os
import re
from pathlib import Path
import stat

PROC = Path("/proc")
KINDS = ("processes", "tcp", "unix")


def token(*values):
    return hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()


def identity(p, row):
    head, sep, tail = (p / "stat").read_text().rpartition(")")
    if not sep or not head.startswith(p.name + " ("):
        raise ValueError
    fields = tail.split()
    start = int(fields[19])
    uid = next(line.split()[1:] for line in (p / "status").read_text().splitlines()
               if line.startswith("Uid:"))
    if len(uid) != 4 or not all(v.isdecimal() for v in uid) or start <= 0:
        raise ValueError
    row.update(start=token(start), user=token(uid))
    exe = p / "exe"
    info = exe.stat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError
    return dict(start=token(start), user=token(uid),
                executable=token(os.readlink(exe), info.st_dev, info.st_ino))


RUN = Path("/run/mysqld")
DEFAULT_SOCKET = Path("/tmp/mysql.sock")
ERRORS = (OSError, ValueError, IndexError, StopIteration)


def namespace_scope():
    """Conservative Linux policy. PID 1 alone can be a container init."""
    mounts = (PROC/"self/mountinfo").read_text().splitlines()
    entries = [line.split() for line in mounts if line.split()[4] == "/proc"]
    if len(entries) != 1:
        raise ValueError
    entry = entries[0]
    tail = entry[entry.index("-")+1:]
    if (entry[3] != "/" or tail[0] != "proc" or
            any(opt.startswith(("hidepid=", "subset=")) and opt != "hidepid=0"
                for opt in (entry[5]+","+tail[2]).split(","))):
        raise ValueError
    for line in mounts:
        path = line.split()[4]
        if re.match(r"^/proc/(?:[0-9]+|self|net)(?:/|$)", path):
            raise ValueError
    # Require a visible kernel thread outside container-local init trees.
    head, _, rest = (PROC/"2/stat").read_text().rpartition(")")
    fields = rest.split()
    if head != "2 (kthreadd" or fields[1] != "0" or not int(fields[6]) & 0x00200000:
        raise ValueError
    if os.readlink(PROC/"net") != "self/net":
        raise ValueError
    if (PROC/"self/stat").read_text().split()[0] != str(os.getpid()):
        raise ValueError
    return {kind: namespace_id(kind) for kind in ("pid", "net", "mnt")}


def namespace_id(kind):
    refs = {os.readlink(PROC/p/"ns"/kind) for p in ("self", "1", "2")}
    if len(refs) != 1 or not re.fullmatch(kind + r":\[[1-9][0-9]*\]", next(iter(refs))):
        raise ValueError
    return token(next(iter(refs)))


def socket_nodes():
    nodes = {}
    try:
        entries = list(RUN.iterdir())
    except FileNotFoundError:
        if RUN.is_symlink():
            raise ValueError
        entries = []
    if RUN.is_symlink():
        raise ValueError
    for path in entries + [DEFAULT_SOCKET]:
        try:
            f = path.lstat()
        except FileNotFoundError:
            if path == DEFAULT_SOCKET:
                continue
            raise
        if stat.S_ISSOCK(f.st_mode):
            nodes[token(str(path))] = token(f.st_dev, f.st_ino, f.st_uid)
        elif path.suffix == ".sock" or stat.S_ISLNK(f.st_mode):
            raise ValueError
    return nodes


def assess(result):
    issues = result["ambiguous"]
    try:
        result["scope"] = namespace_scope()
    except ERRORS:
        issues.append("namespace-or-procfs-unverified")
    try:
        result["nodes"] = socket_nodes()
    except ERRORS:
        issues.append("socket-directory-unverified")
    for key, node in result.get("nodes", {}).items():
        if result["unix"].get(key, {}).get("filesystem") != node:
            issues.append("unreconciled-socket-" + key)
    attached = {owner for kind in ("unix","tcp") for row in result[kind].values()
                for owner in row["owners"]}
    if attached != set(result["processes"]):
        issues.append("process-listener-conflict")
    result["visibility"] = ("incomplete" if issues else
                            "verified" if result["processes"] else "verified-empty")
    return result


def complete(snapshot):
    scope = snapshot.get("scope")
    if (snapshot.get("ambiguous") != [] or not isinstance(scope, dict)
            or set(scope) != {"pid", "net", "mnt"}
            or not all(isinstance(v,str) and re.fullmatch("[0-9a-f]{64}", v) for v in scope.values())
            or not isinstance(snapshot.get("nodes"), dict)
            or not all(isinstance(snapshot.get(k),dict) for k in KINDS)):
        return False
    processes = snapshot["processes"]
    if not processes:
        return (snapshot.get("visibility") == "verified-empty" and not snapshot["nodes"]
                and not snapshot["tcp"] and not snapshot["unix"])
    if snapshot.get("visibility") != "verified":
        return False
    try:
        rows = [row for k in ("tcp","unix") for row in snapshot[k].values()]
        return (all(set(p) == {"user","start","executable"} and all(p.values()) for p in processes.values())
                and all(r["inode"] and len(r["owners"]) == 1 for r in rows)
                and {r["owners"][0] for r in rows} == set(processes)
                and all(r["filesystem"] for r in snapshot["unix"].values())
                and all(snapshot["unix"][k]["filesystem"] == v for k,v in snapshot["nodes"].items()))
    except (TypeError, KeyError, AttributeError, IndexError):
        return False


def scan():
    result = {kind: {} for kind in KINDS}
    problems = result["ambiguous"] = []
    owners = {}
    for p in PROC.iterdir():
        if not p.name.isdecimal():
            continue
        try:
            name = (p / "comm").read_text().strip()
        except FileNotFoundError:
            problems.append("unclassified-process")
            continue
        if not name:
            raise ValueError
        if name not in ("mysqld", "mariadbd", "mysqld-debug"):
            continue
        key = token(p.name)
        result["processes"][key] = {}
        try:
            before = identity(p, result["processes"][key])
            if os.readlink(p/"ns/net") != os.readlink(PROC/"self/ns/net"):
                problems.append("process-network-scope-" + key)
            handles = {os.readlink(fd) for fd in (p / "fd").iterdir()}
            if identity(p, {}) != before or (p / "comm").read_text().strip() != name:
                raise ValueError
            result["processes"][key] = before
            for handle in handles:
                if handle.startswith("socket:["):
                    owners.setdefault(handle, []).append(key)
        except (OSError, ValueError, IndexError, StopIteration):
            problems.append("process-metadata-" + key)

    def listener(kind, endpoint, inode, protected, path=None):
        attached = owners.get("socket:[" + inode + "]", [])
        if not protected and not attached:
            return
        key = token(endpoint)
        if len(attached) != 1 or key in result[kind] or not inode.isdecimal() or int(inode) == 0:
            problems.append(kind + "-ownership-" + key)
        row = dict(inode=token(inode), owners=sorted(attached))
        if path is not None:
            try:
                f = Path(path).lstat()
                if not stat.S_ISSOCK(f.st_mode) or not path.startswith("/"):
                    raise ValueError
                row["filesystem"] = token(f.st_dev, f.st_ino, f.st_uid)
            except (ValueError, OSError):
                problems.append("unix-filesystem-" + key)
        result[kind][key] = row

    for family in ("tcp", "tcp6"):
        lines = (PROC / "net" / family).read_text().splitlines()
        if not lines or not {"local_address","st","inode"} <= set(lines[0].split()):
            raise ValueError
        for line in lines[1:]:
            f = line.split()
            if (len(f) < 10 or not re.fullmatch("[A-F0-9]{2}", f[3])
                    or not re.fullmatch("[A-F0-9]{8}:[A-F0-9]{4}" if family == "tcp"
                                        else "[A-F0-9]{32}:[A-F0-9]{4}", f[1])):
                raise ValueError
            if f[3] == "0A":
                listener("tcp", (family, f[1]), f[9], int(f[1].split(":")[1], 16) in (3306, 33060))
    lines = (PROC / "net/unix").read_text().splitlines()
    if not lines or not {"Flags","St","Inode","Path"} <= set(lines[0].split()):
        raise ValueError
    for line in lines[1:]:
        f = line.split(maxsplit=7)
        if len(f) < 7 or not re.fullmatch("[A-F0-9]{8}", f[3]):
            raise ValueError
        if f[3] == "00010000":
            path = f[7] if len(f) == 8 else ""
            listener("unix", path, f[6], "mysql" in path, path)
    return assess(result)


def inventory():
    try:
        first, last = scan(), scan()
        if first != last:
            last["ambiguous"].append("unstable-inventory")
            last["visibility"] = "incomplete"
            for problem in first["ambiguous"]:
                if problem not in last["ambiguous"]:
                    last["ambiguous"].append(problem)
        return last
    except (OSError, ValueError, IndexError, StopIteration):
        return dict(processes={}, tcp={}, unix={}, visibility="incomplete", ambiguous=["unreadable-inventory"])


def changes(before, after):
    delta = {"ambiguous": sorted(set(before["ambiguous"] + after["ambiguous"]))}
    delta["complete"] = (complete(before) and complete(after)
                         and before["scope"] == after["scope"] and before["nodes"] == after["nodes"])
    for kind in KINDS:
        a, b = before[kind], after[kind]
        delta[kind] = dict(appeared=sorted(b.keys()-a.keys()), disappeared=sorted(a.keys()-b.keys()),
                           changed=sorted(k for k in a.keys() & b.keys() if a[k] != b[k]))
    return delta


def blocked(delta):
    return bool(delta.get("complete") is not True or delta["ambiguous"] or any(any(delta[k].values()) for k in KINDS))
