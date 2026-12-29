"""Fixed smoke scenarios and independent record-level business calculations."""
from collections import Counter, defaultdict
from decimal import Decimal, ROUND_HALF_UP

import baseline as b

STATUSES = ("pending", "confirmed", "processing", "shipped", "delivered", "cancelled")
YEAR = {"from": "2026-01-01", "to": "2026-12-31"}
DAY = {"from": "2026-01-01", "to": "2026-01-01"}
EMPTY = {"from": "2026-12-31", "to": "2026-12-31"}
DENIED = {"error": "missing-or-foreign-resource"}


def records():
    # Only retain the non-personal projections needed by this fixed smoke oracle.
    data = defaultdict(list)
    for t, row in b.fixtures():
        if t in ("customers", "customer_addresses"):
            continue
        if t in ("users", "tenants"):
            row = {"id": row["id"], "status": row["status"]}
        if t == "orders":
            row = {k: v for k, v in row.items() if not k.startswith("shipping_")}
        data[t].append(row)
    return data


def scenarios(d):
    def merchant(i):
        store = d["stores"][i]
        owner = next(m for m in d["tenant_memberships"] if m["tenant_id"] == store["tenant_id"]
                     and m["role"] == "owner")
        return dict(tenantId=store["tenant_id"], storeId=store["id"], userId=owner["user_id"])

    odd, even, other, second = [merchant(i) for i in (0, 1, 2, 20)]
    first = d["orders"][0]
    customer = first["customer_id"]
    history = [o["id"] for o in reversed(d["orders"]) if o["store_id"] == odd["storeId"]]
    buyer = [o["id"] for o in reversed(d["orders"]) if o["customer_id"] == customer]
    lines = Counter(i["order_id"] for i in d["order_items"])

    def order(m, condition):
        return next(o["id"] for o in d["orders"] if o["store_id"] == m["storeId"] and condition(o))

    def product(m, index):
        return [p["id"] for p in d["products"] if p["store_id"] == m["storeId"]][index]

    yield "odd-first", "merchantHistory", dict(odd, limit=3)
    yield "odd-next", "merchantHistory", dict(odd, limit=3, cursor=history[2])
    yield "odd-end", "merchantHistory", dict(odd, limit=3, cursor=history[-1])
    yield "even-cancelled", "merchantHistory", dict(even, limit=3, status="cancelled")
    yield "same-parity", "merchantHistory", dict(other, limit=2)
    yield "second-store", "merchantHistory", dict(second, limit=2)
    yield "foreign-store", "merchantHistory", dict(odd, storeId=other["storeId"])
    yield "odd-sales", "merchantSales", {**odd, **YEAR}
    yield "even-sales", "merchantSales", {**even, **YEAR}
    yield "single-day", "merchantSales", {**odd, **DAY}
    yield "empty-sales", "merchantSales", {**second, **EMPTY}
    yield "inventory-first", "products", dict(even, limit=3)
    yield "inventory-next", "products", dict(even, cursor=product(even, 2), limit=3)
    yield "inventory-one", "products", dict(second, productId=product(second, 0))
    yield "foreign-product", "products", dict(odd, productId=product(other, 0))
    yield "two-lines", "orderDetail", dict(odd, orderId=order(odd, lambda o: lines[o["id"]] == 2))
    yield "unpaid", "orderDetail", dict(even, orderId=order(even, lambda o: o["status"] == "pending"))
    yield "foreign-order", "orderDetail", dict(odd, orderId=order(other, lambda o: True))
    for tag, m in (("odd-events", odd), ("even-events", even)):
        yield tag, "tenantEvents", dict(YEAR, tenantId=m["tenantId"], userId=m["userId"])
    for name in ("orderCounts", "revenue", "daily", "distinctBuyers", "averageOrder", "eventCounts"):
        yield name + "-year", name, YEAR.copy()
    yield "one-day-count", "orderCounts", DAY.copy()
    yield "empty-revenue", "revenue", EMPTY.copy()
    yield "empty-average", "averageOrder", EMPTY.copy()
    yield "rank-first", "topProducts", dict(YEAR, limit=10)
    yield "rank-next", "topProducts", dict(YEAR, limit=3, offset=10)
    yield "customer-first", "customerHistory", dict(customerId=customer, limit=2)
    yield "customer-last", "customerHistory", dict(customerId=customer, limit=2, cursor=buyer[1])
    yield "customer-pending", "customerHistory", dict(customerId=customer, status="pending", limit=2)


def money(value):
    return format(Decimal(value).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), "f")


def header(o):
    return dict(tenantId=o["tenant_id"], storeId=o["store_id"], orderId=o["id"],
                customerId=o["customer_id"], status=o["status"], paymentStatus=o["payment_status"],
                currency=o["currency"], total=o["total_amount"], placedAt=o["placed_at"])


