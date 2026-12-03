import csv
import random
from pathlib import Path
from datetime import datetime, timedelta

rng = random.Random(42)

output = Path.home() / "matjari_seed"
output.mkdir(exist_ok=True)

tenant_ids = list(range(1001, 1199))
base_date = datetime(2025, 1, 1)

tenant_dates = sorted(
    base_date + timedelta(days=rng.randrange(365))
    for _ in tenant_ids
)

tenant_created = dict(zip(tenant_ids, tenant_dates))

# Generate 198 tenants
with open(output / "tenants.tsv", "w", newline="") as file:
    writer = csv.writer(file, delimiter="\t", lineterminator="\n")

    for tenant_id in tenant_ids:
        writer.writerow([
            tenant_id,
            f"Lab Business {tenant_id}",
            f"lab-tenant-{tenant_id}",
            rng.choices(
                ["starter", "business", "enterprise"],
                weights=[70, 25, 5]
            )[0],
            rng.choices(
                ["active", "suspended"],
                weights=[95, 5]
            )[0],
            tenant_created[tenant_id]
        ])

# Every generated tenant gets at least one store
store_owners = tenant_ids + rng.choices(
    tenant_ids,
    weights=[1 / i for i in range(1, 199)],
    k=799
)

store_records = []

for tenant_id in store_owners:
    created_at = tenant_created[tenant_id] + timedelta(
        days=rng.randrange(180)
    )
    store_records.append((tenant_id, created_at))

store_records.sort(key=lambda row: row[1])

# Generate 997 stores
with open(output / "stores.tsv", "w", newline="") as file:
    writer = csv.writer(file, delimiter="\t", lineterminator="\n")

    for store_id, (tenant_id, created_at) in enumerate(
        store_records, start=1001
    ):
        writer.writerow([
            store_id,
            tenant_id,
            f"Lab Store {store_id}",
            f"lab-store-{store_id}",
            rng.choice(["USD", "EUR", "ILS"]),
            rng.choices(
                ["active", "suspended"],
                weights=[90, 10]
            )[0],
            created_at
        ])

print("Generated 198 tenants and 997 stores.")