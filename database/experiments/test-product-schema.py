#!/usr/bin/env python3
"""Exercise the already-migrated local P2 schema and save JSON evidence."""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import select
import signal
import subprocess
import sys
from uuid import uuid4

DATABASE = "matjari_dev"
HOST = "desktop-feqilqq"
SOCKET = "/run/mysqld/mysqld.sock"
TABLES = "'products','product_media','inventory','inventory_movements'"


def now():
    return datetime.now(timezone.utc).isoformat()


def literal(value):
    """Encode fixture strings independently of SQL escape mode and locale."""
    return f"CONVERT(X'{value.encode('utf-8').hex()}' USING utf8mb4)"


def result(returncode, stdout, stderr):
    error = re.search(r"\bERROR (\d+) \(([0-9A-Z]+)\)", stderr)
    return {
        "exit_code": returncode,
        "stdout": stdout.rstrip("\n"),
        "stderr": stderr.rstrip("\n"),
        "mysql_errno": int(error[1]) if error else None,
        "sqlstate": error[2] if error else None,
    }


class Runner:
    def __init__(self, sudo_mysql):
        if sudo_mysql:
            # --no-defaults still allows login files. Redirect the client to
            # an empty source after sudo so root's login file is never read.
            auth = [
                "sudo", "-n", "--", "env", "-u", "MYSQL_PWD",
                "MYSQL_TEST_LOGIN_FILE=/dev/null", "mysql", "--no-defaults", "--user=root",
            ]
        else:
            auth = ["mysql", "--no-defaults", "--login-path=matjari-local"]
        self.command = auth + [
            "--protocol=SOCKET", f"--socket={SOCKET}", f"--database={DATABASE}",
            "--batch", "--raw", "--skip-column-names", "--unbuffered",
            "--skip-reconnect", "--local-infile=0", "--default-character-set=utf8mb4",
            "--connect-timeout=5",
        ]
        self.token = "p24-" + uuid4().hex
        self.tenants = [self.token + suffix for suffix in ("-a", "-b")]
        self.stores = [self.token + suffix for suffix in ("-a1", "-a2", "-b1")]
        self.armed = False
        self.evidence = {
            "started_at": now(), "run_id": self.token,
            "target": {"database": DATABASE, "socket": SOCKET, "host": HOST},
            "migration_application": "Operator-reported success. Runner executes no DDL.",
            "limitations": [
                "Only local MySQL 8.0.46 is in scope.",
                "Synthetic BLOB bytes exercise storage bounds, not WebP decoding.",
                "Rolled-back inserts can consume AUTO_INCREMENT values.",
            ],
            "tests": [], "statements": [], "unexpected_errors": [],
        }

    def run(self, sql):
        completed = subprocess.run(
            self.command, input=sql + "\n", text=True, encoding="utf-8",
            capture_output=True, timeout=25, check=False,
        )
        actual = result(completed.returncode, completed.stdout, completed.stderr)
        self.evidence["statements"].append({"sql": sql, "actual": actual})
        return actual

    def require_sql(self, sql):
        actual = self.run(sql)
        if actual["exit_code"]:
            raise RuntimeError(actual["stderr"])
        return actual["stdout"]

    def record(self, name, expected, actual, passed):
        self.evidence["tests"].append({
            "name": name, "expected": expected, "actual": actual, "passed": passed,
        })
        print(f"{'PASS' if passed else 'FAIL'} {name}", flush=True)

    def case(self, name, sql, *, errno=None, constraint=None, output=None, persist=False):
        # Uncommitted test statements roll back at disconnect, even when an
        # invalid insert unexpectedly succeeds. Only setup uses autocommit.
        actual = self.run(sql if persist else f"START TRANSACTION;\n{sql}")
        if errno is None:
            passed = actual["exit_code"] == 0 and (output is None or actual["stdout"] == output)
            expected = {"exit_code": 0, "stdout": output}
        else:
            passed = actual["mysql_errno"] == errno and actual["exit_code"] != 0
            passed = passed and (constraint is None or constraint in actual["stderr"])
            expected = {"mysql_errno": errno, "constraint_or_key": constraint}
        self.record(name, expected, actual, passed)
        if persist and not passed:
            raise RuntimeError(f"Fixture setup failed: {name}")

    def guard(self):
        query = (
            "SELECT DATABASE(), @@hostname, VERSION(), @@socket, "
            "@@SESSION.foreign_key_checks, @@SESSION.sql_mode, "
            "@@SESSION.transaction_isolation, CONNECTION_ID();"
        )
        values = self.require_sql(query).split("\t")
        database, hostname, version, socket, fk, mode, isolation, connection = values
        self.evidence["environment"] = dict(zip(
            ("database", "hostname", "version", "server_socket", "foreign_key_checks",
             "sql_mode", "isolation", "preflight_connection_id"), values,
        ))
        if (
            database != DATABASE or hostname.lower() != HOST
            or not re.fullmatch(r"8\.0\.46(?:[-+].*)?", version)
            or socket not in {SOCKET, "/var/run/mysqld/mysqld.sock"}
            or fk != "1"
            or not {"STRICT_TRANS_TABLES", "STRICT_ALL_TABLES"}.intersection(mode.split(","))
        ):
            raise RuntimeError("Target guard failed. Requires the approved host, socket, "
                               "database, MySQL 8.0.46, strict mode, and enabled FKs.")

    def schema(self):
        for table in ("products", "product_media", "inventory", "inventory_movements"):
            self.require_sql(f"SHOW CREATE TABLE {table};")

        def rows(sql):
            return set(self.require_sql(sql).splitlines())

        engines = rows(f"""
            SELECT table_name, engine FROM information_schema.tables
            WHERE table_schema=DATABASE() AND table_name IN ({TABLES});
        """)
        checks = rows(f"""
            SELECT table_name, constraint_name, enforced FROM information_schema.table_constraints
            WHERE constraint_schema=DATABASE() AND table_name IN ({TABLES})
              AND constraint_type='CHECK';
        """)
        expected_checks = {
            "products\tchk_products_price\tYES", "products\tchk_products_sku_format\tYES",
            "products\tchk_products_active\tYES", "inventory\tchk_inventory_reserved\tYES",
            "inventory_movements\tchk_movements_nonzero\tYES",
            "product_media\tchk_product_media_position\tYES",
            "product_media\tchk_product_media_type\tYES", "product_media\tchk_product_media_size\tYES",
        }
        columns = rows(f"""
            SELECT table_name, column_name, column_type, is_nullable,
                   COALESCE(collation_name, '-'), extra
            FROM information_schema.columns
            WHERE table_schema=DATABASE() AND table_name IN ({TABLES});
        """)
        expected_columns = {
            "products\tsku\tvarchar(80)\tNO\tutf8mb4_0900_ai_ci\t",
            "products\tactive\ttinyint(1)\tNO\t-\t",
            "products\timage_url\tvarchar(1000)\tYES\tutf8mb4_0900_ai_ci\t",
            "products\tprice\tdecimal(13,2)\tNO\t-\t",
            "inventory\tquantity_on_hand\tint unsigned\tNO\t-\t",
            "inventory\treserved_quantity\tint unsigned\tNO\t-\t",
            "inventory_movements\tquantity_delta\tbigint\tNO\t-\t",
            "product_media\tid\tbigint unsigned\tNO\t-\tauto_increment",
            "product_media\ttenant_id\tbigint unsigned\tNO\t-\t",
            "product_media\tstore_id\tbigint unsigned\tNO\t-\t",
            "product_media\tproduct_id\tbigint unsigned\tNO\t-\t",
            "product_media\tposition\ttinyint unsigned\tNO\t-\t",
            "product_media\tcontent_type\tvarchar(32)\tNO\tutf8mb4_0900_ai_ci\t",
            "product_media\timage_data\tmediumblob\tNO\t-\t",
            "product_media\tcreated_at\tdatetime(3)\tNO\t-\tDEFAULT_GENERATED",
            "product_media\tupdated_at\tdatetime(3)\tNO\t-\tDEFAULT_GENERATED on update CURRENT_TIMESTAMP(3)",
        }
        indexes = rows(f"""
            SELECT table_name, MIN(non_unique), GROUP_CONCAT(column_name ORDER BY seq_in_index)
            FROM information_schema.statistics
            WHERE table_schema=DATABASE() AND table_name IN ({TABLES}) AND index_type='BTREE'
            GROUP BY table_name, index_name;
        """)
        expected_indexes = {
            "products\t0\tid", "products\t0\ttenant_id,store_id,id", "products\t0\tstore_id,sku",
            "products\t1\ttenant_id,store_id,active", "products\t1\ttenant_id,store_id,category_id",
            "product_media\t0\tid", "product_media\t0\ttenant_id,store_id,product_id,position",
            "inventory\t0\tproduct_id", "inventory\t1\ttenant_id,store_id,product_id",
            "inventory_movements\t0\tid", "inventory_movements\t1\tproduct_id,created_at",
            "inventory_movements\t1\ttenant_id,store_id,created_at",
            "inventory_movements\t1\ttenant_id,store_id,product_id",
            "inventory_movements\t1\tactor_user_id",
        }
        fks = rows(f"""
            SELECT r.table_name, r.constraint_name, r.referenced_table_name, r.delete_rule,
                   GROUP_CONCAT(k.column_name ORDER BY k.ordinal_position),
                   GROUP_CONCAT(k.referenced_column_name ORDER BY k.ordinal_position)
            FROM information_schema.referential_constraints r
            JOIN information_schema.key_column_usage k
              ON k.constraint_schema=r.constraint_schema AND k.table_name=r.table_name
             AND k.constraint_name=r.constraint_name
            WHERE r.constraint_schema=DATABASE() AND r.table_name IN ({TABLES})
              AND k.referenced_table_schema=DATABASE()
            GROUP BY r.table_name,r.constraint_name,r.referenced_table_name,r.delete_rule;
        """)
        expected_fks = {
            "products\tfk_products_store\tstores\tRESTRICT\ttenant_id,store_id\ttenant_id,id",
            "products\tfk_products_category\tcategories\tRESTRICT\ttenant_id,store_id,category_id\ttenant_id,store_id,id",
            "inventory\tfk_inventory_product\tproducts\tRESTRICT\ttenant_id,store_id,product_id\ttenant_id,store_id,id",
            "inventory_movements\tfk_movements_product\tproducts\tRESTRICT\ttenant_id,store_id,product_id\ttenant_id,store_id,id",
            "inventory_movements\tfk_movements_actor\tusers\tSET NULL\tactor_user_id\tid",
            "product_media\tfk_product_media_product\tproducts\tCASCADE\ttenant_id,store_id,product_id\ttenant_id,store_id,id",
        }
        expected_engines = {f"{table}\tInnoDB" for table in
                            ("products", "product_media", "inventory", "inventory_movements")}
        passed = True
        for name, expected, actual in (
            ("InnoDB tables", expected_engines, engines),
            ("enforced checks", expected_checks, checks),
            ("column definitions", expected_columns, columns & expected_columns),
            ("BTREE index definitions", expected_indexes, indexes),
            ("scoped foreign keys and delete actions", expected_fks, fks),
        ):
            matches = expected == actual
            self.record(f"Schema: {name}", sorted(expected), sorted(actual), matches)
            passed = passed and matches
        if not passed:
            raise RuntimeError("Post-migration schema verification failed before fixtures.")

    def fixture_setup(self):
        labels = ", ".join(literal(slug) for slug in self.tenants)
        if self.require_sql(f"SELECT COUNT(*) FROM tenants WHERE slug IN ({labels});") != "0":
            raise RuntimeError("Fixture namespace already exists.")
        self.armed = True
        for slug in self.tenants:
            self.require_sql(f"INSERT INTO tenants (name,slug) VALUES ({literal(self.token)},{literal(slug)});")
        for slug, tenant in zip(self.stores, [self.tenants[0], self.tenants[0], self.tenants[1]]):
            self.require_sql(
                f"INSERT INTO stores (tenant_id,name,slug) SELECT id,{literal(self.token)},"
                f"{literal(slug)} FROM tenants WHERE slug={literal(tenant)};"
            )
        pairs = [self.require_sql(
            f"SELECT tenant_id,id FROM stores WHERE slug={literal(slug)};"
        ).split("\t") for slug in self.stores]
        return [(int(tenant), int(store)) for tenant, store in pairs]

    def product(self, scope, sku, active=1):
        tenant, store = scope
        return (
            "INSERT INTO products (tenant_id,store_id,sku,name,price,currency,active) "
            f"VALUES ({tenant},{store},{literal(sku)},{literal(self.token)},12.34,'EUR',{active});"
        )

    def test_constraints(self):
        primary, sibling, other = self.fixture_setup()
        sku = "P24-A_1"
        self.case("Valid product inserted", self.product(primary, sku), persist=True)
        product = int(self.require_sql(
            f"SELECT id FROM products WHERE tenant_id={primary[0]} AND store_id={primary[1]} "
            f"AND name={literal(self.token)} AND sku={literal(sku)};"
        ))
        tenant, store = primary
        self.case("Product price and currency round-trip",
                  f"SELECT price,currency FROM products WHERE id={product};", output="12.34\tEUR")

        for name, value in (
            ("empty", ""), ("lowercase", "abc"), ("whitespace", "A B"),
            ("blank", " "), ("trailing space", "ABC "), ("tab", "A\tB"),
            ("trailing newline", "ABC\n"), ("non-ASCII", "É"), ("punctuation", "AB.C"),
        ):
            self.case(f"Reject {name} SKU", self.product(primary, value),
                      errno=3819, constraint="chk_products_sku_format")
        for size in (1, 80):
            self.case(f"Accept {size}-character SKU", self.product(primary, "X" * size))
        self.case("Reject 81-character SKU", self.product(primary, "X" * 81), errno=1406)
        self.case("Reject same-store SKU", self.product(primary, sku),
                  errno=1062, constraint="uq_products_store_sku")
        self.case("Allow same SKU in another store", self.product(sibling, sku, active=0))
        for active in (-1, 2):
            self.case(f"Reject active={active}", self.product(primary, "ACTIVE", active),
                      errno=3819, constraint="chk_products_active")
        self.case("Reject invalid product store scope", self.product((other[0], store), "BAD-SCOPE"),
                  errno=1452, constraint="fk_products_store")
        self.case("Reject negative price", self.product(primary, "BAD-PRICE").replace(",12.34,", ",-0.01,"),
                  errno=3819, constraint="chk_products_price")

        def media(position, size=1, mime="image/webp", scope=primary):
            return (
                "INSERT INTO product_media (tenant_id,store_id,product_id,position,content_type,image_data) "
                f"VALUES ({scope[0]},{scope[1]},{product},{position},{literal(mime)},"
                f"REPEAT(_binary'x',{size}));"
            )

        for scope, label in ((sibling, "other store in tenant"), (other, "other tenant"),
                             ((other[0], store), "mismatched tenant/store")):
            self.case(f"Reject media scope: {label}", media(1, scope=scope),
                      errno=1452, constraint="fk_product_media_product")
        for position in (0, 6):
            self.case(f"Reject image position {position}", media(position),
                      errno=3819, constraint="chk_product_media_position")
        for size in (0, 1, 262144, 262145):
            accepted = size in (1, 262144)
            sql = media(1, size)
            if accepted:
                sql += " SELECT OCTET_LENGTH(image_data) FROM product_media WHERE id=LAST_INSERT_ID();"
            self.case(f"Image size {size} bytes", sql, output=str(size) if accepted else None,
                      errno=None if accepted else 3819, constraint=None if accepted else "chk_product_media_size")
        for mime in ("image/png", "IMAGE/WEBP", "image/WebP", "image/webp "):
            self.case(f"Reject MIME {mime!r}", media(1, mime=mime),
                      errno=3819, constraint="chk_product_media_type")
        for position in range(1, 5):
            self.case(f"Accept image position {position}", media(position), persist=True)
        self.case("Reject duplicate image position", media(1), errno=1062,
                  constraint="uq_product_media_scope_position")
        self.race(media(5), product)
        self.case("Five image positions persisted",
                  f"SELECT position FROM product_media WHERE product_id={product} ORDER BY position;",
                  output="1\n2\n3\n4\n5")
        self.case("Product delete cascades to media",
                  f"DELETE FROM products WHERE id={product} AND tenant_id={tenant} AND store_id={store}; "
                  f"SELECT COUNT(*) FROM product_media WHERE product_id={product};", output="0")
        self.case("Cascade test rolled back",
                  f"SELECT COUNT(*) FROM product_media WHERE product_id={product};", output="5")

        def inventory(on_hand, reserved, scope=primary):
            return (
                "INSERT INTO inventory (tenant_id,store_id,product_id,quantity_on_hand,reserved_quantity) "
                f"VALUES ({scope[0]},{scope[1]},{product},{on_hand},{reserved});"
            )

        def movement(delta, scope=primary, actor="NULL"):
            return (
                "INSERT INTO inventory_movements "
                "(tenant_id,store_id,product_id,actor_user_id,movement_type,quantity_delta,note) "
                f"VALUES ({scope[0]},{scope[1]},{product},{actor},'adjustment',{delta},{literal(self.token)});"
            )

        for delta in (4294967295, -4294967295):
            self.case(f"Movement delta {delta} round-trip", movement(delta) +
                      " SELECT quantity_delta FROM inventory_movements WHERE id=LAST_INSERT_ID();",
                      output=str(delta))
        self.case("Reject zero movement", movement(0), errno=3819, constraint="chk_movements_nonzero")
        self.case("Reject wrong-store movement", movement(1, sibling),
                  errno=1452, constraint="fk_movements_product")
        # ID zero is not guaranteed absent on an arbitrary server. Select an
        # unused actor ID before testing the FK.
        absent_actor = self.require_sql("SELECT COUNT(*) FROM users WHERE id=0;")
        if absent_actor != "0":
            raise RuntimeError("Actor FK fixture requires unused user ID 0.")
        self.case("Reject missing movement actor", movement(1, actor=0),
                  errno=1452, constraint="fk_movements_actor")
        self.case("Reject wrong-store inventory", inventory(1, 0, sibling),
                  errno=1452, constraint="fk_inventory_product")
        for on_hand, reserved in ((-1, 0), (1, -1), (4294967296, 0)):
            self.case(f"Reject out-of-range inventory ({on_hand},{reserved})",
                      inventory(on_hand, reserved), errno=1264)
        self.case("Reject reservations above on-hand stock", inventory(1, 2),
                  errno=3819, constraint="chk_inventory_reserved")
        self.case("Reject reduction below reserved stock", inventory(5, 4) +
                  f" UPDATE inventory SET quantity_on_hand=3 WHERE product_id={product};",
                  errno=3819, constraint="chk_inventory_reserved")
        self.case("Accept full unsigned stock with equal reservation and restrict product deletion",
                  inventory(4294967295, 4294967295) +
                  f" DELETE FROM products WHERE id={product};",
                  errno=1451, constraint="fk_inventory_product")
        self.case("Movement history restricts product deletion", movement(1) +
                  f" DELETE FROM products WHERE id={product};",
                  errno=1451, constraint="fk_movements_product")
        self.case("Second inventory row is rejected", inventory(0, 0) + inventory(1, 0),
                  errno=1062, constraint="PRIMARY")

    def race(self, insert, product):
        # Emit a marker after taking the unique-key lock and hold it while the
        # second CLI connection attempts the same insert.
        sql = (
            "START TRANSACTION;\n" + insert +
            "\nSELECT CONNECTION_ID(); DO SLEEP(4); SELECT NOW(6); COMMIT;\n"
        )
        contender = (
            "SET SESSION innodb_lock_wait_timeout=8; "
            "SELECT CONNECTION_ID(), NOW(6); " + insert
        )
        with subprocess.Popen(
            self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8",
        ) as holder:
            assert holder.stdin and holder.stdout
            first = ""
            loser = None
            try:
                holder.stdin.write(sql)
                holder.stdin.flush()
                if select.select([holder.stdout], [], [], 10)[0]:
                    first = holder.stdout.readline().strip()
                if first.isdecimal():
                    loser = self.run(contender)
                stdout, stderr = holder.communicate(timeout=12)
            except BaseException:
                holder.kill()
                holder.communicate()
                raise
            winner = result(holder.returncode, stdout, stderr)

        self.evidence["statements"].append({"sql": sql, "actual": winner, "first_output": first})
        second = loser["stdout"].split("\t") if loser else []
        observed = self.require_sql(
            f"SELECT COUNT(*) FROM product_media WHERE product_id={product} AND position=5;"
        )
        passed = (
            winner["exit_code"] == 0 and first.isdecimal() and len(second) == 2
            and second[0].isdecimal() and first != second[0] and second[1] < winner["stdout"]
            and loser["exit_code"] != 0 and loser["mysql_errno"] == 1062
            and "uq_product_media_scope_position" in loser["stderr"] and observed == "1"
        )
        self.record(
            "Two independent sessions compete for position 5",
            {"holder": "commit", "contender": 1062, "overlap": True, "position_5_rows": 1},
            {"holder_connection_id": first, "holder": winner, "contender": loser,
             "position_5_rows": observed}, passed,
        )

    def cleanup(self):
        if not self.armed:
            return
        label = literal(self.token)
        tenants = ", ".join(literal(slug) for slug in self.tenants)
        stores = ", ".join(literal(slug) for slug in self.stores)
        product_scope = (
            "FROM products p JOIN stores s ON s.id=p.store_id AND s.tenant_id=p.tenant_id "
            "JOIN tenants t ON t.id=s.tenant_id "
            f"WHERE p.name={label} AND s.name={label} AND s.slug IN ({stores}) "
            f"AND t.name={label} AND t.slug IN ({tenants})"
        )
        # All stock rows and non-setup product writes run without a commit.
        # The committed media belongs to the fixture product and cascades.
        self.require_sql(
            f"START TRANSACTION; DELETE p {product_scope}; "
            f"DELETE s FROM stores s JOIN tenants t ON t.id=s.tenant_id "
            f"WHERE s.name={label} AND s.slug IN ({stores}) AND t.name={label} AND t.slug IN ({tenants}); "
            f"DELETE FROM tenants WHERE name={label} AND slug IN ({tenants}); COMMIT;"
        )
        left = self.require_sql(
            "SELECT "
            f"(SELECT COUNT(*) FROM tenants WHERE name={label} AND slug IN ({tenants})),"
            f"(SELECT COUNT(*) FROM stores WHERE name={label} AND slug IN ({stores})),"
            f"(SELECT COUNT(*) FROM products WHERE name={label});"
        )
        if left != "0\t0\t0":
            raise RuntimeError(f"Fixture cleanup verification reported remaining rows: {left}")
        self.evidence["cleanup"] = {"verified": True, "remaining_tenants_stores_products": [0, 0, 0]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sudo-mysql", action="store_true",
                        help="Use operator-authorized local socket root via noninteractive sudo")
    args = parser.parse_args()
    runner = Runner(args.sudo_mysql)

    def interrupt(signum, _frame):
        raise KeyboardInterrupt(f"Received signal {signum}")

    signal.signal(signal.SIGTERM, interrupt)
    try:
        runner.guard()
        runner.schema()
        runner.test_constraints()
    except (Exception, KeyboardInterrupt) as error:
        runner.evidence["unexpected_errors"].append(f"{type(error).__name__}: {error}")
    finally:
        try:
            runner.cleanup()
        except (Exception, KeyboardInterrupt) as error:
            runner.evidence["unexpected_errors"].append(f"Cleanup failed: {error}")
            runner.evidence["cleanup"] = {"verified": False, "fixture_token": runner.token}
        runner.evidence.setdefault("cleanup", {"required": False})

    tests = runner.evidence["tests"]
    summary = {
        "passed": sum(test["passed"] for test in tests),
        "failed": sum(not test["passed"] for test in tests),
        "unexpected_errors": len(runner.evidence["unexpected_errors"]),
    }
    runner.evidence["summary"] = summary
    runner.evidence["finished_at"] = now()
    output = Path(__file__).resolve().parents[2] / "docs/db102/evidence" / f"{runner.token}.json"
    with output.open("x", encoding="utf-8") as file:
        json.dump(runner.evidence, file, indent=2, ensure_ascii=False)
        file.write("\n")
    print(f"{summary['passed']} passed, {summary['failed']} failed, "
          f"{summary['unexpected_errors']} unexpected errors. Evidence: {output}")
    for error in runner.evidence["unexpected_errors"]:
        print(error, file=sys.stderr)
    return int(bool(summary["failed"] or summary["unexpected_errors"]))


if __name__ == "__main__":
    sys.exit(main())
