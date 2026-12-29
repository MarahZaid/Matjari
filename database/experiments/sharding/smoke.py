"""S3A only. No connection parameters, external SQL or dataset inputs."""
import hashlib
import json
import os
from pathlib import Path
import re
import select
import stat
import subprocess
import sys
from contextlib import ExitStack, contextmanager

import lab
from lab import require

HERE = Path(__file__).resolve().parent
CLIENT = "/usr/bin/mysql"
DIGEST = "131ac3c811d4ba4a8e791911965974b72fa56ae15bf2033b1c48eb12692345dd"
INDEXES = {
    "users.ix_users_platform_role": "platform_role,id",
    "orders.ix_orders_placed_report": "placed_at,status,currency,total_amount",
    "orders.ix_orders_store_report": "tenant_id,store_id,placed_at,status,payment_status,currency,total_amount",
}
COUNTS = {"tables": 25, "primary_keys": 25, "foreign_keys": 29, "composite_foreign_keys": 13,
          "checks": 22, "innodb": 25, "nonempty_tables": 0}
IDENTITY = b"""SELECT @@server_uuid,@@datadir,@@socket,@@pid_file,@@version,
@@global.skip_networking+0,@@global.log_bin+0,@@global.persisted_globals_load+0,
(SELECT COUNT(*) FROM information_schema.plugins WHERE plugin_name='mysqlx' AND plugin_status='ACTIVE'),
(SELECT COUNT(*) FROM performance_schema.replication_connection_configuration);
"""
METADATA = """
SELECT
 (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()),
 (SELECT COUNT(*) FROM information_schema.table_constraints WHERE constraint_schema=DATABASE() AND constraint_type='PRIMARY KEY'),
 (SELECT COUNT(*) FROM information_schema.table_constraints WHERE constraint_schema=DATABASE() AND constraint_type='FOREIGN KEY'),
 (SELECT COUNT(*) FROM (SELECT table_name,constraint_name FROM information_schema.key_column_usage
    WHERE constraint_schema=DATABASE() AND referenced_table_name IS NOT NULL
    GROUP BY table_name,constraint_name HAVING COUNT(*)>1) AS composites),
 (SELECT COUNT(*) FROM information_schema.table_constraints WHERE constraint_schema=DATABASE()
    AND constraint_type='CHECK' AND enforced='YES'),
 (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND engine='InnoDB'),
 {nonempty};
SELECT CONCAT(table_name,'.',index_name),GROUP_CONCAT(column_name ORDER BY seq_in_index)
 FROM information_schema.statistics WHERE table_schema=DATABASE() AND is_visible='YES'
 GROUP BY table_name,index_name;
"""


def schema():
    raw = (HERE / "schema.sql").read_bytes()
    require(hashlib.sha256(raw).hexdigest() == DIGEST, "Unreviewed schema")
    return raw.decode()


def preflight():
    require(os.getuid() == os.geteuid() != 0, "Non-root user required")
    for tool in (lab.SERVER, CLIENT):
        info = Path(tool).lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022,
                "Unverified MySQL binary")
        version = subprocess.check_output([tool, "--no-defaults", "--version"], timeout=5,
                                          env={"MYSQL_TEST_LOGIN_FILE": "/dev/null"})
        require(re.search(rb"Ver 8\.0\.46[- ]", version), "Expected MySQL 8.0.46")
    require(Path("/proc/self/exe").samefile(sys.executable), "Cannot inspect procfs")
    for name in ("unix", "tcp", "tcp6"):
        require(Path("/proc/net", name).read_text(), "Missing socket metadata")


def listeners():
    # Compare kernel identities only. Never probe another service.
    tcp = {row[9] for family in ("tcp", "tcp6")
           for line in Path("/proc/net", family).read_text().splitlines()[1:]
           if (row := line.split())[3] == "0A" and int(row[1].split(":")[1], 16) in (3306, 33060)}
    unix = {row[6] for line in Path("/proc/net/unix").read_text().splitlines()
            if len(row := line.split()) == 8 and row[3] == "00010000" and "mysql" in row[7]}
    return tcp, unix


def check_identity(line, identity, base):
    fields = line.strip().split("\t")
    require(len(fields) == 10 and fields[:4] == [
        str(identity), str(base / "data") + "/", str(base / "run/mysql.sock"),
        str(base / "run/mysql.pid")] and re.match(r"^8\.0\.46(?:-|$)", fields[4])
        and fields[5:] == ["1", "0", "0", "0", "0"], "Server identity or isolation mismatch")


