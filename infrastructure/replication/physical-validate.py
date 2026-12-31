"""Validate only the isolated T08 physical candidate. No server writes."""
import time
import hashlib
import json
import re
import runpy
import subprocess
import sys
from pathlib import Path

state, node, volume, image, phase = sys.argv[1:]
state = Path(state)
cid = (state / "container").read_text().strip()
run_id = (state / "id").read_text().strip()
source = "2dd61afe-0391-11f2-b226-00155d801291"
boundary = source + ":1-10972"


def record(*fields):
    print(time.strftime("%FT%TZ", time.gmtime()), *fields, flush=True)


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def inspect():
    require(re.fullmatch("[0-9a-f]{64}", cid), "Invalid container ID")
    d, = json.loads(subprocess.check_output(["docker", "container", "inspect", cid]))
    cfg, host = d["Config"], d["HostConfig"]
    mounts = [(m.get("Name"), m["Destination"], m["RW"]) for m in d["Mounts"]
              if m["Type"] != "tmpfs"]
    require(d["Id"] == cid and d["Name"] == "/" + node and cfg["Image"] == image
            and cfg["User"] == "999:999" and cfg["Entrypoint"] == ["mysqld"]
            and cfg["Labels"]["matjari.t08.physical"] == run_id
            and host["NetworkMode"] == "none" and not host["PortBindings"]
            and host["ReadonlyRootfs"] and not host["Privileged"]
            and host["RestartPolicy"]["Name"] in ("no", "")
            and mounts == [(volume, "/var/lib/mysql", True)]
            and d["State"]["Status"] == phase, "Candidate isolation or identity mismatch")


def sql(query):
    return subprocess.check_output([
        "docker", "exec", "--user", "0:0", cid, "mysql", "--no-defaults",
        "--protocol=SOCKET", "--socket=/var/run/mysqld/hiba.sock", "-uroot",
        "--skip-reconnect", "--local-infile=0", "-BNr", "-D", "matjari_shared",
        "-e", query], text=True).rstrip("\n")


def sealed():
    require(sql(f"""SELECT CURRENT_USER()='root@localhost' AND @@server_id=8203
      AND @@server_uuid NOT IN ('{source}','2a538908-03bf-11f2-bf76-abd73584f53f',
      '3126e6b2-d46b-11f1-a74e-00155df7b1f1') AND @@datadir='/var/lib/mysql/'
      AND @@skip_networking AND @@super_read_only AND @@read_only AND @@gtid_mode='ON'
      AND @@event_scheduler='DISABLED' AND @@innodb_page_size=16384
      AND @@lower_case_table_names=0 AND NOT @@local_infile
      AND (SELECT COUNT(*) FROM information_schema.plugins WHERE plugin_name='auth_socket'
           AND plugin_status='ACTIVE')=1
      AND (SELECT COUNT(*) FROM mysql.user)=5
      AND (SELECT COUNT(*) FROM mysql.user WHERE account_locked='N')=2
      AND (SELECT COUNT(*) FROM mysql.user WHERE Host='localhost' AND account_locked='N'
        AND ((User='root' AND plugin='auth_socket') OR (User='t08_stream'
        AND plugin='caching_sha2_password' AND ssl_type='SPECIFIED'
        AND x509_issuer='/CN=t08-ca' AND x509_subject='/CN=t08-hiba')))=2
      AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_connection_configuration)
      AND NOT EXISTS(SELECT 1 FROM information_schema.schemata WHERE schema_name NOT IN
        ('matjari_shared','mysql','sys','information_schema','performance_schema'))""") == "1"
      and not sql("SHOW REPLICA STATUS"), "Identity, authentication, isolation or channel mismatch")
    gap = sql(f"""SELECT CONCAT('missing=',GTID_SUBTRACT('{boundary}',@@global.gtid_executed),
      ', extra=',GTID_SUBTRACT(@@global.gtid_executed,'{boundary}'))""")
    require(gap == "missing=, extra=", "Stop for GTID reconciliation: " + gap)
    record("sealed", sql("SELECT @@server_uuid,@@global.gtid_executed,@@global.gtid_purged"))
    record("socket", sql("SELECT CURRENT_USER(),@@server_id,@@skip_networking,@@read_only,@@super_read_only,@@gtid_mode,@@event_scheduler"))


