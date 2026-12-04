"""Offline seed/proposal regression checks. No database or SQL execution."""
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
import generate_synthetic_person_tenant_identity as identities  # noqa: E402


class PeopleAndTenantProposals(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.people = list(identities.users())
        cls.tenants = identities.tenants()

    def test_reconstruction_matches_original_tenant_and_user_seed_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(Path, 'home', return_value=Path(tmp)):
                runpy.run_path(str(DATABASE / 'generators/generate_admin_seed.py'))
                runpy.run_path(str(DATABASE / 'generators/generate_users_memberships.py'))
            folder = Path(tmp) / 'matjari_seed'
            with (folder / 'tenants.tsv').open(newline='') as stream:
                tenant_rows = list(csv.reader(stream, delimiter='\t'))
            with (folder / 'users.tsv').open(newline='') as stream:
                user_rows = list(csv.reader(stream, delimiter='\t'))
        self.assertEqual(len(tenant_rows), 198)
        self.assertEqual(len(user_rows), 99_998)
        for row, (tenant_id, created, plan, status, _) in zip(tenant_rows, self.tenants):
            self.assertEqual(row, [str(tenant_id), f'Lab Business {tenant_id}', f'lab-tenant-{tenant_id}', plan, status, str(created)])
        for row, (user_id, created, status, _) in zip(user_rows, self.people):
            self.assertEqual(row, [str(user_id), f'Lab User {user_id}', f'lab-user-{user_id}@example.test', 'TEST_ONLY', status, str(created)])
        self.assertEqual(self.people[0][0], 10001)
        self.assertEqual(self.people[-1][0], 109998)

    def test_generated_names_and_reserved_emails_are_deterministic_and_varied(self):
        names = [row[3] for row in self.people]
        companies = [row[4] for row in self.tenants]
        self.assertEqual(len(set(companies)), 198)
        self.assertGreater(len(set(names)), 80_000)
        self.assertTrue(all(re.fullmatch(r'[A-Za-z]+(?: [A-Za-z]+)+', name) for name in names))
        self.assertTrue(all(all(a != b for a, b in zip(name.split(), name.split()[1:])) for name in names + companies))
        emails = [identities.email_for(user_id, name) for user_id, _, _, name in self.people]
        self.assertEqual(len(set(emails)), 99_998)
        self.assertTrue(all(email.endswith('@people.example.test') and len(email) <= 254 for email in emails))
        self.assertEqual(names[:4], [identities.person_name(i) for i in range(4)])

    def test_generated_sql_is_reproducible_and_rechecks_guards(self):
        proposals = {
            'rename_synthetic_tenants.sql': identities.make_tenant_sql(),
            'rename_synthetic_users.sql': identities.make_user_sql(),
            'optional_synthetic_user_emails.sql': identities.make_user_sql(email=True),
        }
        for filename, generated in proposals.items():
            with self.subTest(filename=filename):
                self.assertEqual(generated, (DATABASE / 'proposals' / filename).read_text())
                self.assertIn("LOCATE('bench', LOWER(DATABASE())) = 0", generated)
                self.assertIn('SET @matjari_target_database = NULL;', generated)
                self.assertIn('SET @matjari_identity_confirm = 0;', generated)
                self.assertIn('ORDER BY r.', generated)
                self.assertIn('FOR UPDATE;', generated)
                self.assertIn('AS mismatches', generated)
                self.assertNotIn('\nCOMMIT;', generated)
                self.assertNotIn('UPDATE audit_logs', generated)
                self.assertNotIn('UPDATE tenant_memberships', generated)
        self.assertEqual(proposals['rename_synthetic_tenants.sql'].count(identities.TENANT_GUARDS), 3)
        for filename in ['rename_synthetic_users.sql', 'optional_synthetic_user_emails.sql']:
            self.assertEqual(proposals[filename].count(identities.USER_COMMON), 3)
            self.assertIn("BINARY u.password_hash = BINARY 'TEST_ONLY'", proposals[filename])
            self.assertIn("BINARY u.platform_role = BINARY 'customer'", proposals[filename])
        tenant_rows = re.findall(r"^  \((\d+), '([^']+)', '([^']+)', '([^']+)', '([^']+)'\)[,;]$", proposals['rename_synthetic_tenants.sql'], re.M)
        self.assertEqual(tenant_rows, [(str(i), str(d), plan, status, name) for i, d, plan, status, name in self.tenants])
        pattern = r"^  \((\d+), '([^']+)', '([^']+)', '([^']+)'\)[,;]$"
        expected_users = [(str(i), str(d), status, name) for i, d, status, name in self.people]
        for filename in ['rename_synthetic_users.sql', 'optional_synthetic_user_emails.sql']:
            self.assertEqual(re.findall(pattern, proposals[filename], re.M), expected_users)
            self.assertIn('WHERE @matjari_identity_confirm = 1', proposals[filename])
        self.assertIn('SET @matjari_store_proposals_complete = 0;', proposals['rename_synthetic_tenants.sql'])
        emails = proposals['optional_synthetic_user_emails.sql']
        self.assertIn('SET @matjari_email_dependencies_reviewed = 0;', emails)
        self.assertIn('other.email = r.proposed_value', emails)
        self.assertIn('GROUP BY proposed_value HAVING COUNT(*) > 1', emails)
        self.assertIn('BINARY u.full_name = BINARY x.proposed_name', emails)


if __name__ == '__main__':
    unittest.main()
