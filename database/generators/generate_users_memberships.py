import csv
import random
from pathlib import Path
from datetime import datetime, timedelta

rng = random.Random(42)
output = Path.home() / "matjari_seed"

# Read previously generated tenants
with open(output / "tenants.tsv") as file:
    tenant_dates = {
        int(row[0]): datetime.fromisoformat(row[5])
        for row in csv.reader(file, delimiter="\t")
    }

tenant_ids = sorted(tenant_dates)
user_ids = list(range(10001, 10001 + 99998))

base_date = datetime(2025, 1, 1)
user_dates = {}

# Generate users
with open(output / "users.tsv", "w", newline="") as file:
    writer = csv.writer(
        file, delimiter="\t", lineterminator="\n"
    )

    for i, user_id in enumerate(user_ids):
        created_at = base_date + timedelta(minutes=i * 5)
        user_dates[user_id] = created_at

        status = (
            "active" if i < 198
            else rng.choices(
                ["active", "disabled"],
                weights=[97, 3]
            )[0]
        )

        writer.writerow([
            user_id,
            f"Lab User {user_id}",
            f"lab-user-{user_id}@example.test",
            "TEST_ONLY",
            status,
            created_at
        ])

# Generate one owner for each new tenant
memberships = []

for tenant_id, user_id in zip(tenant_ids, user_ids):
    memberships.append((tenant_id, user_id, "owner"))

# Generate 19,800 seller memberships
seller_tenants = rng.choices(
    tenant_ids,
    weights=[1 / i for i in range(1, 199)],
    k=19800
)

for tenant_id, user_id in zip(
    seller_tenants, user_ids[198:]
):
    memberships.append((tenant_id, user_id, "seller"))

# Sort by composite primary key
memberships.sort(key=lambda row: (row[0], row[1]))

with open(output / "memberships.tsv", "w", newline="") as file:
    writer = csv.writer(
        file, delimiter="\t", lineterminator="\n"
    )

    for tenant_id, user_id, role in memberships:
        created_at = max(
            tenant_dates[tenant_id],
            user_dates[user_id]
        ) + timedelta(days=rng.randrange(30))

        writer.writerow([
            tenant_id,
            user_id,
            role,
            created_at
        ])

print("Generated 99,998 users.")
print("Generated 19,998 memberships.")