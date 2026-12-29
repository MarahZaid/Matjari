"""S3C.1 smoke-only baseline. No external SQL, target or input options."""
from collections import Counter
from datetime import datetime
from decimal import Decimal
from hashlib import sha256
from itertools import islice
import json
import os
from pathlib import Path
import re
import select
import shutil
import subprocess
import sys

import lab
import smoke
from lab import require

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parents[2] / "docs/db102/sharding/evidence/s3b.json"
SOURCE_SHA = "47d950c1fcea0dda62776ef2f881ea3f28fb046e9b40906e30803fb4022330cc"
FIXTURE_SHA = "a18a701e8840d2643f63df003e4bcc287a0289627002aba707b3ad2489abdd76"
DATABASE = "t06_lab_baseline"
LIMIT = 128
DDL = smoke.schema()
BLOCKS = {b.split()[2]: b for b in DDL.replace("`", "").strip().split("\n\n")}
COLUMNS = {t: dict(re.findall(r"^  ([a-z0-9_]+) ([a-z]+)", block, re.M))
           for t, block in BLOCKS.items()}
KEYS = {t: re.search(r"PRIMARY KEY \(([^)]+)\)", b)[1].split(",") for t, b in BLOCKS.items()}
source = SOURCE.read_bytes()
require(sha256(source).hexdigest() == SOURCE_SHA, "S3B evidence drift")
EXPECTED = json.loads(source)["baseline"]
TABLES = EXPECTED["tables"]
require(BLOCKS.keys() == TABLES.keys() and EXPECTED["rows"] == 8785, "Wrong smoke profile")
ACTIVE = {t for t in TABLES if TABLES[t]["rows"]}


def batches(rows):
    it = iter(rows)
    while batch := list(islice(it, LIMIT)):
        yield batch