def verify_metadata(output):
    rows = output.splitlines()
    require(rows and rows[0].split("\t") == list(map(str, COUNTS.values())), "Schema counts mismatch")
    indexes = dict(row.split("\t") for row in rows[1:])
    require(all(indexes.get(k) == v for k, v in INDEXES.items())
            and "orders.ix_orders_store_time" not in indexes, "Unexpected release indexes")
    return dict(zip(COUNTS, map(int, rows[0].split("\t"))))


def client_args(sock):
    return [CLIENT, "--no-defaults", "--protocol=SOCKET", f"--socket={sock}",
            "--user=root", "--skip-password", "--skip-reconnect", "--connect-timeout=5",
            "--local-infile=0", "--binary-mode", "--batch", "--raw", "--unbuffered",
            "--skip-column-names", "--default-character-set=utf8mb4"]


def probe(client, statement):
    client.stdin.write(statement)
    client.stdin.flush()
    require(select.select([client.stdout], [], [], 10)[0], "Identity probe timeout")
    line = os.read(client.stdout.fileno(), 4096)
    if not line:
        raise lab.Unsafe("Identity probe failed: " + client.stderr.readline().decode()[:200])
    require(line.endswith(b"\n") and line.count(b"\n") == 1, "Incomplete identity response")
    return line.decode().rstrip("\n")


def select_fresh_database(client, db):
    require(db in ("t06_lab_baseline", "t06_lab_even", "t06_lab_odd"), "Unexpected target")
    check = ("SELECT DATABASE() IS NULL, COUNT(*) FROM information_schema.schemata "
             f"WHERE schema_name='{db}';\n")
    require(probe(client, check.encode()) == "1\t0", "Unexpected existing database")
    setup = (f"CREATE DATABASE {db} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;\n"
             f"USE {db};\nSELECT DATABASE();\n")
    require(probe(client, setup.encode()) == db, "Wrong selected database")


DATABASES = {"baseline": "t06_lab_baseline", "shard0": "t06_lab_even", "shard1": "t06_lab_odd"}


@contextmanager
def session(runtime, role):
    sock = runtime.verified_socket(role)
    base = sock.parent.parent
    env = runtime._environment(base)
    env["MYSQL_TEST_LOGIN_FILE"] = str(base / "run/no-login-file")
    require(not os.path.lexists(env["MYSQL_TEST_LOGIN_FILE"]), "Unexpected login file")
    with subprocess.Popen(client_args(sock), cwd=base, env=env, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE) as client:
        try:
            # Only identity metadata is allowed until this same session passes.
            check_identity(probe(client, IDENTITY), runtime._uuids[role], base)
            require(runtime.verified_socket(role) == sock, "Socket changed")
            yield client
        finally:
            if client.poll() is None:
                client.kill()
                client.wait()
    runtime.verified_socket(role)



def distinct_shards(runtime):
    require(set(runtime._children) == set(lab.PHASES[1]), "Expected exactly two shards")
    identities = []
    for role in lab.PHASES[1]:
        sock = runtime.verified_socket(role)
        endpoint, listener = runtime._listeners[role]
        identities.append((runtime._uuids[role], runtime._children[role].pid, sock,
                           endpoint, listener, lab.private(sock.parent.parent / "data")))
    require(all(a != b for a, b in zip(*identities)), "Shared shard identity")


def compare_manifests(manifests):
    require(set(manifests) == set(lab.PHASES[1]) and manifests["shard0"]
            and manifests["shard0"] == manifests["shard1"], "Different shard definitions")


