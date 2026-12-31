"""Single-purpose continuation of Hiba's interrupted 2026-12-29 T08 seed.

No automatic retries. The durable cursor and each data batch commit together.
Only CREATE TABLE for missing seed tables and INSERT rows pass from the seed.
"""
from collections import Counter
from contextlib import contextmanager
from dataclasses import dataclass
import gzip
import hashlib
import os
from pathlib import Path
import re
import subprocess as sp
import sys
import time

HERE = Path(__file__).resolve().parent
PRIVATE = Path.home() / 't08-private'
TAR = Path('/mnt/d/Downloads/t08-seed.tar')
PACKAGE = '6d771e12c537c5181289f5fdb608fad5b2c405e67e1b97b45d25cba988a74c81'
MANIFEST = '086738c81d99403ef064f0fbd888ffaad2ba5d22c89782fa797ac37ed4e7d0fd'
PREFIX = 'ff8489a58bedde1cdf63d6a586f5710276f581d5a4c38f4a0a46523069e8c8c3'
GTID = '2dd61afe-0391-11f2-b226-00155d801291:1-10972'
ID = '31d7b5eb23bb57fbd47509563c862c4152d3f22318905f19ac1014a62eb51a0f'
BASE, BASE_ROWS = 1178, 7612212
LIMIT = 8 * 1024 * 1024
DB = 'matjari_shared'
CONTROL = 't08_recovery.cursor_d'
CLIENT = ['--defaults-file=/var/run/mysqld/recover.cnf', '--protocol=SOCKET',
          '--socket=/var/run/mysqld/hiba.sock', '-uroot']
SESS = """SET SESSION sql_log_bin=0;
SET NAMES utf8mb4;
SET SESSION time_zone='+00:00';
SET SESSION sql_mode='NO_AUTO_VALUE_ON_ZERO';
SET SESSION foreign_key_checks=0;
SET SESSION unique_checks=0;
SET SESSION sql_notes=0;
USE matjari_shared;"""
GUARD = f"""SELECT @@server_id=8202 AND @@server_uuid='2a538908-03bf-11f2-bf76-abd73584f53f'
 AND @@skip_networking AND @@event_scheduler='OFF' AND @@gtid_mode='ON'
 AND @@enforce_gtid_consistency='ON' AND @@global.gtid_executed='{GTID}'
 AND @@global.gtid_purged='{GTID}' AND @@innodb_flush_log_at_trx_commit=1
 AND @@sync_binlog=1 AND @@session.sql_log_bin=0
 AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_connection_configuration);"""
STRINGS = re.compile(rb"'[^'\\]*(?:\\.[^'\\]*)*'")


def require(ok, detail):
    if not ok:
        raise RuntimeError(detail)


def baseline():
    raw = (HERE / 'expected-counts.tsv').read_bytes()
    require(hashlib.sha256(raw).hexdigest() ==
            'ecbcbee4768d52bdd0dcde9c03db0135d2f45224fc6bacdfbec16a404553a0e4',
            'Unexpected count baseline')
    return {t: int(n) for t, n in (line.split() for line in raw.decode().splitlines())}


def inserts(row):
    m = re.match(rb'INSERT INTO `([a-z_0-9]+)` VALUES ', row)
    require(m and row.endswith(b');\n') and len(row) <= LIMIT, 'Unexpected INSERT format')
    clean = STRINGS.sub(b'?', row[m.end():-2])
    require(b"'" not in clean and b';' not in clean and clean.startswith(b'('), 'Malformed tuple')
    return m[1].decode(), clean.count(b'),(') + 1


def records(lines, expected):
    """Strictly select table definitions and extended INSERTs from authenticated input."""
    names = list(expected)
    seen, counts = [], Counter()
    footer = False
    for row in lines:
        if row.startswith(b'CREATE TABLE '):
            m = re.fullmatch(rb'CREATE TABLE `([a-z_0-9]+)` \(\n', row)
            require(m and len(seen) < len(names) and m[1].decode() == names[len(seen)],
                    'Unexpected table order')
            if seen:
                require(counts[seen[-1]] == expected[seen[-1]], 'Incomplete seed table')
            seen.append(m[1].decode())
            ddl = bytearray(row)
            for part in lines:
                ddl.extend(part)
                require(len(ddl) < 262144, 'Unexpected DDL length')
                if part.startswith(b') ENGINE=InnoDB ') and part.endswith(b';\n'):
                    break
            require(ddl.endswith(b';\n') and ddl.count(b';') == 1, 'Malformed DDL')
            yield seen[-1], bytes(ddl), 0
        elif row.startswith(b'INSERT '):
            t, n = inserts(row)
            require(seen and t == seen[-1], 'Wrong INSERT target')
            counts[t] += n
            require(counts[t] <= expected[t], 'Excess rows in seed')
            yield t, row, n
        elif row.startswith(b'-- Dump completed on '):
            footer = True
    require(footer and seen == names and all(counts[t] == expected[t] for t in names),
            'Missing footer, table or rows')