def verify_subtotals():
    """Hash aggregate in memory, with signed 64-bit cents and no server temp files."""
    from array import array

    def rows(query):
        cmd = ["docker", "exec", "--user", "0:0", cid, "mysql", "--no-defaults",
               "--protocol=SOCKET", "--socket=/var/run/mysqld/hiba.sock", "-uroot",
               "--skip-reconnect", "--local-infile=0", "--quick", "-BNr", "-D",
               "matjari_shared", "-e", query]
        with subprocess.Popen(cmd, stdout=subprocess.PIPE) as client:
            try:
                for line in client.stdout:
                    key, amount = line.split()
                    yield divmod(int(key), 8192), int(amount)
            finally:
                client.stdout.close()
            require(client.wait() == 0, "Read-only stream failed")

    pages = {}
    items = 0
    record("starting exact line aggregation")
    for (page, slot), cents in rows(
            "SELECT order_id,CAST(line_total*100 AS SIGNED) FROM order_items FORCE INDEX (PRIMARY)"):
        if page not in pages:
            require(len(pages) < 4096, "Aggregate reached 256 MiB memory limit")
            pages[page] = array("q", [-1]) * 8192
        block = pages[page]
        require(cents >= 0, "Negative item amount")
        block[slot] = max(0, block[slot]) + cents
        items += 1
        if items % 2000000 == 0:
            record("items streamed", items)
    require(items == 14001326, "Incomplete item stream")
    record("aggregated", items, "items, bytes", len(pages) * 65536)
    orders = bad = 0
    for (page, slot), cents in rows(
            "SELECT id,CAST(subtotal*100 AS SIGNED) FROM orders FORCE INDEX (PRIMARY) "
            "WHERE checkout_reference LIKE 'c86200b4-b09d-45f7-8d87-%'"):
        if page not in pages or pages[page][slot] < 0 or pages[page][slot] != cents:
            bad += 1
        orders += 1
        if orders % 2000000 == 0:
            record("subtotals compared", orders)
    record("generated orders", orders, "bad subtotals", bad)
    require(orders == 10000000 and bad == 0, "Generated subset: lines")


if __name__ == "t08_subtotals_only":
    require(phase == "running", "Expected running candidate")
    inspect()
    verify_subtotals()
    inspect()
    sealed()
    record("Subtotals and final seal passed")
    sys.exit(0)

inspect()
if phase == "created":
    sys.exit(0)
require(phase == "running", "Unexpected phase")
sealed()
baseline = Path(__file__).with_name("expected-counts.tsv").read_bytes()
require(hashlib.sha256(baseline).hexdigest() ==
        "ecbcbee4768d52bdd0dcde9c03db0135d2f45224fc6bacdfbec16a404553a0e4", "Counts pin")
counts = dict(line.split("\t") for line in baseline.decode().splitlines())
require(len(counts) == 24 and sum(map(int, counts.values())) == 74308796, "Baseline")
inventory = sql("""SELECT table_name FROM information_schema.tables
 WHERE table_schema=DATABASE() AND engine='InnoDB' AND table_type='BASE TABLE'""")
require(set(inventory.splitlines()) == set(counts), "Table inventory")
require(sql("""SELECT (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE())=24
 AND NOT EXISTS(SELECT 1 FROM information_schema.partitions WHERE table_schema=DATABASE() AND partition_name IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM information_schema.triggers WHERE trigger_schema=DATABASE())
 AND NOT EXISTS(SELECT 1 FROM information_schema.events WHERE event_schema=DATABASE())
 AND NOT EXISTS(SELECT 1 FROM information_schema.routines WHERE routine_schema=DATABASE())
 AND (SELECT COUNT(*) FROM db102_shared_seed_runs WHERE run_id='final2026'
 AND next_order=10000001 AND items_loaded=14001325 AND verified_through=10000000
 AND ABS(load_seconds-16320.082191228908)<0.001)=1""") == "1", "Schema or checkpoint")
control = "db102_shared_seed_runs"
layout = sql(f"""SELECT column_name,column_type,is_nullable,COALESCE(collation_name,'-')
 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='{control}'
 ORDER BY ordinal_position""")
require(layout.splitlines() == [
    "run_id\tvarchar(20)\tNO\tascii_bin", "config\tjson\tNO\t-", "stores_json\tjson\tNO\t-",
    "next_order\tbigint unsigned\tNO\t-", "items_loaded\tbigint unsigned\tNO\t-",
    "load_seconds\tdouble\tNO\t-", "verified_through\tbigint unsigned\tNO\t-"
], "Loader schema mismatch")
require(sql(f"""SELECT index_name,column_name FROM information_schema.statistics
 WHERE table_schema=DATABASE() AND table_name='{control}'""") == "PRIMARY\trun_id", "Loader key")
require(sql(f"""SELECT JSON_EXTRACT(config,'$.version')=1 AND JSON_EXTRACT(config,'$.totalOrders')=10000000
 AND JSON_EXTRACT(config,'$.seed')=28102 AND JSON_EXTRACT(config,'$.batch')=2000
 FROM {control} WHERE run_id='final2026'""") == "1", "Loader configuration")
