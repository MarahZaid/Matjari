"""Offline: the laboratory schema stays 001–011 while proposals lie beside it."""
import contextlib
import hashlib
import io
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import lab
from migrations import BASELINE, PROPOSED, baseline

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / "database/migrations"
REFERENCE = ROOT / "docs/db102/database-completion/full-schema-reference.sql"

def select(folder):
    log = io.StringIO()
    with contextlib.redirect_stderr(log):
        return [p.name for p in baseline(folder)], log.getvalue()

class MigrationTests(unittest.TestCase):
    def folder(self, numbers):
        tmp = tempfile.TemporaryDirectory(); self.addCleanup(tmp.cleanup)
        for n in numbers: (Path(tmp.name) / f"{n}_x.sql").write_text(f"-- {n}\n")
        return Path(tmp.name)

    def test_repository_returns_only_the_baseline_and_names_the_proposals(self):
        names, log = select(MIGRATIONS)
        self.assertEqual([n[:3] for n in names], list(BASELINE))
        for p in MIGRATIONS.glob("01[6-9]_*.sql"): self.assertIn(p.name, log)

    def test_with_and_without_proposals(self):
        self.assertEqual(select(self.folder(BASELINE)), ([f"{n}_x.sql" for n in BASELINE], ""))
        names, log = select(self.folder(BASELINE + PROPOSED))
        self.assertEqual(names, [f"{n}_x.sql" for n in BASELINE]); self.assertIn("NOT applied", log)

    def test_missing_unknown_and_repeated_files_stop_the_run(self):
        for numbers in (BASELINE[:-1], BASELINE[1:] + PROPOSED, BASELINE + ("012",), BASELINE + ("020",), BASELINE + ("draft",)):
            with self.subTest(numbers=numbers), self.assertRaises(RuntimeError): baseline(self.folder(numbers))
        folder = self.folder(BASELINE); (folder / "004_other.sql").write_text("")
        with self.assertRaises(RuntimeError): baseline(folder)

    def test_files_are_the_ones_of_the_recorded_run(self):
        recorded = dict(re.findall(r"^-- SOURCE (\S+) SHA256=(\w+)$", REFERENCE.read_text(), re.M))
        self.assertEqual(recorded, {n: hashlib.sha256((MIGRATIONS / n).read_bytes()).hexdigest() for n in select(MIGRATIONS)[0]})

    def test_assembled_schema_equals_the_recorded_reference(self):
        run = subprocess.run([sys.executable, str(Path(__file__).with_name("assemble_schema.py"))], capture_output=True, check=True)
        self.assertEqual(run.stdout, REFERENCE.read_bytes())

    def test_lab_sends_only_baseline_sql_to_the_server(self):
        sent = []
        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stderr(io.StringIO()):
            private = object.__new__(lab.Lab)
            private.path = Path(tmp); private.identity = "test"
            with patch.object(lab.Lab, "check", lambda *a, **k: None), patch.object(lab.Lab, "sql", lambda self, sql, *a, **k: sent.append(sql) or ""):
                private.bootstrap({})
        schema = (MIGRATIONS / "001_create_matjari.sql").read_text().replace("matjari_shared", lab.SCHEMA)
        self.assertEqual(sent[1:-1], [schema] + [p.read_text() for p in sorted(MIGRATIONS.glob("0*.sql")) if "002" <= p.name[:3] <= "011"])

if __name__ == "__main__": unittest.main(verbosity=2)
