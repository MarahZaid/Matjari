import collections
import json
import tempfile
import unittest
from pathlib import Path
from generate import (COLS, DIMENSIONS, FACTS, config, dimensions, facts, order_rows,
                      row_text, write_batch, currency, product, STORES, CUSTOMERS)

class GeneratorTests(unittest.TestCase):
    def test_config_bounds(self):
        for records,seed,batch in [(6,1,1),(50_000_005,1,1),(5,-1,1),(5,1,0),(5,1,50001)]:
            with self.assertRaises(ValueError): config(records,seed,batch)
        self.assertEqual(config(1_000_000,28102,5000)["orders"],200000)

    def test_dimensions_integrity(self):
        data=collections.defaultdict(dict)
        for table,row in dimensions():
            self.assertEqual(len(row),len(COLS[table].split()))
            self.assertNotIn(row[0],data[table])
            data[table][row[0]]=row
        self.assertEqual(len(data["stores"]),STORES)
        self.assertEqual(len(data["customers"]),CUSTOMERS)
        self.assertEqual(len(data["products"]),12000)
        for s,row in data["stores"].items():
            self.assertEqual(s,row[1]); self.assertIn(s,data["tenants"])
            self.assertEqual(data["tenant_memberships"][s][:3],(s,s,"owner"))
        for pid,p in data["products"].items():
            self.assertEqual(p[1],p[2]); self.assertIn(p[2],data["stores"])
            self.assertEqual(data["inventory"][pid][:3],(pid,p[1],p[2]))
            self.assertEqual(p[8],currency(p[2]))
        for c,row in data["customers"].items():
            self.assertIn(row[1],data["users"])
            self.assertEqual(data["customer_addresses"][c][1],c)
            self.assertEqual(data["customer_addresses"][c][-1],1)

    def test_order_semantics_and_skew(self):
        distribution=collections.Counter(); statuses=set(); types=set(); last=""
        for i in range(1,10001):
            group=order_rows(i,10000,28102)
            o=group["orders"][0]; payment=group["payments"][0]
            self.assertGreaterEqual(o[13],last);last=o[13]
            self.assertEqual(o[2],o[3]); self.assertTrue(1<=o[3]<=STORES)
            self.assertTrue(1<=o[4]<=CUSTOMERS)
            self.assertEqual(o[7],currency(o[3]))
            self.assertEqual(sum(int(x[10].replace(".","")) for x in group["order_items"]),int(o[8].replace(".","")))
            self.assertEqual(int(o[8].replace(".",""))+int(o[9].replace(".","")),int(o[10].replace(".","")))
            self.assertEqual(payment[4:6],(o[10],o[7]))
            for line in group["order_items"]:
                self.assertEqual(line[1:4],(i,o[2],o[3]))
                pid,sku,name,price=product(o[3],(line[4]-1)%60)
                self.assertEqual((pid,name,sku),(line[4],line[5],line[6]))
                self.assertEqual(int(line[10].replace(".","")),price*line[9])
                self.assertEqual(line[8],o[7])
            e=group["events"];self.assertEqual(len(e),4)
            self.assertEqual([x[0] for x in e],list(range(4*i-3,4*i+1)))
            self.assertEqual(sum(x[4]=="purchase" for x in e),1)
            self.assertEqual(sum(x[4]=="order_cancelled" for x in e),int(o[5]=="cancelled"))
            for x in e:
                self.assertEqual(x[1:4],(o[2],o[3],o[4]))
                meta=json.loads(x[6]);self.assertEqual(meta["source"],"db102-synthetic")
                if x[4] in ("purchase","order_cancelled"): self.assertEqual(meta["orderId"],str(i))
                types.add(x[4])
            distribution["large" if o[3]<=20 else "medium" if o[3]<=60 else "small"]+=1
            statuses.add(o[5])
        self.assertTrue(.67<distribution["large"]/10000<.73)
        self.assertTrue(.17<distribution["medium"]/10000<.23)
        self.assertEqual(len(statuses),6);self.assertEqual(len(types),7)

    def test_resumable_deterministic_batches(self):
        all_rows=list(facts(1,100,100,28102))
        split=list(facts(1,39,100,28102))+list(facts(40,100,100,28102))
        self.assertEqual(all_rows,split)
        self.assertNotEqual(order_rows(10,100,1),order_rows(10,100,2))
        with tempfile.TemporaryDirectory() as tmp:
            d=Path(tmp)
            counts=write_batch(d,FACTS,iter(all_rows))
            self.assertEqual(counts["orders"],100);self.assertEqual(counts["events"],400)
            for t in FACTS:
                for line in (d/(t+".tsv")).read_text().splitlines():
                    self.assertEqual(len(line.split("\t")),len(COLS[t].split()))
        self.assertEqual(row_text((None,"a\tb","x\\y")),"\\N\ta\\tb\tx\\\\y\n")

if __name__=="__main__": unittest.main(verbosity=2)