def fixtures():
    require(sha256((HERE / "fixtures.mjs").read_bytes()).hexdigest() == FIXTURE_SHA, "Generator drift")
    script = """import {fixtures} from './fixtures.mjs';
    for (const pair of fixtures(1000)) console.log(JSON.stringify(pair));"""
    with subprocess.Popen([shutil.which("node"), "--input-type=module", "-e", script],
                          cwd=HERE, env={}, stdout=subprocess.PIPE) as child:
        try:
            for line in child.stdout:
                yield json.loads(line)
            require(child.wait(timeout=10) == 0, "Generator failed")
        finally:
            if child.poll() is None:
                child.kill()
                child.wait()


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def normalize(kind, value):
    if value is None:
        return None
    if kind == "bigint":
        require(isinstance(value, str) and re.fullmatch(r"0|[1-9][0-9]{0,19}", value)
                and int(value) < 2**64, "Invalid unsigned BIGINT")
    elif kind in ("tinyint", "int"):
        require(re.fullmatch("[0-9]+", str(value)), "Invalid integer")
        return int(value)
    elif kind == "decimal":
        require(isinstance(value, str) and re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", value), "Invalid DECIMAL")
        amount = Decimal(value)
        fixed = format(amount, ".2f")
        require(Decimal(fixed) == amount, "Lossy DECIMAL")
        return fixed
    elif kind == "datetime":
        stamp = datetime.fromisoformat(value)
        require(stamp.tzinfo is None and stamp.microsecond % 1000 == 0, "Lossy DATETIME")
        return stamp.isoformat(" ", timespec="milliseconds")
    elif kind == "json":
        # S3B event metadata uses this key order. MySQL can reorder JSON object keys.
        obj = json.loads(value)
        require(set(obj) == {"source", "orderId"}, "Unexpected metadata")
        return compact({k: obj[k] for k in ("source", "orderId")})
    return value


def reconcile(rows, expected=EXPECTED):
    counts = Counter()
    hashes = {t: sha256() for t in TABLES}
    stream = sha256()
    high = decimals = 0
    for t, row in rows:
        require(t in ACTIVE and row.keys() == COLUMNS[t].keys(), "Unexpected fixture shape")
        normalized = {k: normalize(COLUMNS[t][k], v) for k, v in row.items()}
        for k, v in normalized.items():
            if COLUMNS[t][k] == "bigint" and v is not None and int(v) > 2**53 - 1:
                high += 1
            if COLUMNS[t][k] == "decimal":
                decimals += 1
        data = (compact([t, normalized]) + "\n").encode()
        stream.update(data)
        hashes[t].update(data)
        counts[t] += 1
    actual = {t: {"rows": counts[t], "sha256": hashes[t].hexdigest()} for t in TABLES}
    for t in TABLES:
        require(actual[t] == expected["tables"][t], f"Count or digest mismatch in {t}")
    require(stream.hexdigest() == expected["sha256"] and high and decimals, "Logical digest mismatch")
    return {"tables": actual, "sha256": stream.hexdigest(), "rows": sum(counts.values()),
            "bigint_fields_above_safe_integer": high, "decimal_fields": decimals}


def binding(value):
    if value is None:
        return "NULL"
    require(type(value) in (str, int), "Unsupported parameter")
    # Hex transports only bytes to session variables. No values enter the SQL template.
    return "CONVERT(X'" + str(value).encode().hex() + "' USING utf8mb4)"


def insert_sql(t, rows):
    require(t in ACTIVE and 0 < len(rows) <= LIMIT, "Table or batch outside allowlist")
    columns = COLUMNS[t]
    require(all(row.keys() == columns.keys() for row in rows), "Column mismatch")
    names = ",".join(f"`{k}`" for k in columns)
    group = "(" + ",".join("?" for _ in columns) + ")"
    template = f"INSERT INTO `{t}` ({names}) VALUES " + ",".join(group for _ in rows)
    params = [binding(row[k]) for row in rows for k in columns]
    variables = [f"@p{i}" for i in range(len(params))]
    assignments = ",".join(f"{key}={value}" for key, value in zip(variables, params))
    return (f"SET {assignments};\nPREPARE fixture_insert FROM '{template}';\n"
            f"EXECUTE fixture_insert USING {','.join(variables)};\n"
            "SELECT ROW_COUNT(),@@warning_count;\nDEALLOCATE PREPARE fixture_insert;\n")


def exchange(client, statements):
    # One bounded response at a time. A batch-mode MySQL error closes the connection.
    end = b"S3C1_END\n"
    client.stdin.write(statements.encode() + b"\nSELECT 'S3C1_END';\n")
    client.stdin.flush()
    result = bytearray()
    while not result.endswith(end):
        require(select.select([client.stdout], [], [], 30)[0], "Baseline response timeout")
        chunk = os.read(client.stdout.fileno(), 65536)
        if not chunk:
            err = client.stderr.readline().decode(errors="replace")
            code = re.search(r"ERROR [0-9]+(?: \([A-Z0-9]+\))?", err)
            raise lab.Unsafe(code[0] if code else "Baseline client disconnected")
        result.extend(chunk)
        require(len(result) < 2**20, "Response exceeded smoke limit")
    return result[:-len(end)].decode().splitlines()


def grouped(batch):
    # The pinned schema is topologically ordered. Earlier windows already exist.
    for t in BLOCKS:
        rows = [row for name, row in batch if name == t]
        if rows:
            yield t, rows


def insert_all(client, rows, tables=TABLES):
    inserted = Counter()
    for batch in batches(rows):
        for t, chunk in grouped(batch):
            try:
                status = exchange(client, insert_sql(t, chunk))
            except lab.Unsafe as exc:
                raise lab.Unsafe(f"Insert failed in {t}: {exc}") from exc
            require(status == [f"{len(chunk)}\t0"], f"Insert count or warning in {t}")
            inserted[t] += len(chunk)
    require(all(inserted[t] == tables[t]["rows"] for t in TABLES), "Inserted counts differ")
    return inserted


def key(t, row):
    return tuple(normalize("bigint", row[k]) for k in KEYS[t])


def readback(client, rows):
    # Request only this window's integer primary keys. Reconstruct original emission order.
    for batch in batches(rows):
        found = {}
        for t, chunk in grouped(batch):
            require(t in ACTIVE, "Unexpected readback table")
            cols = COLUMNS[t]
            projection = ",".join(f"IFNULL(HEX(CAST(`{k}` AS CHAR CHARACTER SET utf8mb4)),'-')" for k in cols)
            pk = ",".join(f"`{k}`" for k in KEYS[t])
            ids = ",".join("(" + ",".join(key(t, row)) + ")" for row in chunk)
            lines = exchange(client, f"SELECT {projection} FROM `{t}` WHERE ({pk}) IN ({ids});")
            require(len(lines) == len(chunk), f"Readback count mismatch in {t}")
            for line in lines:
                values = [None if s == "-" else bytes.fromhex(s).decode() for s in line.split("\t")]
                actual = dict(zip(cols, values, strict=True))
                identity = t, key(t, actual)
                require(identity not in found, "Duplicate stored key")
                found[identity] = actual
        for t, expected in batch:
            actual = found.pop((t, key(t, expected)))
            yield t, {k: actual[k] for k in expected}
        require(not found, "Unmatched stored rows")


def integrity(client, tables=TABLES):
    counts = exchange(client, " UNION ALL ".join(
        f"SELECT '{t}',COUNT(*) FROM `{t}`" for t in BLOCKS) + ";")
    actual = {name: int(n) for name, n in (row.split("\t") for row in counts)}
    require(actual == {t: v["rows"] for t, v in tables.items()}, "Stored table counts differ")
    checks = []
    for t, block in BLOCKS.items():
        for fields, parent, targets in re.findall(r"FOREIGN KEY \(([^)]+)\) REFERENCES (\w+) \(([^)]+)\)", block):
            cols = fields.split(", ")
            present = " AND ".join(f"c.`{k}` IS NOT NULL" for k in cols)
            match = " AND ".join(f"p.`{a}`=c.`{b}`" for a, b in zip(targets.split(", "), cols, strict=True))
            checks.append(f"SELECT COUNT(*) FROM `{t}` c WHERE {present} AND NOT EXISTS "
                          f"(SELECT 1 FROM `{parent}` p WHERE {match})")
    require(len(checks) == 29, "FK coverage")
    checks += [
        "SELECT COUNT(*) FROM order_items WHERE line_total <> quantity*unit_price",
        "SELECT COUNT(*) FROM orders o LEFT JOIN (SELECT order_id, SUM(line_total) AS amount, "
        "MIN(currency) AS low_currency, MAX(currency) AS high_currency FROM order_items GROUP BY order_id) "
        "i ON i.order_id=o.id WHERE i.order_id IS NULL OR o.total_amount<>o.subtotal+o.shipping_amount "
        "OR i.amount<>o.subtotal OR i.low_currency<>o.currency OR i.high_currency<>o.currency",
        "SELECT COUNT(*) FROM orders o LEFT JOIN payments p ON p.order_id=o.id "
        "WHERE p.id IS NULL OR p.amount<>o.total_amount OR p.currency<>o.currency",
        "SELECT COUNT(*) FROM (SELECT order_id FROM payments GROUP BY order_id HAVING COUNT(*)<>1) d",
    ]
    require(exchange(client, " UNION ALL ".join(checks) + ";") == ["0"] * len(checks),
            "Foreign key or monetary integrity failure")


def guard(runtime, client):
    require(set(runtime._children) == {"baseline"}, "Unexpected server")
    sock = runtime.verified_socket("baseline")
    smoke.check_identity(smoke.probe(client, smoke.IDENTITY), runtime._uuids["baseline"], sock.parent.parent)
    sql = b"""SELECT DATABASE(),@@foreign_key_checks,@@unique_checks,@@autocommit,
    (FIND_IN_SET('STRICT_TRANS_TABLES',@@sql_mode)>0 OR FIND_IN_SET('STRICT_ALL_TABLES',@@sql_mode)>0);
"""
    require(smoke.probe(client, sql) == DATABASE + "\t1\t1\t1\t1", "Unsafe baseline session")


def validate(client):
    integrity(client)
    return reconcile(readback(client, fixtures()))


def load(runtime, client):
    smoke.select_fresh_database(client, DATABASE)
    guard(runtime, client)
    empty = " + ".join(f"EXISTS(SELECT 1 FROM `{t}`)" for t in BLOCKS)
    metadata = exchange(client, DDL + smoke.METADATA.format(nonempty=empty))
    structure = smoke.verify_metadata("\n".join(metadata))
    guard(runtime, client)
    exchange(client, "START TRANSACTION;")
    try:
        inserted = insert_all(client, fixtures())
        guard(runtime, client)
        before = validate(client)
        guard(runtime, client)
        exchange(client, "COMMIT;")
    except BaseException:
        # If the CLI has exited, disconnect rolls back the open InnoDB transaction.
        if client.poll() is None:
            try:
                guard(runtime, client)
                exchange(client, "ROLLBACK;")
            except (OSError, lab.Unsafe):
                pass
        raise
    guard(runtime, client)
    after = validate(client)
    require(before == after, "Post-commit mismatch")
    return {"schema_before_load": structure, "indexes": smoke.INDEXES, "inserted": sum(inserted.values()),
            "stored": after, "foreign_keys_checked": 29, "orphans": 0, "duplicate_keys": 0,
            "monetary_checks_passed": True, "pre_and_post_commit_match": True}


def run():
    require(reconcile(fixtures())["rows"] == 8785, "Unexpected input")
    smoke.preflight()
    initial = smoke.listeners()
    with lab.Lab() as runtime:
        root = runtime._root
        with runtime.phase(("baseline",)):
            pid = runtime._children["baseline"].pid
            with smoke.session(runtime, "baseline") as client:
                report = load(runtime, client)
            runtime.verified_socket("baseline")
        require(not Path("/proc", str(pid)).exists() and runtime.exits == {"baseline": 0},
                "Baseline did not exit cleanly")
    require(not os.path.lexists(root) and smoke.listeners() == initial, "Cleanup mismatch")
    return {"checkpoint": "S3C.1", "mysql": "8.0.46", "database": DATABASE, "schema_sha256": smoke.DIGEST,
            "s3b_sha256": SOURCE_SHA, "batch_limit": LIMIT, "shards_started": False,
            "socket_identity_verified": True, "strict_fk_unique_checks": True,
            "baseline_removed": True, "existing_listeners_unchanged": True, **report}


if __name__ == "__main__":
    require(sys.argv[1:] == ["--s3c1-baseline-only"], "Explicit baseline authorization required")
    lab.RUNTIME_ENABLED = True
    try:
        print(json.dumps(run(), indent=2))
    finally:
        lab.RUNTIME_ENABLED = False
