"""Matjari full-schema synthetic seed, adapted from feature4-data.mjs.

Pure deterministic per-order generation; no connection or external packages.
One order + four events = five target records, plus dependent rows.
"""
from __future__ import annotations
import argparse
import collections
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import random
import shutil
import time

VERSION = 1
STORES = 200
CUSTOMERS = 50_000
PRODUCTS_PER_STORE = 60
FIRST = dt.datetime(2026, 1, 1)
LAST = dt.datetime(2026, 12, 27, 23, 59, 59)
CREATED = "2025-12-01 00:00:00.000"
CATALOGUE = (
    ("Fashion", ("Cotton shirt", "Linen trousers", "Wool jacket", "Everyday scarf")),
    ("Home", ("Desk lamp", "Ceramic bowl", "Cotton towel", "Oak shelf")),
    ("Electronics", ("USB cable", "Wireless mouse", "Phone stand", "Headphones")),
    ("Beauty", ("Hand cream", "Face cleanser", "Hair brush", "Soap bar")),
    ("Books", ("Notebook", "Travel journal", "History book", "Sketch pad")),
    ("Accessories", ("Canvas bag", "Leather belt", "Key holder", "Watch strap")),
    ("Sports", ("Yoga mat", "Water bottle", "Training gloves", "Jump rope")),
    ("Grocery", ("Olive oil", "Coffee beans", "Date syrup", "Herbal tea")),
    ("General", ("Storage box", "Reusable cup", "Umbrella", "Desk organizer")),
)
COLS = {
    "tenants": "id name slug plan status created_at updated_at",
    "users": "id full_name email password_hash platform_role status created_at updated_at",
    "tenant_memberships": "tenant_id user_id role created_at",
    "stores": "id tenant_id name slug currency status store_category_id created_at updated_at",
    "categories": "id tenant_id store_id name slug",
    "products": "id tenant_id store_id category_id sku name description price currency active created_at updated_at",
    "inventory": "product_id tenant_id store_id quantity_on_hand reserved_quantity updated_at",
    "customers": "id user_id created_at",
    "customer_addresses": "id customer_id label recipient_name line1 city country is_default",
    "orders": "id checkout_reference tenant_id store_id customer_id status payment_status currency subtotal shipping_amount total_amount shipping_name shipping_address placed_at updated_at",
    "order_items": "id order_id tenant_id store_id product_id product_name_snapshot sku_snapshot unit_price currency quantity line_total",
    "payments": "id order_id method status amount currency reference_code created_at",
    "events": "id tenant_id store_id customer_id event_type event_time metadata",
}
DIMENSIONS = tuple(COLS)[:9]
FACTS = tuple(COLS)[9:]
CITIES = ("Nablus", "Ramallah", "Hebron", "Jenin")
def cents(value):
    return f"{value // 100}.{value % 100:02d}"
def currency(store):
    return ("USD", "ILS", "JOD")[store % 3]
def product(store, slot):
    pid = (store - 1) * PRODUCTS_PER_STORE + slot + 1
    _, names = CATALOGUE[(store - 1) % len(CATALOGUE)]
    return pid, f"DB102-{store:03d}-{slot+1:03d}", f"{names[slot % len(names)]} / Model {slot+1:02d}", 500 + (pid * 7919 % 29500)
def stamp(value):
    return value.isoformat(sep=" ", timespec="milliseconds")
def row_text(row):
    return "\t".join("\\N" if x is None else str(x).replace("\\", "\\\\").replace("\t", "\\t").replace("\n", "\\n").replace("\r", "\\r") for x in row) + "\n"
def dimensions():
    for s in range(1, STORES+1):
        kind, _ = CATALOGUE[(s-1) % len(CATALOGUE)]
        name = f"{kind} Market {s:03d}"
        yield "tenants", (s, name+" Business", f"db102-tenant-{s}", "enterprise" if s <= 20 else "business" if s <= 60 else "starter", "active", CREATED, CREATED)
        yield "users", (s, f"Merchant {s:03d}", f"merchant-{s}@db102.invalid", "synthetic-login-disabled", "customer", "active", CREATED, CREATED)
        yield "tenant_memberships", (s, s, "owner", CREATED)
        yield "stores", (s, s, name, f"db102-store-{s}", currency(s), "active", (s-1)%9+1, CREATED, CREATED)
        yield "categories", (s, s, s, kind, "catalogue")
        for slot in range(PRODUCTS_PER_STORE):
            pid, sku, pname, price = product(s,slot)
            yield "products", (pid,s,s,s,sku,pname,f"Synthetic {kind.lower()} catalogue listing",cents(price),currency(s),1,CREATED,CREATED)
            yield "inventory", (pid,s,s,100+pid%400,0,CREATED)
    for c in range(1,CUSTOMERS+1):
        u = STORES+c
        yield "users", (u,f"Shopper {c:05d}",f"shopper-{c}@db102.invalid","synthetic-login-disabled","customer","active",CREATED,CREATED)
        yield "customers", (c,u,CREATED)
        yield "customer_addresses", (c,c,"Home",f"Shopper {c:05d}",f"{c%300+1} Example Street",CITIES[c%len(CITIES)],"Palestine",1)

