"""Pure statistics for the S8 comparison. No database imports or launch paths."""
from statistics import mean, median

SPANS = ("route", "kernel", "session", "database", "validate", "merge")
COLUMNS = ("case", "start_ns", "total_ns", *(s + "_ns" for s in SPANS), "server_ns", "examined", "attestations", "client")
ARMS = ("baseline", "shards")
CLIENTS = (1, 4, 8)
WORKLOADS = ("mixed", "local", "global")
METRICS = ("median_ns", "p95_ns", "p99_ns", "mean_ns")


def check(condition, message="Invalid or incomplete S8 data"):
    if not condition:
        raise ValueError(message)


def rank(ordered, percent):
    """Nearest rank: the smallest observation with at least this share at or below it."""
    return ordered[(percent * len(ordered) - 1) // 100]


def distribution(values):
    check(values)
    ordered = sorted(values)
    return dict(n=len(ordered), median_ns=median(ordered), p95_ns=rank(ordered, 95), p99_ns=rank(ordered, 99),
                mean_ns=mean(ordered))


def components(row):
    """One call split into non-overlapping parts, plus the slowest and summed server time."""
    r = dict(zip(COLUMNS, row, strict=True))
    verification = r["kernel_ns"] + r["session_ns"]
    # Clock reads and promise scheduling between spans. Spans never overlap.
    rest = r["total_ns"] - sum(r[s + "_ns"] for s in SPANS)
    check(r["total_ns"] > 0 and rest >= 0 and r["server_ns"], "Spans exceed the call")
    slowest = max(r["server_ns"])
    return dict(total=r["total_ns"], net=r["total_ns"] - verification, verification=verification,
                kernel=r["kernel_ns"], session=r["session_ns"], database=r["database_ns"],
                server_slowest=slowest, server_sum=sum(r["server_ns"]),
                transport=r["database_ns"] - slowest, routing=r["route_ns"], validation=r["validate_ns"],
                merging=r["merge_ns"], routing_and_merging=r["route_ns"] + r["validate_ns"] + r["merge_ns"], other=rest)


def cell(rows, is_local):
    """Statistics for one workload, client count, arm and round."""
    parts = [components(r) for r in rows]
    window = max(r[1] + r[2] for r in rows) - min(r[1] for r in rows)
    groups = {"all": range(len(rows))}
    for name, wanted in (("local", True), ("global", False)):
        chosen = [i for i, r in enumerate(rows) if is_local[r[0]] is wanted]
        if chosen and len(chosen) < len(rows):
            groups[name] = chosen
    return dict(window_ns=window, calls=len(rows), calls_per_second=len(rows) * 1e9 / window,
                groups={g: {k: distribution([parts[i][k] for i in chosen]) for k in parts[0]}
                        for g, chosen in groups.items()})


def paired(baseline, shards):
    """Shards divided by baseline, one ratio per round. Never pools rounds."""
    check(len(baseline) == len(shards) > 0)
    ratios = [s / b for b, s in zip(baseline, shards)]
    return dict(per_round=ratios, median=median(ratios), low=min(ratios), high=max(ratios),
                rounds_above_one=sum(r > 1 for r in ratios))


def compare(cells):
    """cells[(round, arm, workload, clients)] -> paired ratios of matching cells."""
    rounds = sorted({k[0] for k in cells})
    check(set(cells) == {(r, a, w, c) for r in rounds for a in ARMS for w in WORKLOADS for c in CLIENTS})
    result = []
    for w in WORKLOADS:
        for c in CLIENTS:
            sides = [[cells[r, a, w, c] for r in rounds] for a in ARMS]
            row = dict(workload=w, clients=c, throughput=dict(
                paired(*[[x["calls_per_second"] for x in side] for side in sides]),
                **{a: median(x["calls_per_second"] for x in side) for a, side in zip(ARMS, sides)}), groups={})
            for g in sides[0][0]["groups"]:
                row["groups"][g] = {}
                for part in ("total", "net", "database", "server_slowest", "server_sum"):
                    row["groups"][g][part] = {}
                    for m in METRICS:
                        values = [[x["groups"][g][part][m] for x in side] for side in sides]
                        row["groups"][g][part][m] = dict(paired(*values), **{a: median(v) for a, v in zip(ARMS, values)})
                # Means are additive, so this split of an average call sums to its total.
                row["groups"][g]["mean_split_ns"] = {a: {p: median(x["groups"][g][p]["mean_ns"] for x in side) for p in (
                    "total", "kernel", "session", "server_slowest", "transport", "routing", "validation", "merging", "other")}
                    for a, side in zip(ARMS, sides)}
            result.append(row)
    return result
