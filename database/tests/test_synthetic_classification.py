"""Offline checks of proposal generation; no database or SQL execution."""
import csv
from datetime import datetime
from pathlib import Path
import re
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch

DATABASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(DATABASE / 'generators'))
from generate_synthetic_store_identity import seed_store_records, make_sql as rename_sql  # noqa: E402
from generate_synthetic_store_classification import CATEGORIES, GUARDS, make_sql  # noqa: E402


class ClassificationProposalTests(unittest.TestCase):
    def test_reconstruction_matches_every_original_seed_record(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(Path, 'home', return_value=Path(tmp)):
                runpy.run_path(str(DATABASE / 'generators/generate_admin_seed.py'))
            with (Path(tmp) / 'matjari_seed/stores.tsv').open(newline='') as stream:
                expected = [(int(r[0]), int(r[1]), datetime.fromisoformat(r[6]), r[4], r[5])
                            for r in csv.reader(stream, delimiter='\t')]
        actual = seed_store_records()
        self.assertEqual(actual, expected)
        self.assertEqual(len(actual), 997)
        self.assertEqual(len({record[1] for record in actual}), 198)
        self.assertEqual(rename_sql(), (DATABASE / 'proposals/rename_synthetic_lab_stores.sql').read_text())

    def test_sql_contains_exact_seed_and_review_guards_without_auto_commit(self):
        sql = make_sql()
        self.assertEqual(sql, (DATABASE / 'proposals/classify_synthetic_lab_stores.sql').read_text())
        values = sql.split('category_slug) VALUES\n', 1)[1].split(';', 1)[0]
        pattern = r"\((\d+), (\d+), '([^']+)', '([^']+)', '([^']+)', '([^']+)'\)"
        rows = re.findall(pattern, values)
        expected = [(str(s), str(t), d.isoformat(sep=' '), currency, status, CATEGORIES[s % len(CATEGORIES)])
                    for s, t, d, currency, status in seed_store_records()]
        self.assertEqual(rows, expected)
        self.assertEqual(sql.count(GUARDS), 4)  # snapshot, lock, update, verification
        self.assertIn('AND s.store_category_id IS NULL', sql)
        self.assertIn('SET @matjari_classification_confirm = 0;', sql)
        self.assertIn('WHERE @matjari_classification_confirm = 1 AND', sql)
        self.assertIn('JOIN matjari_lab_classification_review r ON', sql)
        self.assertIn('ORDER BY r.store_id FOR UPDATE;', sql)
        self.assertIn('AS mismatches', sql)
        executable_lines = [line.strip() for line in sql.splitlines() if not line.strip().startswith('--')]
        self.assertNotIn('COMMIT;', executable_lines)
        self.assertNotIn('LIKE', '\n'.join(executable_lines))


if __name__ == '__main__':
    unittest.main()
