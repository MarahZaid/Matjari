"""S4B.1 unsharded MySQL reference. Fixed cases only. No shard executor."""
from datetime import date
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sys

import baseline as b
import lab
from lab import require
import reference_cases as cases
import smoke

PINS = {
    "s3a": "faeda4252f219ac8fd630509baaddbdbba37899358c405b5919295f4f5e9c5c8",
    "s3a2": "90d44fe48d7f8527d353c87b4b7cae923043005c69950974e5bcedd4b28759c3",
    "s3a3": "087a89be59062994c72cd6ee1cf7534371119dabc08ab44825260f4beddb9414",
    "s3b": b.SOURCE_SHA,
    "s3c1": "46120d9da458530375f1901d086c9a57f1d8d02596337396281b8b3337571156",
    "s3c2": "94abd6340e052155bbca756cf932f8eddfcc34f308d74ce3ad5480113ca6825d",
}
ID = "CAST(? AS UNSIGNED)"
STORE = f"o.tenant_id={ID} AND o.store_id={ID}"
WINDOW = "o.placed_at>=? AND o.placed_at<DATE_ADD(?, INTERVAL 1 DAY)"
EVENT_WINDOW = WINDOW.replace("o.placed_at", "e.event_time")
MEMBER = (" FROM tenant_memberships m JOIN tenants t ON t.id=m.tenant_id JOIN users u ON u.id=m.user_id "
          f"WHERE m.tenant_id={ID} AND m.user_id={ID} AND m.role IN ('seller','owner') "
          "AND t.status='active' AND u.status='active'")
HEADER = ("SELECT o.tenant_id,o.store_id,o.id,o.customer_id,o.status,o.payment_status,"
          "o.currency,o.total_amount,o.placed_at FROM orders o WHERE ")
HEAD = "tenantId storeId orderId customerId status paymentStatus currency total placedAt"
SALE = "SUM(IF(o.status='cancelled',0.00,o.total_amount))"
PRODUCT = ("SELECT p.tenant_id,p.store_id,p.id,p.name,p.currency,p.price,p.active,"
           "i.quantity_on_hand,i.reserved_quantity,i.quantity_on_hand-i.reserved_quantity "
           "FROM products p LEFT JOIN inventory i ON i.tenant_id=p.tenant_id "
           "AND i.store_id=p.store_id AND i.product_id=p.id "
           f"WHERE p.tenant_id={ID} AND p.store_id={ID}")
PRODUCT_FIELDS = "tenantId storeId productId name currency price active onHand reserved available"
CATALOG = {
    "member": ("SELECT COUNT(*)" + MEMBER, "n"),
    "store": ("SELECT COUNT(*)" + MEMBER + f" AND EXISTS (SELECT 1 FROM stores s WHERE s.tenant_id=m.tenant_id AND s.id={ID})", "n"),
    "merchantSales": (f"SELECT o.currency,o.status,COUNT(*),{SALE},SUM(IF(o.payment_status='paid',o.total_amount,0.00)) "
                      f"FROM orders o WHERE {STORE} AND {WINDOW} GROUP BY o.currency,o.status ORDER BY o.currency,o.status",
                      "currency status n gross paid"),
    "products": (PRODUCT + f" AND p.id>{ID} ORDER BY p.id LIMIT ?", PRODUCT_FIELDS),
    "oneProduct": (PRODUCT + f" AND p.id={ID}", PRODUCT_FIELDS),
    "orderDetail": (HEADER + STORE + f" AND o.id={ID}", HEAD),
    "items": (f"SELECT i.tenant_id,i.store_id,i.order_id,i.id,i.product_id,i.quantity,i.currency,i.unit_price,i.line_total "
              f"FROM order_items i WHERE i.tenant_id={ID} AND i.store_id={ID} AND i.order_id={ID} ORDER BY i.id",
              "tenantId storeId orderId itemId productId quantity currency price total"),
    "payments": ("SELECT o.tenant_id,o.store_id,o.id,p.id,p.method,p.status,p.currency,p.amount "
                 f"FROM payments p JOIN orders o ON o.id=p.order_id WHERE {STORE} AND o.id={ID} ORDER BY p.id",
                 "tenantId storeId orderId paymentId method paymentState currency amount"),
    "tenantEvents": (f"SELECT e.event_type,COUNT(*) FROM events e WHERE e.tenant_id={ID} AND {EVENT_WINDOW} "
                     "GROUP BY e.event_type ORDER BY e.event_type", "eventType n"),
    "orderCounts": (f"SELECT o.status,COUNT(*) FROM orders o WHERE {WINDOW} GROUP BY o.status ORDER BY o.status", "status n"),
    "revenue": (f"SELECT o.currency,COUNT(*),SUM(o.total_amount) FROM orders o WHERE {WINDOW} "
                "AND o.status<>'cancelled' GROUP BY o.currency ORDER BY o.currency", "currency n gross"),
    "daily": (f"SELECT DATE(o.placed_at),o.currency,COUNT(*),{SALE} FROM orders o WHERE {WINDOW} "
              "GROUP BY DATE(o.placed_at),o.currency ORDER BY DATE(o.placed_at),o.currency", "orderDay currency n gross"),
    "topProducts": ("SELECT i.tenant_id,i.store_id,i.product_id,p.name,i.currency,SUM(i.quantity),SUM(i.line_total) "
                    "FROM order_items i JOIN products p ON p.id=i.product_id AND p.store_id=i.store_id AND p.tenant_id=i.tenant_id "
                    "JOIN orders o ON o.id=i.order_id AND o.tenant_id=i.tenant_id AND o.store_id=i.store_id "
                    f"WHERE {WINDOW} AND o.status<>'cancelled' GROUP BY i.tenant_id,i.store_id,i.product_id,p.name,i.currency "
                    "ORDER BY SUM(i.quantity) DESC,i.product_id,i.currency LIMIT ? OFFSET ?",
                    "tenantId storeId productId name currency units gross"),
    "distinctBuyers": (f"SELECT COUNT(DISTINCT o.customer_id) FROM orders o WHERE {WINDOW} AND o.status<>'cancelled'", "count"),
    "averageOrder": ("SELECT o.currency,COUNT(*),CAST(AVG(o.total_amount) AS DECIMAL(25,2)) "
                     f"FROM orders o WHERE {WINDOW} AND o.status<>'cancelled' GROUP BY o.currency ORDER BY o.currency",
                     "currency n average"),
    "eventCounts": ("SELECT IF(e.tenant_id IS NULL,'global','tenant'),e.event_type,COUNT(*) "
                    f"FROM events e WHERE {EVENT_WINDOW} GROUP BY 1,2 ORDER BY 1,2", "ownership eventType n"),
}
for contract, predicate in (("customerHistory", "o.customer_id=" + ID), ("merchantHistory", STORE)):
    for cursor in ("", "+cursor"):
        for status in ("", "+status"):
            CATALOG[contract + cursor + status] = (
                HEADER + predicate + (f" AND o.id<{ID}" if cursor else "") +
                (" AND o.status=?" if status else "") + " ORDER BY o.id DESC LIMIT ?", HEAD)


def digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


def validate(args):
    for key, value in args.items():
        if key.endswith("Id") or key == "cursor":
            require(isinstance(value, str) and re.fullmatch("[1-9][0-9]{0,19}", value)
                    and int(value) < 2**64, "Invalid identifier")
        elif key in ("from", "to"):
            require(date.fromisoformat(value).isoformat() == value, "Invalid date")
        elif key == "status":
            require(value in cases.STATUSES, "Invalid status")
        elif key in ("limit", "offset"):
            require(type(value) is int and (1 if key == "limit" else 0) <= value <= 100, "Invalid page")
        else:
            raise lab.Unsafe("Unexpected query option")
    if "from" in args:
        require(args["from"] <= args["to"] < "9999-12-31", "Invalid reference range")


def prepared(key, values):
    require(key in CATALOG, "Unknown reference statement")
    sql, _ = CATALOG[key]
    require(sql.startswith("SELECT ") and ";" not in sql and sql.count("?") == len(values), "Bad binding")
    variables = [f"@r{i}" for i in range(len(values))]
    assignments = []
    for variable, value in zip(variables, values):
        # LIMIT and OFFSET require integer-typed variables. BIGINT IDs bind as text.
        if type(value) is int:
            require(0 <= value <= 101, "Unexpected numeric parameter")
            bound = str(value)
        else:
            require(type(value) is str, "Unexpected parameter type")
            bound = b.binding(value)
        assignments.append(variable + "=" + bound)
    return ("SET " + ",".join(assignments) + ";\nSET @reference_sql=" + b.binding(sql) +
            ";\nPREPARE reference_read FROM @reference_sql;\nEXECUTE reference_read USING " +
            ",".join(variables) + ";\nDEALLOCATE PREPARE reference_read;")


def canonical(field, value):
    if value == "NULL" and field in ("onHand", "reserved", "available"):
        return None
    if field.endswith("Id"):
        validate({field: value})
    if field in ("price", "total", "gross", "paid", "amount", "average"):
        return b.normalize("decimal", value)
    if field == "placedAt":
        return b.normalize("datetime", value)
    return value


class ReferenceSession:
    def __init__(self, runtime, client):
        self.runtime = runtime
        self.client = client

    def select(self, key, *values):
        statement = prepared(key, values)
        b.guard(self.runtime, self.client)
        try:
            lines = b.exchange(self.client, statement)
        except lab.Unsafe as error:
            raise lab.Unsafe(f"Reference statement {key} failed: {error}") from error
        fields = CATALOG[key][1].split()
        return [{k: canonical(k, v) for k, v in zip(fields, line.split("\t"), strict=True)}
                for line in lines]


