"""Expected answers for the scaled profile, computed in Python from the generated records.

Uses the same independent record-level calculations as S4B.1 and never contacts a server.
"""
from collections import defaultdict
import json
import shutil
import subprocess
import sys

import baseline as b
import reference as ref
import reference_cases as cases
from lab import require

SCRIPT = """import {fixtures} from './fixtures.mjs';
let out = [];
for (const pair of fixtures(Number(process.argv[1]))) {
  out.push(JSON.stringify(pair));
  if (out.length === 2000) { process.stdout.write(out.join('\\n') + '\\n'); out = []; }
}
if (out.length) process.stdout.write(out.join('\\n') + '\\n');"""
KEEP = {
    "users": ("id", "status"), "tenants": ("id", "status"), "tenant_memberships": ("tenant_id", "user_id", "role"),
    "stores": ("id", "tenant_id"), "inventory": ("product_id", "quantity_on_hand", "reserved_quantity"),
    "products": ("id", "tenant_id", "store_id", "name", "currency", "price", "active"),
    "orders": ("id", "tenant_id", "store_id", "customer_id", "status", "payment_status", "currency", "total_amount", "placed_at"),
    "order_items": ("id", "order_id", "product_id", "quantity", "currency", "unit_price", "line_total"),
    "payments": ("id", "order_id", "method", "status", "currency", "amount"),
    "events": ("tenant_id", "event_type", "event_time"),
}


def records(orders):
    require(b.sha256((b.HERE / "fixtures.mjs").read_bytes()).hexdigest() == b.FIXTURE_SHA, "Generator drift")
    data = defaultdict(list)
    with subprocess.Popen([shutil.which("node"), "--input-type=module", "-e", SCRIPT, str(orders)],
                          cwd=b.HERE, env={}, stdout=subprocess.PIPE) as child:
        for line in child.stdout:
            table, row = json.loads(line)
            if table in KEEP:
                data[table].append({k: sys.intern(v) if type(v) is str else v
                                    for k, v in row.items() if k in KEEP[table]})
        require(child.wait() == 0, "Generator failed")
    return data


def build(orders):
    data = records(orders)
    result = []
    for tag, name, args in cases.scenarios(data):
        ref.validate(args)
        answer = cases.expected(data, name, args)
        result.append(dict(scenario=tag, contract=name, input=args, answer=answer, answer_sha256=ref.digest(answer)))
    require(len(result) == 34 and len({r["contract"] for r in result}) == 13, "Missing scenarios")
    return result


if __name__ == "__main__":
    json.dump(build(int(sys.argv[1])), sys.stdout)
