import csv
from pathlib import Path

folder = Path.home() / "matjari_seed"

with open(folder / "benchmark_users.tsv") as file:
    rows = list(csv.reader(file, delimiter="\t"))

assert len(rows) == 10000
assert all(len(row) == 6 for row in rows)

columns = """
(id, full_name, email, password_hash, status, created_at)
"""

def sql_value(value):
    return "'" + value.replace("'", "''") + "'"

def insert_rows(file, table, batch):
    values = [
        "(" + ", ".join(sql_value(v) for v in row) + ")"
        for row in batch
    ]

    statement = (
        f"INSERT INTO {table} {columns} VALUES "
        + ",\n".join(values)
        + ";\n"
    )

    file.write(statement)

def start_timer(file):
    file.write("SET @started = NOW(6);\n")

def stop_timer(file, method, table):
    file.write(f"""
SET @finished = NOW(6);

SELECT
    '{method}' AS method,
    COUNT(*) AS rows_loaded,
    ROUND(TIMESTAMPDIFF(
        MICROSECOND, @started, @finished
    ) / 1000000, 6) AS elapsed_seconds
FROM {table};
""")

def bulk_load(file, table):
    file.write(rf"""
LOAD DATA INFILE
'/var/lib/mysql-files/matjari_benchmark_users.tsv'
INTO TABLE {table}
FIELDS TERMINATED BY '\t'
LINES TERMINATED BY '\n'
{columns};
""")

with open(folder / "benchmark_loading.sql", "w") as file:

    file.write("USE matjari_bench;\n")
    file.write("SET SESSION autocommit = 1;\n")

    # Method 1: individual inserts with autocommit
    start_timer(file)

    for row in rows:
        insert_rows(file, "users_row_autocommit", [row])

    stop_timer(file, "Row Autocommit", "users_row_autocommit")

    # Method 2: individual inserts, one transaction
    start_timer(file)
    file.write("START TRANSACTION;\n")

    for row in rows:
        insert_rows(file, "users_row_transaction", [row])

    file.write("COMMIT;\n")
    stop_timer(file, "Row Transaction", "users_row_transaction")

    # Method 3: multi-row inserts, one transaction
    start_timer(file)
    file.write("START TRANSACTION;\n")

    for i in range(0, len(rows), 1000):
        insert_rows(file, "users_batch", rows[i:i + 1000])

    file.write("COMMIT;\n")
    stop_timer(file, "Batch Insert", "users_batch")

    # Method 4: LOAD DATA with indexes
    start_timer(file)
    file.write("START TRANSACTION;\n")
    bulk_load(file, "users_bulk")
    file.write("COMMIT;\n")
    stop_timer(file, "Bulk Load", "users_bulk")

    # Method 5: load first, then build secondary index
    file.write("""
ALTER TABLE users_bulk_index_after
DROP INDEX uq_users_email;
""")

    start_timer(file)
    file.write("START TRANSACTION;\n")
    bulk_load(file, "users_bulk_index_after")
    file.write("COMMIT;\n")

    file.write("""
ALTER TABLE users_bulk_index_after
ADD UNIQUE INDEX uq_users_email (email);
""")

    stop_timer(
        file,
        "Bulk + Index After",
        "users_bulk_index_after"
    )

print("Benchmark SQL generated.")