@contextmanager
def seed():
    require(hashlib.sha256((PRIVATE / 'seed.manifest').read_bytes()).hexdigest() == MANIFEST,
            'Manifest changed')
    require((PRIVATE / 'receipt.sha256').read_text().split() == [PACKAGE, MANIFEST],
            'Receipt changed')
    with sp.Popen([sys.executable, '-I', HERE / 'seed-envelope.py', 'stream', TAR, PACKAGE],
                  stdout=sp.PIPE) as proc:
        try:
            with gzip.GzipFile(fileobj=proc.stdout) as data:
                yield records(iter(data), baseline())
            require(proc.wait() == 0, 'Encrypted stream verification failed')
        finally:
            proc.stdout.close()
            if proc.poll() is None:
                proc.terminate()


@dataclass(frozen=True)
class Point:
    seq: int
    rows: int
    digest: str


class Fingerprint:
    def __init__(self):
        self.hash = hashlib.sha256()
        self.seq = self.rows = 0

    def add(self, name, row, n):
        self.seq += 1
        self.rows += n
        self.hash.update(f'{name} {len(row)} {hashlib.sha256(row).hexdigest()}\n'.encode())
        if self.seq == BASE:
            require(self.point() == Point(BASE, BASE_ROWS, PREFIX), 'Original prefix changed')

    def point(self):
        return Point(self.seq, self.rows, self.hash.hexdigest())


def position(stream, cursor):
    require(cursor.seq >= BASE, 'Invalid checkpoint')
    fp = Fingerprint()
    definitions = {}
    for t, row, n in stream:
        if not n:
            definitions[t] = row
            continue
        fp.add(t, row, n)
        if fp.seq == cursor.seq:
            require(fp.point() == cursor, 'Seed does not match durable cursor')
            return fp, definitions
    raise RuntimeError('Checkpoint beyond seed')


def batches(stream, fp):
    pending, size = [], 0
    for t, row, n in stream:
        if pending and (not n or size + len(row) > LIMIT or len(pending) >= 8):
            yield None, pending, fp.point()
            pending, size = [], 0
        if not n:
            yield t, row, fp.point()
            continue
        fp.add(t, row, n)
        pending.append((row, n))
        size += len(row)
    if pending:
        yield None, pending, fp.point()


def apply_batch(db, previous, batch, current):
    """Any failure before COMMIT closes the connection with the transaction open."""
    chunks = [b'START TRANSACTION;\n']
    for row, n in batch:
        chunks.extend((row, b'SELECT ROW_COUNT(),@@warning_count;\n'))
    chunks.append(f"""UPDATE {CONTROL} SET seq={current.seq}, total={current.rows}, fingerprint='{current.digest}'
WHERE id=1 AND seq={previous.seq} AND total={previous.rows} AND fingerprint='{previous.digest}'
AND seed='{MANIFEST}' AND @@session.sql_log_bin=0;
SELECT ROW_COUNT();
""".encode())
    expected = [f'{n}\t0' for _, n in batch] + ['1']
    require(db(b''.join(chunks)) == expected, f'Batch invariant failed at {previous.seq+1}')
    require(db('COMMIT;') == [], 'Unconfirmed commit')


def output(*args):
    return sp.check_output(args, text=True).strip()


def docker(*args):
    return output('docker', 'exec', ID, *args)


@contextmanager
def client():
    args = ['docker','exec','-i',ID,'mysql',*CLIENT,'-BN','--unbuffered',
            '--binary-mode','--skip-reconnect','--local-infile=0','--max-allowed-packet=128M']
    with sp.Popen(args, stdin=sp.PIPE, stdout=sp.PIPE, stderr=sp.STDOUT) as proc:
        def query(sql):
            raw = sql if isinstance(sql, bytes) else sql.encode()
            proc.stdin.write(raw + b"\nSELECT 'T08_ACK';\n")
            proc.stdin.flush()
            result = []
            for line in proc.stdout:
                if line == b'T08_ACK\n':
                    return result
                if line.startswith(b'ERROR'):
                    # Suppress SQL excerpts which can contain customer data.
                    raise RuntimeError(line[:150].decode(errors='replace').split("near '")[0])
                result.append(line.decode().rstrip('\n'))
            raise RuntimeError('Lost MySQL session. Do not retry automatically.')
        try:
            require(query(SESS + '\n' + GUARD) == ['1'], 'Session/GTID guard failed')
            yield query
        finally:
            proc.stdin.close()
            proc.wait()


