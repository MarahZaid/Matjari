"""Verify published T08 records offline. No shells, database, network or writes."""
import csv
import math
import re
import statistics
from pathlib import Path

root = Path(__file__).resolve().parents[3]
docs = root / "docs/db102/t08"
infra = root / "infrastructure/replication"
evidence = docs / "evidence"
report = (docs / "T08_FINAL_REPORT.md").read_text(encoding="utf-8")


def require(ok, message):
    if not ok:
        raise SystemExit("FAIL " + message)


def check_counts():
    with (infra / "expected-counts.tsv").open() as f:
        expected = {name: int(count) for name, count in csv.reader(f, delimiter="\t")}
    saved = (evidence / "physical-restore.md").read_text()
    items = re.findall(r"^\| (\w+) \| ([\d,]+) \| \d\d:", saved, re.M)
    measured = {name: int(num.replace(",", "")) for name, num in items}
    require(len(items) == len(expected) == 24 and expected == measured, "table counts")
    inventory = re.findall(r"`(\w+)` \| ([\d,]+) \|", report.split("### Full physical row inventory")[1].split("## Batch E")[0])
    require(len(inventory) == 24 and {k: int(v.replace(",", "")) for k, v in inventory} == measured,
            "report inventory")
    total = sum(measured.values())
    require(total == 74_308_796 and f"{total:,}" in report, "restore row total")
    print(f"PASS physical snapshot: {len(measured)} tables, {total:,} rows")


def check_lag():
    with (evidence / "batch-e-timing.tsv").open() as f:
        rows = list(csv.DictReader(f, delimiter="\t"))
    require([int(r["gtid_suffix"]) for r in rows] == list(range(10975, 11036)), "GTID sequence")
    require([int(r["marker"]) for r in rows] == list(range(61)), "marker sequence")
    require([int(r["rows"]) for r in rows] == [1] + [1]*20 + [100]*20 + [500]*20, "load")
    require(sum(int(r["rows"]) for r in rows) == 12021, "row total")
    require(any(r["source_commit_utc"] > r["replica_binlog_commit_utc"] for r in rows),
            "clock discrepancy")
    print("PASS live workload: 61 commits, 12,021 rows")
    for size, count in [(1, 16), (100, 0), (500, 4)]:
        data = sorted(int(r["queue_to_apply_us"]) for r in rows[1:]
                      if int(r["rows"]) == size and r["queue_to_apply_us"] != "NA")
        require(len(data) == count and all(t >= 0 for t in data), f"coverage at {size}")
        summary = ["Unavailable"] * 3
        if data:
            values = (statistics.median(data), data[math.ceil(.95 * count)-1], max(data))
            summary = [f"{v / 1000:.2f}" for v in values]
        line = f"| {size} | {count} / 20 | " + " | ".join(summary) + " |"
        require(line in report, f"median / p95 / max for {size}")
        print("PASS", line)


def check_recovery():
    live = (evidence / "batch-f-live.md").read_text()
    a = "2dd61afe-0391-11f2-b226-00155d801291"
    h = "9446c4a2-0482-11f2-bda9-8c5d2bc14825"
    boundary = f"{a}:1-11042,\n{h}:1"
    for text in [live, report, (docs / "G2_RECOVERY.md").read_text()]:
        require(boundary in text, "G2 intervals")
    policy = (infra / "g2.bash").read_text()
    require(f"g2_alaa={a}" in policy and f"g2_hiba={h}" in policy and
            'g2_set="$g2_alaa:1-11042,$g2_hiba:1"' in policy, "G2 policy")
    for expr in ("@@global.gtid_executed,'$g2_set'", "'$g2_set',@@global.gtid_executed"):
        require(f"GTID_SUBSET({expr})" in policy, "both subset checks required")
    for duration in (161774, 2198, 2450, 28071):
        require(str(duration) + " ms" in live and f"{duration / 1000:.3f} s" in report,
                f"timing {duration}")
    require("primary.000013" in live and "1151" in live and "primary.000013, 1151" in report,
            "final position")
    print("PASS recorded G2, timings, coordinates and policy text")


def check_links():
    links = re.findall(r"\]\(([^)]+)\)", report)
    for link in links:
        if link.startswith("#"):
            slug = link[1:].replace("-", " ")
            require(f"\n## {slug}\n" in report.lower(), "anchor " + link)
        else:
            target = (docs / link).resolve()
            require(root in target.parents and target.is_file(), "relative file " + link)
    blocks = re.findall(r"^```mermaid\n(.+?)\n```", report, re.M | re.S)
    require([b.splitlines()[0] for b in blocks] == ["flowchart TB", "sequenceDiagram"],
            "expected two Mermaid blocks")
    print(f"PASS {len(links)} report references and two diagram blocks (structure only)")


if __name__ == "__main__":
    check_counts()
    check_lag()
    check_recovery()
    check_links()