record("checkpoint", sql(f"SELECT run_id,next_order,items_loaded,verified_through,load_seconds FROM {control}"))
# Repeat the Batch B normalization for the 23 reference definitions.
ref = runpy.run_path(str(Path(__file__).with_name("reconcile-b.py")))
lab = ref["ddl"](ref["read"]("full-tested-schema.sql"))
require(set(lab) == set(counts) - {"db102_shared_seed_runs"}, "DDL reference mismatch")
for table, definition in lab.items():
    definition = re.sub(r'^  KEY `(?:ix_audit_time_id|ix_stores_status_name_id)` .*?,\n',
                        '', definition, flags=re.M)
    definition = re.sub(r"_latin1(?='[ -~]*?')", "_utf8mb4", definition)
    actual = sql(f"SHOW CREATE TABLE `{table}`").split("\t", 1)[1]
    require(ref["ddl"](actual).get(table) == definition, "DDL mismatch " + table)

record("schema and indexes matched", sql("""SELECT COUNT(DISTINCT table_name,index_name)
 FROM information_schema.statistics WHERE table_schema=DATABASE()"""))
for table, expected in counts.items():
    require(sql(f"SELECT COUNT(*) FROM `{table}`") == expected, "Count mismatch " + table)
    record("rows", table, expected)

groups = {}
for row in sql("""SELECT table_name,constraint_name,column_name,referenced_table_schema,
 referenced_table_name,referenced_column_name FROM information_schema.key_column_usage
 WHERE table_schema=DATABASE() AND referenced_table_name IS NOT NULL
 ORDER BY table_name,constraint_name,ordinal_position""").splitlines():
    t, k, c, db, p, r = row.split("\t")
    require(db == "matjari_shared" and t in counts and p in counts and
            all(re.fullmatch("[a-zA-Z_0-9]+", x) for x in (c, r)), "Unexpected FK")
    groups.setdefault((t, k, p), []).append((c, r))
require(len(groups) == 29, "Expected 29 foreign keys")
for (t, k, p), cols in groups.items():
    record("checking FK", t, k)
    nonnull = " AND ".join(f"a.`{c}` IS NOT NULL" for c, _ in cols)
    join = " AND ".join(f"a.`{c}`=b.`{r}`" for c, r in cols)
    require(not sql(f"SELECT 1 FROM `{t}` a WHERE {nonnull} AND NOT EXISTS "
                    f"(SELECT 1 FROM `{p}` b WHERE {join}) LIMIT 1"), f"Orphan in {t}.{k}")
print("29 foreign keys verified", flush=True)
# Shared loader verify queries at ead0ccd37505, bound to final2026.
require(sql("""SELECT COUNT(*) AS orders,
    SUM(status='cancelled') AS cancelled,
    SUM(total_amount<>subtotal+shipping_amount) AS bad_totals
    FROM orders WHERE checkout_reference LIKE 'c86200b4-b09d-45f7-8d87-%'""").split() == "10000000 400525 0".split(), "Generated subset: counts")
require(sql("""SELECT COUNT(*) AS items,
    SUM(i.tenant_id<>o.tenant_id OR i.store_id<>o.store_id OR i.currency<>o.currency OR i.line_total<>i.unit_price*i.quantity) AS bad_items
    FROM orders o JOIN order_items i ON i.order_id=o.id WHERE o.checkout_reference LIKE 'c86200b4-b09d-45f7-8d87-%'""").split() == "14001325 0".split(), "Generated subset: items")
record("verified generated items")
require(sql("""SELECT COUNT(*) AS payments,
    COUNT(DISTINCT p.order_id) AS distinct_orders,
    SUM(p.amount<>o.total_amount OR p.currency<>o.currency OR p.status<>CASE o.payment_status WHEN 'paid' THEN 'succeeded' WHEN 'failed' THEN 'failed' WHEN 'refunded' THEN 'refunded' ELSE 'pending' END) AS bad_payments
    FROM orders o JOIN payments p ON p.order_id=o.id WHERE o.checkout_reference LIKE 'c86200b4-b09d-45f7-8d87-%'""").split() == "10000000 10000000 0".split(), "Generated subset: payments")
record("verified generated payments")
require(sql("""SELECT COUNT(*) AS events,SUM(e.event_type='purchase') AS purchases,SUM(e.event_type='order_cancelled') AS cancelled,
    SUM(o.id IS NULL OR e.tenant_id<>o.tenant_id OR e.store_id<>o.store_id OR e.customer_id<>o.customer_id) AS bad_scope
    FROM events e LEFT JOIN orders o ON o.id=CAST(JSON_UNQUOTE(JSON_EXTRACT(e.metadata,'$.seedOrderId')) AS UNSIGNED)
    WHERE JSON_UNQUOTE(JSON_EXTRACT(e.metadata,'$.run'))='final2026'""").split() == "40000000 10000000 400525 0".split(), "Generated subset: events")
record("verified generated events")
verify_subtotals()
record("verified generated lines")
inspect()
sealed()
print("Offline validation passed. No replication or cutover.")
