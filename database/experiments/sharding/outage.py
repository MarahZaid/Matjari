"""Real shard1 outage and recovery in the container lab. No failover is implemented."""
from collections import Counter
from contextlib import ExitStack
import io
import json
import re
import select
import shutil
import subprocess
import time

import equivalence as e
from equivalence import b, lab, ref, shards, smoke, require

CYCLES = ("graceful",) * 3 + ("crash",) * 3
MIDFLIGHT = "orderCounts-year"
FIRST = "odd-first"
FAILED = "shard1"


class ShardUnavailable(RuntimeError):
    """The only failure that the degraded reader may report instead of an answer."""


class Session(e.Session):
    """Admits a recorded shard1 outage. Every other topology still fails closed."""

    def guard(self):
        up, down = set(self.runtime._children), set(self.runtime.down)
        require((up, down) in ((set(shards.ROLES), set()), ({"shard0"}, {FAILED})) and self.role in up,
                "Unexpected topology")
        shards.session_guard(self.runtime, self.role, self.client)


def refused(runtime):
    """One real connection attempt to the stopped shard's private socket."""
    require(set(runtime.down) == {FAILED}, "No recorded outage")
    base = runtime._root / FAILED
    done = subprocess.run([*smoke.client_args(base / "run/mysql.sock"), "--execute=SELECT 1"], cwd=base,
                          env=dict(runtime._environment(base), MYSQL_TEST_LOGIN_FILE=str(base / "run/no-login-file")),
                          stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=10)
    code = re.search(r"^ERROR (2002) \(HY000\): .*\((\d+)\)\s*$", done.stderr, re.M)
    require(done.returncode != 0 and not done.stdout and code, "Stopped shard did not refuse a connection")
    return dict(client_error=int(code[1]), errno=int(code[2]))


def lost(client):
    """The connection opened before the outage must be dead, not silently redirected."""
    try:
        smoke.probe(client, b"SELECT 1;\n")
    except (OSError, lab.Unsafe):
        return True
    return False


class Experiment:
    def __init__(self, runtime, stack, cases, plans):
        self.runtime, self.cases, self.plans = runtime, cases, plans
        clients = shards.setup(runtime, stack)
        self.content = shards.transactions(runtime, clients)
        self.sessions = {"shard0": Session(runtime, "shard0", clients["shard0"])}
        self.odd = None

    def connect(self):
        self.odd = ExitStack()
        client = self.odd.enter_context(smoke.session(self.runtime, FAILED))
        require(smoke.probe(client, f"USE {shards.DB[FAILED]}; SELECT DATABASE();\n".encode()) == shards.DB[FAILED],
                "Wrong database")
        self.sessions[FAILED] = Session(self.runtime, FAILED, client)

    def disconnect(self, expect_down=False):
        self.sessions.pop(FAILED, None)
        odd, self.odd = self.odd, None
        if odd:
            try:
                odd.close()
            except lab.Unsafe:
                # The post-session listener check cannot pass while the server is down.
                require(expect_down and FAILED in self.runtime.down, "Shard lost outside a recorded outage")

    def dispatch(self, case, plan, trace, message, trigger):
        index = message["shard"]
        require(type(index) is int and index in e.targets(case), "Unauthorized shard dispatch")
        role = e.ROLES[index]
        if role == FAILED and message["statement"] is not None and trigger:
            trigger(trace)
        if role in self.runtime.down:
            refused(self.runtime)
            raise ShardUnavailable(role)
        return e.dispatch(case, plan, [self.sessions[r] for r in e.ROLES if r in self.sessions], trace, message)

    def replay(self, names=None, trigger=None):
        """Run the pinned cases through the unchanged reader. Never returns partial answers."""
        chosen = [(c, p) for c, p in zip(self.cases, self.plans) if names is None or c["scenario"] in names]
        payload = (b.compact([{k: c[k] for k in ("scenario", "contract", "input")} for c, _ in chosen]) + "\n").encode()
        results = []
        with subprocess.Popen([shutil.which("node"), "live-reader.mjs", "--outage"], env={}, cwd=b.HERE,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0) as child:
            try:
                writer = io.BufferedWriter(child.stdin)
                writer.write(payload)
                writer.flush()
                serial = 0
                for case, plan in chosen:
                    trace, began = [], time.perf_counter_ns()
                    while True:
                        require(select.select([child.stdout], [], [], 90)[0], "Reader timeout")
                        line = child.stdout.readline(1 << 20)
                        require(line.endswith(b"\n"), "Reader disconnected or incomplete")
                        msg = json.loads(line)
                        require(msg["scenario"] == case["scenario"], "Out-of-order request")
                        if "id" not in msg:
                            results.append(self.classify(case, plan, trace, msg, time.perf_counter_ns() - began))
                            break
                        serial += 1
                        require(msg["id"] == serial, "Replayed request")
                        try:
                            reply = dict(value=self.dispatch(case, plan, trace, msg, trigger))
                        except ShardUnavailable:
                            reply = dict(unavailable=True)
                        writer.write((b.compact(dict(id=serial, **reply)) + "\n").encode())
                        writer.flush()
                writer.write(b'{"done":true}\n')
                writer.close()
                require(child.wait(timeout=10) == 0 and child.stdout.read() == b"", "Bridge did not finish")
            finally:
                if child.poll() is None:
                    child.kill()
                    child.wait()
        return results

    def classify(self, case, plan, trace, reply, elapsed):
        row = dict(scenario=case["scenario"], contract=case["contract"],
                   scope="global" if len(e.targets(case)) == 2 else ("odd" if e.targets(case) == [1] else "even"))
        if FAILED in self.runtime.down and 1 in e.targets(case):
            require(set(reply) == {"scenario", "destinations", "unavailable", "error"}
                    and reply["unavailable"] is True and reply["destinations"] == e.targets(case),
                    "Missing explicit failure or leaked partial result")
            return dict(row, outcome="unavailable", rows_discarded=sum(t["rows"] for t in trace), ns=elapsed)
        result = e.compare(case, plan, trace, reply)
        return dict(row, outcome="denied" if result["denial_enforced"] else "match", rows_discarded=0, ns=elapsed)


