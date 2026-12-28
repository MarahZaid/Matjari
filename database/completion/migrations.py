"""Which migration files make up the laboratory schema.

The recorded experiments used 001–011. The proposals 016–019 may lie in the same
folder, but are never returned and are named on stderr. Anything else stops the run.
"""
from pathlib import Path
import re
import sys

BASELINE = tuple(f"{i:03d}" for i in range(1, 12))
PROPOSED = ("016", "017", "018", "019")

def baseline(folder: Path) -> list[Path]:
    files = sorted(p for p in Path(folder).iterdir() if p.suffix == ".sql")
    numbers = [m[1] if (m := re.match(r"(\d{3})_", p.name)) else p.name for p in files]
    repeated = sorted({n for n in numbers if numbers.count(n) > 1})
    unknown = [n for n in numbers if n not in BASELINE + PROPOSED]
    missing = [n for n in BASELINE if n not in numbers]
    if repeated or unknown or missing:
        raise RuntimeError(f"Review migrations before continuing: missing {missing}, unknown {unknown}, repeated {repeated}")
    skipped = [p.name for p, n in zip(files, numbers) if n in PROPOSED]
    if skipped:
        print("Proposed migrations, NOT applied: " + ", ".join(skipped), file=sys.stderr, flush=True)
    return [p for p, n in zip(files, numbers) if n in BASELINE]
