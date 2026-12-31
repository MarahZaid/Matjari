"""Exercise resume_d with a throwaway transaction store, never with Docker or the replica."""
import io
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import resume_d as r

OLD = r.Point(1178, 7612212, r.PREFIX)
NEW = r.Point(1180, 7612215, 'a'*64)
BATCH = [(b'INSERT INTO `events` VALUES (1),(2);\n',2),
         (b'INSERT INTO `events` VALUES (3);\n',1)]


class TransactionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)/'offline.db'
        self.con = self.open()
        self.con.execute('CREATE TABLE cursor_d(id INTEGER PRIMARY KEY,seq INTEGER,total INTEGER,fingerprint TEXT,seed TEXT)')
        self.con.execute('INSERT INTO cursor_d VALUES(1,?,?,?,?)',(OLD.seq,OLD.rows,OLD.digest,r.MANIFEST))
        self.fail = None

    def tearDown(self):
        self.con.close()

    def open(self):
        return sqlite3.connect(self.path, isolation_level=None)

    def query(self, script):
        if script == 'COMMIT;':
            if self.fail == 'before_commit':
                raise InterruptedError
            self.con.execute('COMMIT')
            if self.fail == 'after_commit':
                raise InterruptedError
            return []
        out = []
        stmt = script.decode().replace('START TRANSACTION','BEGIN').replace(
            r.CONTROL,'cursor_d').replace('@@session.sql_log_bin','0')
        for cmd in stmt.split(';'):
            cmd = cmd.strip()
            if not cmd:
                continue
            if cmd == 'SELECT ROW_COUNT(),@@warning_count':
                out.append(str(changed)+'\t'+str(int(self.fail == 'warning')))
            elif cmd == 'SELECT ROW_COUNT()':
                out.append(str(changed))
            else:
                changed = self.con.execute(cmd).rowcount
                if cmd.startswith('INSERT') and self.fail == 'mid_batch':
                    raise InterruptedError
        return out

    def reconnect(self, expected):
        self.con.close()
        self.con = self.open()
        self.assertEqual(self.con.execute('SELECT seq,total,fingerprint FROM cursor_d').fetchone(),
                         (expected.seq,expected.rows,expected.digest))
        self.assertEqual(self.con.execute('SELECT COUNT(*) FROM events').fetchone()[0],
                         expected.rows-OLD.rows)

    def test_ddl_committed_before_first_insert(self):
        self.con.execute('CREATE TABLE events(id INTEGER PRIMARY KEY)')
        self.reconnect(OLD)
        r.apply_batch(self.query, OLD, BATCH, NEW)
        self.reconnect(NEW)

    def test_power_loss(self):
        self.con.execute('CREATE TABLE events(id INTEGER PRIMARY KEY)')
        for stage in ['mid_batch','before_commit','after_commit']:
            self.fail = stage
            with self.assertRaises(InterruptedError):
                r.apply_batch(self.query, OLD, BATCH, NEW)
            self.reconnect(NEW if stage == 'after_commit' else OLD)

    def test_no_commit_on_warning_wrong_count_or_stale_cursor(self):
        self.con.execute('CREATE TABLE events(id INTEGER PRIMARY KEY)')
        for stage in ['warning','wrong_count','stale']:
            self.fail = stage
            batch = [(BATCH[0][0],5)] if stage == 'wrong_count' else BATCH
            with self.assertRaises(RuntimeError):
                r.apply_batch(self.query, NEW if stage == 'stale' else OLD, batch, NEW)
            self.reconnect(OLD)

    def test_control_statements_and_cursor(self):
        text = (b"SET @@GLOBAL.GTID_PURGED='never';\nDROP TABLE IF EXISTS `events`;\n"
                b"CREATE TABLE `events` (\nid INT\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\n"
                + BATCH[0][0] + BATCH[1][0] + b'-- Dump completed on 2026-12-29\n')
        with patch.object(r,'BASE',1),patch.object(r,'BASE_ROWS',2):
            import hashlib
            row=BATCH[0][0]
            prefix=hashlib.sha256(f'events {len(row)} {hashlib.sha256(row).hexdigest()}\n'.encode()).hexdigest()
            with patch.object(r,'PREFIX',prefix):
                stream=r.records(io.BytesIO(text),{'events':3})
                fp,_=r.position(stream,r.Point(1,2,prefix))
                work=list(r.batches(stream,fp))
                self.assertEqual(work[0][1],[BATCH[1]])
                self.assertEqual(work[0][2].rows,3)
                with self.assertRaises(RuntimeError):
                    r.position(r.records(io.BytesIO(text),{'events':3}), r.Point(1,2,'0'*64))

    def test_tuple_parser(self):
        self.assertEqual(r.inserts(b"INSERT INTO `events` VALUES (1,'x),('),(2,'q\\'q');\n"),('events',2))
        with self.assertRaises(RuntimeError):
            r.inserts(b"INSERT INTO `events` VALUES (1); DROP TABLE x;\n")


if __name__ == '__main__':
    unittest.main()