def tally(rows):
    counts = Counter((r["scope"], r["outcome"]) for r in rows)
    return {f"{scope}/{outcome}": n for (scope, outcome), n in sorted(counts.items())}


HEALTHY = {"even/denied", "even/match", "odd/denied", "odd/match", "global/match"}


def healthy(rows):
    require(len(rows) == 34 and set(tally(rows)) <= HEALTHY
            and sum(r["outcome"] == "denied" for r in rows) == len(e.DENIALS), "Healthy replay mismatch")
    return tally(rows)


def cycle(lab_run, number, mode):
    runtime = lab_run.runtime
    even = runtime._children["shard0"]
    survivor = (even.id, even.pid, even.start_ticks)
    odd = runtime._children[FAILED]
    previous, pinned = (odd.id, odd.pid), runtime._uuids[FAILED]
    data = lab.private(runtime._root / FAILED / "data")
    before = healthy(lab_run.replay())
    stopped = {}

    def trigger(trace):
        if FAILED in runtime.down:
            return
        require([t["shard"] for t in trace] == [0] and trace[0]["rows"] > 0, "shard0 rows not yet read")
        stopped.update(runtime.take_down(FAILED, mode == "crash"), shard0_rows_already_read=trace[0]["rows"])
        stopped["at"] = time.perf_counter_ns()
        stopped["established_connection_lost"] = lost(lab_run.sessions[FAILED].client)

    interrupted = lab_run.replay({MIDFLIGHT}, trigger)
    require(stopped.get("established_connection_lost") and interrupted[0]["outcome"] == "unavailable"
            and interrupted[0]["rows_discarded"] == stopped["shard0_rows_already_read"], "Mid-query outage not proven")
    lab_run.disconnect(expect_down=True)
    rejection = refused(runtime)
    degraded = lab_run.replay()
    counts = tally(degraded)
    require(len(degraded) == 34 and set(counts) <= {"even/match", "even/denied", "odd/unavailable", "global/unavailable"}
            and all(any(k.startswith(s) for k in counts) for s in ("even/match", "odd/", "global/")),
            "Unexpected degraded behaviour")
    outage_ns = time.perf_counter_ns() - stopped.pop("at")

    began, listening = runtime.bring_back(FAILED)
    mark = lambda: time.perf_counter_ns() - began
    lab_run.connect()
    verified = mark()
    first = lab_run.replay({FIRST})
    answered = mark()
    require(first[0]["outcome"] == "match", "Recovered shard returned a wrong answer")
    clients = {role: s.client for role, s in lab_run.sessions.items()}
    require(shards.verify(runtime, clients) == lab_run.content, "Content changed across the outage")
    checked = mark()
    after = healthy(lab_run.replay())
    complete = mark()
    odd = runtime._children[FAILED]
    require(survivor == (even.id, even.pid, even.start_ticks) and runtime._children["shard0"] is even
            and odd.id == previous[0] and odd.pid != previous[1] and runtime._uuids[FAILED] == pinned
            and lab.private(runtime._root / FAILED / "data") == data, "Unexpected identity change")
    return dict(cycle=number, mode=mode, healthy_before=before, stop=stopped, connection_attempt=rejection,
                degraded=counts, degraded_cases=degraded, outage_observed_ns=outage_ns,
                recovery_ns=dict(listener_accepting=listening, session_verified=verified, first_odd_answer=answered,
                                 all_rows_verified=checked, all_34_cases_verified=complete),
                healthy_after=after, data_digest_unchanged=True, server_uuid_unchanged=True,
                data_directory_unchanged=True, same_container_new_process=True, shard0_process_unchanged=True)


def run(factory):
    cases, _, plans = e.inputs()
    shards.preflight_data()
    initial = smoke.listeners()
    with factory(shards_only=True) as runtime:
        with runtime.phase(e.ROLES):
            proofs = dict(runtime.proofs)
            with ExitStack() as stack:
                lab_run = Experiment(runtime, stack, cases, plans)
                prior = json.loads(b.SOURCE.with_name("s3c2.json").read_text())
                require(all(prior[k] == v for k, v in lab_run.content.items()), "S3C.2 readback mismatch")
                lab_run.connect()
                try:
                    cycles = [cycle(lab_run, n, mode) for n, mode in enumerate(CYCLES, 1)]
                finally:
                    lab_run.disconnect(expect_down=True)
                lab_run.sessions["shard0"].finish()
            smoke.distinct_shards(runtime)
        require(runtime.exits == dict.fromkeys(e.ROLES, 0), "Unclean exit")
    require(smoke.listeners() == initial, "Cleanup mismatch")
    content = lab_run.content
    return dict(cycles=cycles, isolation=proofs, logical_sha256=content["logical"]["sha256"],
                shard_sha256={r: content["instances"][r]["sha256"] for r in e.ROLES},
                reference_sha256=e.REFERENCE, schema_sha256=smoke.DIGEST, runtime_removed=True,
                automatic_failover=False, recovery_initiated_by="experiment controller")
