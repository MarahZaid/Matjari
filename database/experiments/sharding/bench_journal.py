"""Immutable per-run records. Only PASSED.json is a publishable comparison."""
from hashlib import sha256
import json
import os
from pathlib import Path
import secrets

import benchmark as m
import host_inventory as host
import lab

ROOT = Path(__file__).resolve().parents[3] / "docs/db102/sharding/evidence"


def sync_dir(path):
    fd = os.open(path, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


class Journal:
    PREFIX = "s5b-"

    # Boundary policy. Replaced only by the container lab's own inventory.
    def observe(self):
        return host.inventory()

    def difference(self, before, after):
        return host.changes(before, after)

    def complete(self, snapshot):
        return host.complete(snapshot)

    def blocked(self, delta):
        return host.blocked(delta)

    def __init__(self):
        m.check(ROOT.resolve(strict=True) == ROOT)
        self.folder = ROOT / (self.PREFIX + secrets.token_hex(12))
        self.folder.mkdir(mode=0o700)
        self.key = lab.private(self.folder)
        sync_dir(ROOT)
        self.records = []
        self.verified = []
        self.snapshots = {}
        self.completed = {}
        self.rounds = {}
        self.closed = False

    def _write(self, record, final=False):
        m.check(not self.closed and lab.private(self.folder) == self.key)
        raw = (m.encode(record) + "\n").encode()
        filename = "PASSED.json" if final else f"{len(self.records):03d}-INVALID.json"
        tmp = self.folder / (".INVALID-" + secrets.token_hex(12))
        try:
            with tmp.open("xb") as stream:
                stream.write(raw)
                stream.flush()
                os.fsync(stream.fileno())
            os.link(tmp, self.folder / filename)  # publish complete inode, never replace
            if final:
                self.closed = True
            self.records.append(sha256(raw).hexdigest())
        finally:
            tmp.unlink(missing_ok=True)
            sync_dir(self.folder)

    def invalid(self, **data):
        self._write(dict(status="INVALID", publishable=False, comparison=None, **data))

    def boundary(self, stage):
        expected = ("preflight", "baseline", "shards", "final")
        m.check(stage == expected[len(self.verified)])
        current = self.observe()
        diff = self.difference(self.snapshots.get("preflight", current), current)
        residual = any(Path("/tmp").glob(lab.PREFIX + "*"))
        self.invalid(stage=stage, inventory=current, delta=diff, residual_root=residual)
        if not self.complete(current) or self.blocked(diff) or residual:
            self.closed = True
            raise lab.Unsafe("Host identity or cleanup unverified at " + stage)
        self.snapshots[stage] = current
        self.verified.append(stage)

    def require_visibility(self, name):
        expected = {"baseline": ["preflight"], "shards": ["preflight", "baseline"]}
        if (self.closed or name not in expected or self.verified != expected[name]
                or not all(self.complete(self.snapshots.get(stage, {})) for stage in self.verified)):
            raise lab.Unsafe("Missing verified host scope before phase")

    def checkpoint(self, name, runs, plans, environment):
        m.check((name, self.verified) in (("baseline", ["preflight"]),
                                         ("shards", ["preflight", "baseline"])))
        n = self.completed.get(name, 0)
        m.check(len(runs) == (n+1)*len(m.CLIENTS) and n < m.ROUNDS)
        batch = runs[-len(m.CLIENTS):]
        for c, run in zip(m.CLIENTS, batch, strict=True):
            m.check(run["round"] == n and run["clients"] == c)
            m.validate_shape(run, {k:v for k,v in m.RUN.items() if k not in ("elapsed_ns", "groups")})
        m.validate_shape(plans, [m.PLAN])
        m.validate_shape(environment, m.HOST)
        self.invalid(stage=name, round=n, runs=batch, plans=plans, environment=environment)
        self.rounds[name, n] = sha256(m.encode([batch, plans, environment]).encode()).hexdigest()
        self.completed[name] = n+1

    def promote(self, report):
        m.check(self.completed == dict(baseline=m.ROUNDS, shards=m.ROUNDS))
        m.validate_shape(report, m.REPORT)
        for name, phase in report["phases"].items():
            for n in range(m.ROUNDS):
                size = len(m.CLIENTS)
                batch = [{k:v for k,v in run.items() if k not in ("groups", "elapsed_ns")}
                         for run in phase["runs"][n*size:(n+1)*size]]
                raw = m.encode([batch, phase["plans"], phase["environment"]]).encode()
                m.check(self.rounds[name, n] == sha256(raw).hexdigest())
            m.check(phase["correct"] and phase["cleanup"] and len(phase["runs"]) == 9)
        m.check(len(report["shards_over_baseline"]) == 9)
        for i, digest in enumerate(self.records):
            file = self.folder / f"{i:03d}-INVALID.json"
            m.check(not file.is_symlink() and sha256(file.read_bytes()).hexdigest() == digest)
        self.boundary("final")
        self._write(dict(status="PASSED", publishable=True, checks=self.verified,
                        checkpoint_sha256=self.records.copy(), report=report), final=True)

    def fail(self):
        if not self.closed:
            diagnostics = {}
            if "preflight" in self.snapshots:
                current = self.observe()
                diagnostics = dict(inventory=current, delta=self.difference(self.snapshots["preflight"], current))
            self.invalid(stage="FAILED", completed=self.completed, **diagnostics)
            self.closed = True