def expected(d, name, a):
    tenant, store = a.get("tenantId"), a.get("storeId")
    if tenant:
        if not (any(t["id"] == tenant and t["status"] == "active" for t in d["tenants"])
                and any(u["id"] == a["userId"] and u["status"] == "active" for u in d["users"])
                and any(m["tenant_id"] == tenant and m["user_id"] == a["userId"]
                        and m["role"] in ("seller", "owner") for m in d["tenant_memberships"])
                and (not store or any(s["id"] == store and s["tenant_id"] == tenant for s in d["stores"]))):
            return DENIED

    def within(stamp):
        return "from" not in a or a["from"] <= stamp[:10] <= a["to"]

    orders = [o for o in d["orders"] if (not store or (o["tenant_id"], o["store_id"]) == (tenant, store))
              and within(o["placed_at"])]
    sold = [o for o in orders if o["status"] != "cancelled"]
    if name in ("tenantEvents", "eventCounts"):
        counts = Counter(("tenant" if e["tenant_id"] else "global", e["event_type"]) for e in d["events"]
                         if (not tenant or tenant == e["tenant_id"]) and within(e["event_time"]))
        return [dict(eventType=k, n=str(n), **({} if tenant else {"ownership": owner}))
                for (owner, k), n in sorted(counts.items())]
    if name in ("merchantHistory", "customerHistory", "products"):
        if name == "products":
            stock = {r["product_id"]: r for r in d["inventory"]}
            rows = []
            for p in sorted(d["products"], key=lambda p: int(p["id"])):
                if (p["store_id"] != store or p["tenant_id"] != tenant or
                        int(p["id"]) <= int(a.get("cursor", 0)) or p["id"] != a.get("productId", p["id"])):
                    continue
                i = stock[p["id"]]
                hand, reserved = i["quantity_on_hand"], i["reserved_quantity"]
                rows.append(dict(tenantId=tenant, storeId=store, productId=p["id"], name=p["name"],
                                 currency=p["currency"], price=p["price"], active=str(p["active"]),
                                 onHand=str(hand), reserved=str(reserved), available=str(hand-reserved)))
            if "productId" in a and not rows:
                return DENIED
            key = "productId"
        else:
            rows = [header(o) for o in sorted(orders, key=lambda o: -int(o["id"]))
                    if o["status"] == a.get("status", o["status"])
                    and o["customer_id"] == a.get("customerId", o["customer_id"])
                    and int(o["id"]) < int(a.get("cursor", 2**64))]
            key = "orderId"
        limit = a.get("limit", 20)
        return {"rows": rows[:limit], "nextCursor": rows[limit-1][key] if len(rows) > limit else None}
    if name == "orderDetail":
        o = next((o for o in orders if o["id"] == a["orderId"]), None)
        if not o:
            return DENIED
        ids = dict(tenantId=tenant, storeId=store, orderId=o["id"])
        items = [dict(ids, itemId=i["id"], productId=i["product_id"], quantity=str(i["quantity"]),
                      currency=i["currency"], price=i["unit_price"], total=i["line_total"])
                 for i in d["order_items"] if i["order_id"] == o["id"]]
        payments = [dict(ids, paymentId=p["id"], method=p["method"], paymentState=p["status"],
                         currency=p["currency"], amount=p["amount"])
                    for p in d["payments"] if p["order_id"] == o["id"]]
        return dict(order=header(o), items=items, payments=payments)
    if name == "distinctBuyers":
        return {"count": str(len({o["customer_id"] for o in sold}))}
    if name == "orderCounts":
        counts = Counter(o["status"] for o in orders)
        return {"total": str(len(orders)), "byStatus": [dict(status=k, n=str(counts[k])) for k in STATUSES if counts[k]]}
    if name == "topProducts":
        products = {p["id"]: p for p in d["products"]}
        eligible = {o["id"] for o in sold}
        lines = defaultdict(list)
        for i in d["order_items"]:
            if i["order_id"] in eligible:
                lines[i["product_id"], i["currency"]].append(i)
        result = []
        for (pid, currency), group in lines.items():
            p = products[pid]
            result.append(dict(tenantId=p["tenant_id"], storeId=p["store_id"], productId=pid,
                               name=p["name"], currency=currency, units=str(sum(i["quantity"] for i in group)),
                               gross=money(sum(Decimal(i["line_total"]) for i in group))))
        result.sort(key=lambda r: (-int(r["units"]), int(r["productId"]), r["currency"]))
        start = a.get("offset", 0)
        return result[start:start+a["limit"]]
    groups = defaultdict(list)
    for o in sold if name in ("averageOrder", "revenue") else orders:
        day = o["placed_at"][:10] if name == "daily" else ""
        rank = STATUSES.index(o["status"]) if name == "merchantSales" else 0
        groups[day, o["currency"], rank].append(o)
    result = []
    for (day, currency, rank), group in sorted(groups.items()):
        gross = sum(Decimal(o["total_amount"]) for o in group if o["status"] != "cancelled")
        row = dict(currency=currency, n=str(len(group)))
        if name == "averageOrder":
            row["average"] = money(gross / len(group))
        else:
            row["gross"] = money(gross)
        if day:
            row["orderDay"] = day
        if name == "merchantSales":
            row["status"] = STATUSES[rank]
            row["paid"] = money(sum(Decimal(o["total_amount"]) for o in group if o["payment_status"] == "paid"))
        result.append(row)
    return result