def order_rows(i, orders, seed):
    # Per-ID PRNG, independent of batching and checkpoint boundaries.
    r = random.Random((seed << 32) ^ i)
    pick = r.randrange(100)
    s = r.randint(1,20) if pick < 70 else r.randint(21,60) if pick < 90 else r.randint(61,STORES)
    c = r.randint(1,CUSTOMERS)
    placed = FIRST + (LAST-FIRST)*((i-1)/max(orders-1,1))
    p = r.randrange(100)
    status = "delivered" if p < 70 else "shipped" if p < 79 else "processing" if p < 86 else "confirmed" if p < 92 else "pending" if p < 96 else "cancelled"
    pay = "unpaid" if status == "pending" else "failed" if status == "cancelled" else "paid"
    n = 2 if r.randrange(100) < 40 else 1
    lines = []
    for k, slot in enumerate(r.sample(range(PRODUCTS_PER_STORE),n)):
        pid,sku,name,price = product(s,slot)
        q = r.randint(1,3)
        lines.append((2*i-1+k,i,s,s,pid,name,sku,cents(price),currency(s),q,cents(price*q)))
    subtotal = sum(int(line[10].replace(".","")) for line in lines)
    shipping = (0,250,500)[r.randrange(3)]
    total = subtotal+shipping
    order = (i,f"00000000-0000-4000-8000-{i:012d}",s,s,c,status,pay,currency(s),cents(subtotal),cents(shipping),cents(total),f"Shopper {c:05d}",f"{c%300+1} Example Street, {CITIES[c%len(CITIES)]}, Palestine",stamp(placed),stamp(placed))
    payment = (i,i,"cash_on_delivery",{"paid":"succeeded","failed":"failed","unpaid":"pending"}[pay],cents(total),currency(s),f"DB102-{i}",stamp(placed))
    types = [r.choice(("page_view","search","product_view")),"add_to_cart","checkout_started","purchase"]
    if status == "cancelled":
        types = ["add_to_cart","checkout_started","purchase","order_cancelled"]
    events = []
    for k, typ in enumerate(types):
        # Events ordered within an order; for ordinary orders purchase coincides with placement.
        offset = k-(2 if status == "cancelled" else 3)
        metadata = {"source":"db102-synthetic","orderId":str(i)} if typ in ("purchase","order_cancelled") else {"source":"db102-synthetic"}
        events.append((4*i-3+k,s,s,c,typ,stamp(placed+dt.timedelta(milliseconds=offset)),json.dumps(metadata,separators=(",",":"))))
    return {"orders":[order],"order_items":lines,"payments":[payment],"events":events}

def write_batch(directory, tables, iterable):
    counts = dict.fromkeys(tables,0)
    files = {t:(directory/f"{t}.tsv").open("w",encoding="utf-8",newline="") for t in tables}
    try:
        for table,row in iterable:
            if len(row) != len(COLS[table].split()):
                raise ValueError(f"Column count {table}")
            files[table].write(row_text(row))
            counts[table]+=1
    finally:
        for f in files.values(): f.close()
    return counts

def facts(start,end,orders,seed):
    for i in range(start,end+1):
        for t,rows in order_rows(i,orders,seed).items():
            for row in rows:
                yield t,row

def config(records,seed,batch):
    if not (5 <= records <= 50_000_000 and records % 5 == 0 and 1 <= batch <= 50_000 and 0 <= seed < 2**32):
        raise ValueError("records must be divisible by 5 (5..50M), batch 1..50000, seed uint32")
    return {"version":VERSION,"records":records,"orders":records//5,"events":records//5*4,"seed":seed,"batch_orders":batch,"stores":STORES,"customers":CUSTOMERS,"products_per_store":PRODUCTS_PER_STORE}

def generate_only(path,cfg):
    path.mkdir(parents=True,exist_ok=False)
    started=time.perf_counter(); totals=collections.Counter(); sizes=collections.Counter(); digest=hashlib.sha256(); peak=0
    windows=[("dimensions",DIMENSIONS,dimensions())]
    for start in range(1,cfg["orders"]+1,cfg["batch_orders"]):
        end=min(cfg["orders"],start+cfg["batch_orders"]-1)
        windows.append((str(start),FACTS,facts(start,end,cfg["orders"],cfg["seed"])))
    for name,tables,items in windows:
        counts=write_batch(path,tables,items); totals.update(counts)
        batch_bytes=0
        for table in tables:
            f=path/f"{table}.tsv"
            data=f.read_bytes()
            sizes[table]+=len(data); batch_bytes+=len(data)
            digest.update(table.encode()+b"\0"+data)
            f.unlink()
        peak=max(peak,batch_bytes)
        print(json.dumps({"phase":name,"generated":dict(totals),"batch_bytes":batch_bytes}),flush=True)
    elapsed=time.perf_counter()-started
    result={"mode":"generator-only; no MySQL load","config":cfg,"counts":dict(totals),"tsv_bytes":dict(sizes),"total_tsv_bytes":sum(sizes.values()),"peak_batch_tsv_bytes":peak,"sha256_batch_stream":digest.hexdigest(),"elapsed_s":elapsed,"target_records_per_s":cfg["records"]/elapsed,"disk_free_bytes":shutil.disk_usage(path).free}
    (path/"generation.json").write_text(json.dumps(result,indent=2)+"\n")
    print(json.dumps(result,indent=2),flush=True)
    return result

if __name__=="__main__":
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--records",type=int,default=1_000_000)
    cli.add_argument("--seed",type=int,default=28102)
    cli.add_argument("--batch-orders",type=int,default=5000)
    cli.add_argument("--output",type=Path,required=True)
    a=cli.parse_args()
    generate_only(a.output,config(a.records,a.seed,a.batch_orders))
