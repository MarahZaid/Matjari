"""Fail-closed cgroup v2 limits for this process, including every inherited level.

A missing interface file never means "unlimited". Absence is accepted only where
the kernel itself reports, through cgroup.controllers and the parent's
cgroup.subtree_control, that the controller is not enabled at that level. The
nearest ancestors that do enable it are then evaluated.
"""
from fractions import Fraction
import os
from pathlib import Path
import re

from lab import Unsafe, require

PROC = Path("/proc")


def read(path):
    try:
        return path.read_text().strip()
    except (OSError, UnicodeDecodeError) as error:
        raise Unsafe(f"Unverifiable resource limit: {path.name} unreadable") from error


def unescape(value):
    return re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), value)


def membership():
    lines = read(PROC / "self/cgroup").splitlines()
    # Version 1 or hybrid hierarchies can hold limits outside the unified tree.
    require(len(lines) == 1 and lines[0].startswith("0::/"), "Unsupported cgroup hierarchy")
    path = lines[0][3:]
    require(".." not in path.split("/") and not path.endswith(" (deleted)"),
            "Process cgroup is outside the visible hierarchy")
    return path


def mounted():
    found = []
    for line in read(PROC / "self/mountinfo").splitlines():
        fields = line.split()
        require("-" in fields[6:], "Malformed mount metadata")
        if fields[fields.index("-", 6) + 1] == "cgroup2":
            found.append((unescape(fields[3]), Path(unescape(fields[4]))))
    require(len(found) == 1, "Missing or ambiguous cgroup v2 mount")
    return found[0]


def levels():
    """Directories from this process's own cgroup up to the genuine kernel root."""
    path = membership()
    root, mount = mounted()
    if root != "/":
        require(path == root or path.startswith(root + "/"), "Process cgroup is not mounted")
        path = path[len(root):]
    # Only the kernel root lacks cgroup.type. A namespaced or bind-mounted subtree has
    # it, and limits above that subtree are invisible from here.
    require(not os.path.lexists(mount / "cgroup.type"), "Ancestor cgroup limits are not visible")
    result = [mount]
    for part in filter(None, path.split("/")):
        result.append(result[-1] / part)
    return result[::-1]


def enabled(level, parent, controller):
    here = controller in read(level / "cgroup.controllers").split()
    require(here == (controller in read(parent / "cgroup.subtree_control").split()),
            "Inconsistent cgroup controllers")
    return here


def size(level, name):
    value = read(level / name)
    require(value == "max" or re.fullmatch("[0-9]+", value), f"Invalid {name}")
    return None if value == "max" else int(value)


def limits():
    """Tightest inherited memory headroom and CPU quota. None means verified unlimited."""
    before = membership()
    memory, cpu = [], []
    chain = levels()
    for level, parent in zip(chain, chain[1:]):
        if enabled(level, parent, "memory"):
            caps = [cap for name in ("memory.max", "memory.high") if (cap := size(level, name)) is not None]
            if caps:  # usage matters only against a finite limit
                current = size(level, "memory.current")
                require(current is not None, "Invalid memory.current")
                memory.append(max(0, min(caps) - current))
        else:
            require(not os.path.lexists(level / "memory.max"), "Inconsistent memory controller")
        if enabled(level, parent, "cpu"):
            fields = read(level / "cpu.max").split()
            require(len(fields) == 2 and re.fullmatch("[1-9][0-9]*", fields[1])
                    and re.fullmatch("max|[1-9][0-9]*", fields[0]), "Invalid cpu.max")
            if fields[0] != "max":
                cpu.append(Fraction(int(fields[0]), int(fields[1])))
        else:
            require(not os.path.lexists(level / "cpu.max"), "Inconsistent cpu controller")
    require(membership() == before, "Process moved between cgroups")
    return dict(memory_headroom=min(memory, default=None),
                cpus=float(min(cpu)) if cpu else None, levels=len(chain) - 1)


def available_memory():
    match = re.search(r"^MemAvailable:\s+([0-9]+) kB$", read(PROC / "meminfo"), re.M)
    require(match, "Unverifiable MemAvailable")
    return int(match[1]) * 1024
