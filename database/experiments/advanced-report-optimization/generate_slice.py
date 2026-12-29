"""Writes one window of the final dataset as TSV files, with the unchanged generator of the shared load.

Same seed and same total as the shared dataset, so order i here has the store, status, items and amounts of order i there.
Store, product and customer IDs are the generator's own; the shared loader mapped them to other IDs.
"""
import argparse, datetime as dt, json, sys
from pathlib import Path
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "completion"))
from generate import COLS, DIMENSIONS, FIRST, LAST, dimensions, order_rows, write_batch

TOTAL, SEED = 10_000_000, 28102
FACTS = ("orders", "order_items", "payments")

def first_order(day):
    """The first order placed on or after midnight of this day."""
    share = (dt.datetime.fromisoformat(day) - FIRST) / (LAST - FIRST)
    return max(1, int(share * (TOTAL - 1)) + 2)

p = argparse.ArgumentParser(description=__doc__)
p.add_argument("mode", choices=("columns", "dimensions", "facts"))
p.add_argument("--since"); p.add_argument("--start", type=int); p.add_argument("--stop", type=int); p.add_argument("--out", type=Path)
a = p.parse_args()
if a.mode == "columns":
    print(json.dumps({"columns": COLS, "dimensions": DIMENSIONS, "facts": FACTS, "firstOrder": first_order(a.since), "lastOrder": TOTAL, "seed": SEED}))
else:
    a.out.mkdir(parents=True)
    rows = dimensions() if a.mode == "dimensions" else (
        (table, row) for i in range(a.start, a.stop + 1) for table, found in order_rows(i, TOTAL, SEED).items() if table in FACTS for row in found)
    print(json.dumps(write_batch(a.out, DIMENSIONS if a.mode == "dimensions" else FACTS, rows)))