def answer(select, name, a):
    validate(a)
    tenant, store = a.get("tenantId"), a.get("storeId")
    pair = [tenant, store]
    dates = [a["from"], a["to"]] if "from" in a else []
    if tenant:
        auth = select("store" if store else "member", tenant, a["userId"], *([store] if store else []))
        require(auth in ([{"n": "0"}], [{"n": "1"}]), "Invalid membership response")
        if auth[0]["n"] == "0":
            return cases.DENIED
    if name in ("merchantHistory", "customerHistory", "products"):
        limit = a.get("limit", 20)
        if name == "products":
            if "productId" in a:
                rows = select("oneProduct", *pair, a["productId"])
                if not rows:
                    return cases.DENIED
            else:
                rows = select("products", *pair, a.get("cursor", "0"), limit+1)
            field = "productId"
        else:
            params = pair if tenant else [a["customerId"]]
            for opt in ("cursor", "status"):
                if opt in a:
                    name += "+" + opt
                    params.append(a[opt])
            rows = select(name, *params, limit+1)
            field = "orderId"
        return dict(rows=rows[:limit], nextCursor=rows[limit-1][field] if len(rows) > limit else None)
    if name == "orderDetail":
        params = [*pair, a["orderId"]]
        found = select(name, *params)
        if not found:
            return cases.DENIED
        require(len(found) == 1, "Duplicate order")
        return dict(order=found[0], items=select("items", *params), payments=select("payments", *params))
    if name == "merchantSales":
        return select(name, *pair, *dates)
    if name == "tenantEvents":
        return select(name, tenant, *dates)
    if name == "topProducts":
        return select(name, *dates, a["limit"], a.get("offset", 0))
    rows = select(name, *dates)
    if name == "orderCounts":
        return dict(total=str(sum(int(row["n"]) for row in rows)), byStatus=rows)
    if name == "distinctBuyers":
        require(len(rows) == 1, "Missing distinct count")
        return rows[0]
    return rows


def checked(tag, name, args, actual, oracle):
    require(digest(actual) == digest(oracle), f"SQL and record oracle disagree on {tag}")
    return {"scenario": tag, "contract": name, "input": args,
            "expected_shards": [int(args["tenantId"]) % 2] if "tenantId" in args else [0, 1],
            "answer": actual, "answer_sha256": digest(actual), "oracle_match": True}


def run(factory=None, preflight=None):
    for key, pin in PINS.items():
        require(sha256(b.SOURCE.with_name(key + ".json").read_bytes()).hexdigest() == pin, "Evidence drift " + key)
    prior = json.loads(b.SOURCE.with_name("s3c1.json").read_text())["stored"]
    require(b.reconcile(b.fixtures()) == prior, "Fixture drift")
    data = cases.records()
    (preflight or smoke.preflight)()
    original = smoke.listeners()
    answers = []
    with (factory or lab.Lab)() as runtime:
        root = runtime._root
        with runtime.phase(("baseline",)):
            pid = runtime._children["baseline"].pid
            with smoke.session(runtime, "baseline") as client:
                loaded = b.load(runtime, client)
                require(loaded["stored"] == prior and loaded["inserted"] == 8785, "Baseline mismatch")
                b.guard(runtime, client)
                b.exchange(client, "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;\n"
                           "START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;")
                session = ReferenceSession(runtime, client)
                for tag, name, args in cases.scenarios(data):
                    actual = answer(session.select, name, args)
                    answers.append(checked(tag, name, args, actual, cases.expected(data, name, args)))
                require(len(answers) == 34 and len({r["contract"] for r in answers}) == 13, "Missing scenarios")
                b.guard(runtime, client)
                b.exchange(client, "COMMIT;")
        require(runtime.exits == {"baseline": 0} and not Path("/proc", str(pid)).exists(), "Shutdown mismatch")
    require(not os.path.lexists(root) and original == smoke.listeners(), "Cleanup mismatch")
    return {"checkpoint": "S4B.1", "source": "MySQL 8.0.46 unsharded baseline", "schema_sha256": smoke.DIGEST,
            "evidence_sha256": PINS, "baseline_sha256": prior["sha256"], "rows": loaded["inserted"],
            "snapshot": "REPEATABLE READ, WITH CONSISTENT SNAPSHOT, READ ONLY", "shards_started": False,
            "oracle": "Independent Python fixture calculations", "runtime_removed": True,
            "listeners_unchanged": True, "scenarios_sha256": digest(answers), "scenarios": answers}


if __name__ == "__main__":
    require(sys.argv[1:] == ["--s4b1-baseline-only"], "Explicit S4B.1 authorization required")
    lab.RUNTIME_ENABLED = True
    try:
        print(json.dumps(run(), indent=2))
    finally:
        lab.RUNTIME_ENABLED = False
