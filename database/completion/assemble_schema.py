"""Generate a review-only full DDL artifact from repository migration 001–011."""
from pathlib import Path
import hashlib
from migrations import baseline
ROOT=Path(__file__).resolve().parents[2]
paths=baseline(ROOT/"database/migrations")
print("-- REVIEW REFERENCE ONLY; do not execute on shared MySQL.")
print("-- Full application schema from migration 001–011, not a new migration.")
print("-- For exact SHOW CREATE-based tested DDL, run lab.py rehearse; see its evidence/full-tested-schema.sql.")
for p in paths:
    print("\n-- SOURCE "+p.name+" SHA256="+hashlib.sha256(p.read_bytes()).hexdigest())
    print(p.read_text().replace("matjari_shared","matjari_completion_lab") if p.name.startswith("001") else p.read_text())