def recovered(names):
    fp = Fingerprint()
    args = ['docker','exec',ID,'mysqldump',*CLIENT,'--no-tablespaces','--skip-lock-tables',
            '--set-gtid-purged=OFF','--quick','--hex-blob','--skip-triggers','--skip-comments',DB,*names]
    with sp.Popen(args, stdout=sp.PIPE) as proc:
        for row in proc.stdout:
            if row.startswith(b'INSERT INTO '):
                t, n = inserts(row)
                fp.add(t, row, n)
        require(proc.wait() == 0, 'Read-only fingerprint failed')
    return fp.point()


def cursor_at(db):
    if db("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='t08_recovery' AND table_name='cursor_d';") == ['1']:
        rows = db(f"SELECT seq,total,fingerprint,seed FROM {CONTROL};")
        if rows:
            require(len(rows) == 1, 'Multiple cursors')
            seq, count, digest, manifest = rows[0].split('\t')
            require(manifest == MANIFEST, 'Unexpected checkpoint seed')
            return Point(int(seq), int(count), digest)
    return Point(BASE, BASE_ROWS, PREFIX)


def create_cursor(db, cursor):
    db(f"""CREATE DATABASE IF NOT EXISTS t08_recovery;
CREATE TABLE IF NOT EXISTS {CONTROL} (id TINYINT PRIMARY KEY, seq BIGINT NOT NULL,
total BIGINT NOT NULL, fingerprint CHAR(64) NOT NULL, seed CHAR(64) NOT NULL) ENGINE=InnoDB;""")
    require(db("SELECT engine FROM information_schema.tables WHERE table_schema='t08_recovery' AND table_name='cursor_d';") == ['InnoDB'], 'Cursor engine')
    if db(f'SELECT COUNT(*) FROM {CONTROL};') == ['0']:
        db(f"INSERT INTO {CONTROL} VALUES(1,{cursor.seq},{cursor.rows},'{cursor.digest}','{MANIFEST}');")
    require(cursor_at(db) == cursor, 'Cursor initialization')


def continuation(db, stream, on_start):
    expected = baseline()
    cursor = cursor_at(db)
    fp, ddl = position(stream, cursor)
    names = db("SELECT table_name FROM information_schema.tables WHERE table_schema='matjari_shared' ORDER BY table_name;")
    require(names == list(expected)[:len(names)] and len(ddl) <= len(names), 'Table inventory gap')
    require(db("SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema='matjari_shared';") == ['0'], 'Unexpected trigger')
    require(recovered(names) == cursor and db(GUARD) == ['1'], 'Persisted boundary mismatch')
    print('Verified recovered boundary', cursor, flush=True)
    db('SET GLOBAL innodb_redo_log_capacity=4294967296;')
    require(db('SELECT @@global.innodb_redo_log_capacity;') == ['4294967296'], 'Redo target')
    create_cursor(db, cursor)
    start = None
    for name, data, point in batches(stream, fp):
        if name:
            # Atomic DDL commits separately. An interrupted empty table must match exactly.
            if name in names:
                require(db(f'SELECT COUNT(*) FROM `{name}`;') == ['0'], 'Nonempty uncheckpointed table')
                definition = db(f'SHOW CREATE TABLE `{name}`;')[0].split('\t',1)[1]
                require(definition.replace('\\n','\n') == data.decode().rstrip(';\n'), 'Uncheckpointed DDL mismatch')
            else:
                db(data)
                names.append(name)
            continue
        if start is None:
            start = time.time()
            on_start(start)
            print('START',start,cursor.rows,flush=True)
        apply_batch(db, cursor, data, point)
        cursor = point
        print('COMMITTED',time.time(),cursor.seq,cursor.rows,flush=True)
    require(cursor.rows == sum(expected.values()) and cursor_at(db) == cursor, 'Final checkpoint')
    require(db(GUARD) == ['1'], 'GTID drift')
    db('SET SESSION foreign_key_checks=1; SET SESSION unique_checks=1; SET GLOBAL super_read_only=ON;')
    require(db('SELECT @@read_only,@@super_read_only;') == ['1\t1'], 'Seal failed')
    for name, count in expected.items():
        require(db(f'SELECT COUNT(*) FROM `{name}`;') == [str(count)], 'Count mismatch '+name)
    require(db("""SELECT COUNT(*) FROM db102_shared_seed_runs WHERE run_id='final2026'
    AND next_order=10000001 AND items_loaded=14001325 AND verified_through=10000000
    AND ABS(load_seconds-16320.082191228908)<0.001;""") == ['1'], 'Loader mismatch')
    print('Counts and loader verified. Hold for schema, FK and integrity review. No replication.')


if __name__ == '__main__':
    require(sys.argv[1:] == ['offline-plan'], 'Use run_recovery.py only for authorized continuation')
    with seed() as stream:
        fp, ddl = position(stream, Point(BASE, BASE_ROWS, PREFIX))
        count = maximum = 0
        for name, data, point in batches(stream, fp):
            if not name:
                count += 1
                maximum = max(maximum, sum(len(row) for row, n in data))
        print('Offline only:', count, 'batches, max bytes', maximum, 'final', fp.point())
