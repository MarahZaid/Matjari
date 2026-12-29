"""Read repository references strictly as text. No MySQL dependency."""
import hashlib
from pathlib import Path
import re
import unittest

HERE = Path(__file__).resolve().parents[1]
ROOT = HERE.parents[2]
SQL = (HERE / "schema.sql").read_text()
SUFFIX = " DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;"


def definitions(text):
    return dict(re.findall(r"^CREATE TABLE `?(\w+)`? (\(.*?ENGINE=InnoDB[^;]*;)", text, re.M | re.S))


class Schema(unittest.TestCase):
    def test_complete_ddl_only(self):
        blocks = SQL.strip().split("\n\n")
        self.assertEqual(len(blocks), 25)
        seen = set()
        for block in blocks:
            self.assertRegex(block, r"^CREATE TABLE `?\w+`? \(")
            self.assertTrue(block.endswith("ENGINE=InnoDB" + SUFFIX))
            self.assertEqual(block.count(";"), 1)
            self.assertIn("PRIMARY KEY", block)
            self.assertTrue(set(re.findall(r"REFERENCES `(\w+)`", block)) <= seen)
            seen.update(definitions(block))
        self.assertEqual(len(seen), 25)
        self.assertEqual(SQL.count("FOREIGN KEY"), 29)
        self.assertEqual(SQL.count("FOREIGN KEY (`tenant_id`,"), 13)
        self.assertEqual(SQL.count(" CHECK ("), 22)
        self.assertNotRegex(SQL, r"(?im)matjari_|/\*|--|^\s*SET\b|\b(USE|DROP|ALTER|DATABASE|GRANT|"
                                 r"INSERT|DELETE FROM|UPDATE .+ SET|LOAD|SOURCE|CALL|OUTFILE|TRIGGER)\b")
        self.assertEqual(hashlib.sha256(SQL.encode()).hexdigest(),
                         "131ac3c811d4ba4a8e791911965974b72fa56ae15bf2033b1c48eb12692345dd")

    def test_tested_schema_plus_selected_release(self):
        source = ROOT / "docs/db102/database-completion/evidence/full-tested-schema.sql"
        original = definitions(re.sub(r" AUTO_INCREMENT=\d+", "", source.read_text()))
        self.assertEqual(len(original), 23)
        actual = definitions(SQL)
        self.assertEqual(set(actual) - set(original), {"event_daily_counts", "event_rollup_state"})
        # Compare every original column, key and constraint modulo the release delta.
        for table, ddl in original.items():
            expected = ddl.replace("  KEY `ix_orders_store_time` (`tenant_id`,`store_id`,`placed_at`),",
                "  KEY `ix_orders_placed_report` (`placed_at`,`status`,`currency`,`total_amount`),\n"
                "  KEY `ix_orders_store_report` (`tenant_id`,`store_id`,`placed_at`,`status`,`payment_status`,`currency`,`total_amount`),")
            expected = expected.replace("  UNIQUE KEY `uq_users_email`",
                "  KEY `ix_users_platform_role` (`platform_role`,`id`),\n  UNIQUE KEY `uq_users_email`")
            self.assertEqual(actual[table], expected, table)
        extra = ROOT / "database/migrations/018_proposed_event_daily_counts.sql"
        for table, ddl in definitions(extra.read_text()).items():
            self.assertEqual(actual[table], ddl[:-1] + SUFFIX)
        for key in ("ix_orders_store_time", "ix_products_active_newest", "ix_products_active_price",
                    "ix_orders_store_status", "ix_events_time_type", "search_words", "ix_products_updated"):
            self.assertNotIn(key, SQL)