def inspect_role(runtime, role, client):
    ddl = schema()
    names = sorted(re.findall(r"^CREATE TABLE `?(\w+)", ddl, re.M))
    require(len(set(names)) == 25, "Unexpected table list")
    empty = " + ".join(f"EXISTS(SELECT 1 FROM `{name}`)" for name in names)
    db = DATABASES[role]
    runtime.verified_socket(role)
    # Both databases already exist on their respective servers. Only the local one may be visible.
    check = ("SELECT DATABASE(), GROUP_CONCAT(schema_name) FROM information_schema.schemata "
             "WHERE schema_name IN ('t06_lab_even','t06_lab_odd','t06_lab_baseline');\n")
    require(probe(client, check.encode()) == db + "\t" + db, "Unexpected lab visibility")
    runtime.verified_socket(role)
    commands = ddl + METADATA.format(nonempty=empty) + "SELECT 'MANIFEST_BEGIN';\n"
    commands += "".join(f"SHOW CREATE TABLE `{name}`;\n" for name in names)
    output, error = client.communicate(commands.encode(), timeout=60)
    require(client.returncode == 0, "Schema check failed: " + error.decode()[:200])
    metadata, marker, manifest = output.partition(b"MANIFEST_BEGIN\n")
    require(marker and re.findall(rb"^(\w+)\tCREATE TABLE ", manifest, re.M) ==
            [n.encode() for n in names], "Incomplete table manifest")
    counts = verify_metadata(metadata.decode())
    runtime.verified_socket(role)
    return ({"pid": runtime._children[role].pid, "counts": counts, "identity_verified": True,
             "database_verified": db, "only_local_lab_visible": True, "indexes_verified": INDEXES,
             "superseded_order_index_absent": True,
             "manifest_sha256": hashlib.sha256(manifest).hexdigest()}, manifest)


def verify_phase(runtime, roles):
    if roles == lab.PHASES[1]:
        distinct_shards(runtime)
    with ExitStack() as stack:
        clients = {role: stack.enter_context(session(runtime, role)) for role in roles}
        # All sessions must pass the host and SQL identity gates before the first CREATE.
        for role in roles:
            runtime.verified_socket(role)
            select_fresh_database(clients[role], DATABASES[role])
        results, manifests = {}, {}
        for role in roles:
            results[role], manifests[role] = inspect_role(runtime, role, clients[role])
        if roles == lab.PHASES[1]:
            distinct_shards(runtime)
            compare_manifests(manifests)
        return results


def run(*, baseline_only, shards_only=False):
    require(not (baseline_only and shards_only), "Conflicting modes")
    schema()
    preflight()
    before = listeners()
    results = {}
    with lab.Lab(shards_only=shards_only) as runtime:
        root = runtime._root
        phases = lab.PHASES[1:] if shards_only else (lab.PHASES[:1] if baseline_only else lab.PHASES)
        for roles in phases:
            with runtime.phase(roles):
                current = listeners()
                require(before[0] == current[0] and before[1] <= current[1], "Listener change")
                results.update(verify_phase(runtime, roles))
                for role in roles:
                    runtime.verified_socket(role)
                require(len({v["pid"] for v in results.values()}) == len(results), "Duplicate PID")
                current = listeners()
                require(before[0] == current[0] and before[1] <= current[1], "Listener change")
            require(not runtime._children and not any(root.iterdir()) and listeners() == before,
                    "Phase cleanup failed")
            for role in roles:
                require(not Path("/proc", str(results[role]["pid"])).exists(), "PID still present")
                results[role]["clean_exit"] = runtime.exits[role] == 0
            print("Verified and cleaned", *roles, flush=True)
    require(not os.path.lexists(root) and listeners() == before, "Runtime cleanup failed")
    for result in results.values():
        del result["pid"]
    return {"mode": "shards-only" if shards_only else ("baseline-only" if baseline_only else "full"),
            "distinct_uuid_pid_paths_socket_and_listener_inodes": None if baseline_only else True,
            "exact_show_create_match": None if baseline_only else True,
            "mysql": "8.0.46", "schema_sha256": DIGEST, "instances": results,
            "indexes_verified": INDEXES, "distinct_shard_sockets_and_datadirs": None if baseline_only else True,
            "existing_mysql_listeners_unchanged": True, "runtime_removed": True,
            "baseline_clean_before_shards": None if baseline_only or shards_only else True, "socket_only": True,
            "x_protocol": False, "binary_log": False, "persisted_globals": False,
            "replica_start": False, "replication_channels": 0}


def main(args):
    require(args in (["--s3a-baseline-only"], ["--s3a-empty-schema-only"], ["--s3a-shards-only"]),
            "Explicit S3A authorization required")
    lab.RUNTIME_ENABLED = True
    try:
        print(json.dumps(run(baseline_only=args == ["--s3a-baseline-only"],
                             shards_only=args == ["--s3a-shards-only"]), indent=2))
    finally:
        lab.RUNTIME_ENABLED = False


if __name__ == "__main__":
    main(sys.argv[1:])
