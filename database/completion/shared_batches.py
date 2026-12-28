"""Pure adapter of the tested generator for a shared-schema loader.
No DB access; IDs here are virtual and MUST be mapped by shared-seed.mjs.
"""
import argparse
import json
from generate import dimensions, order_rows, CUSTOMERS, STORES, PRODUCTS_PER_STORE, COLS

def shared_dimensions():
    tables = {t: [] for t in ("categories","products","inventory","users","customers","customer_addresses")}
    for table,row in dimensions():
        if table in tables and not (table=="users" and row[0]<=STORES):
            tables[table].append(row)
    return tables

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("mode",choices=["dimensions","facts"])
    p.add_argument("--start",type=int,default=1)
    p.add_argument("--stop",type=int,default=1)
    p.add_argument("--total-orders",type=int,default=10_000_000)
    p.add_argument("--seed",type=int,default=28102)
    p.add_argument("--batch",type=int,default=2000)
    a=p.parse_args()
    if a.mode=="dimensions":
        print(json.dumps(shared_dimensions(),separators=(",",":")),flush=True)
        return
    if not (1<=a.start<=a.stop<=a.total_orders<=10_000_000 and 1<=a.batch<=5000):
        raise ValueError("Invalid facts window")
    for start in range(a.start,a.stop+1,a.batch):
        stop=min(start+a.batch-1,a.stop)
        rows={t:[] for t in ("orders","order_items","payments","events")}
        for i in range(start,stop+1):
            for table,values in order_rows(i,a.total_orders,a.seed).items():
                rows[table].extend(values)
        print(json.dumps({"start":start,"stop":stop,"rows":rows},separators=(",",":")),flush=True)

if __name__=="__main__": main()
