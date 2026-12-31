"""Compare a private Batch B terminal capture with immutable Git evidence offline."""
import argparse
import json
from pathlib import Path
import re
import subprocess

REV = 'ead0ccd37505bff21b5c4b601fa8c4471cae5014'
ROOT = Path(__file__).resolve().parents[2]
PREFIX = 'docs/db102/database-completion/evidence/'
UUID = '2dd61afe-0391-11f2-b226-00155d801291'
DIGEST = 'cec5edf471079fc61f1fdf9d5cc872bd194e9a9daf38d0a8fe78dab7a5ee452d'


def require(ok, description):
    if not ok:
        raise SystemExit('Mismatch or missing evidence: ' + description)


def read(name):
    return subprocess.check_output(['git', 'show', REV + ':' + PREFIX + name],
                                   cwd=ROOT, text=True)


def ddl(text):
    # The attached mysql batch output escapes newlines within SHOW CREATE TABLE.
    result = {}
    for m in re.finditer(r'^CREATE TABLE `(\w+)` \(.*?\) ENGINE=InnoDB[^;\n]*',
                         text, re.M | re.S):
        require(m[1] not in result, 'duplicate definitions')
        result[m[1]] = re.sub(r' AUTO_INCREMENT=\d+', '', m[0])
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('capture', type=Path)
    b = parser.parse_args().capture.read_text()
    backup = read('shared-post-load-backup.txt')
    name = 'matjari-post-load-pre-merge-20261228-195457.sql.gz'
    require(all(s in backup.splitlines() for s in (
        'Backup: ' + name, 'SHA256: ' + DIGEST, 'Database: matjari_shared',
        'Host: alaadere', 'Gzip integrity: PASSED', 'Source data option: 2')),
        'approved backup')
    require(name + '  1762458681 bytes' in b and 'Byte count and SHA-256 match.' in b
            and DIGEST in Path(__file__).with_name('alaa-b.py').read_text(),
            'Batch B receipt and pinned digest')
    storage = read('shared-storage.txt')
    require(all(s in storage.splitlines() for s in (
        'Shared database: matjari_shared', 'Host: alaadere', 'MySQL version: 8.0.46',
        'Database directory size: 20 GiB', 'Integrity verification: PASSED',
        'Recorded batch loading seconds: 16320.082')), 'storage')
    report = json.loads(read('shared-full-verification.json'))
    batches, summary = read('shared-full-load.txt').split('\n{\n', 1)
    require(json.loads('{\n' + summary) == report, 'loader summary')
    rows = [json.loads(line) for line in batches.splitlines()]
    require(len(rows) == 4900, 'full-load batch count')
    for i, row in enumerate(rows, 101):
        require(row['run'] == 'final2026' and row['committedThroughOrder'] == i * 2000
                and row['targetFactRows'] == i * 10000, 'checkpoint ' + str(i))
    require(report == dict(run='final2026', targetFacts=50000000,
            recordedDatabaseSeconds=16320.082191228908,
            orders=dict(orders='10000000', cancelled='400525', bad_totals='0'),
            items=dict(items='14001325', bad_items='0'),
            payments=dict(payments='10000000', distinct_orders='10000000', bad_payments='0'),
            events=dict(events='40000000', purchases='10000000', cancelled='400525', bad_scope='0'),
            lines=dict(bad_subtotals='0')), 'generated integrity evidence')
    counts = read('shared-final-counts.txt').splitlines()[1:]
    require(counts == Path(__file__).with_name('expected-counts.tsv').read_text().splitlines(),
            'replica baseline')
    actual = re.findall(r'^(\w+)[ \t]+(\d+)\n\1[ \t]+CREATE TABLE ', b, re.M)
    require(len(actual) == 24 and [t + '\t' + n for t, n in actual] == counts,
            '24 exact table counts')
    require(re.findall(r'^(\w+)[ \t]+BASE TABLE[ \t]+InnoDB$', b, re.M)
            == [t for t, n in actual] and 'Foreign keys checked: 29' in b, 'engine/FK inventory')
    restored = ddl(re.sub(r'^\w+[ \t]+(?=CREATE TABLE )', '', b, flags=re.M).replace(r'\n', '\n'))
    lab = ddl(read('full-tested-schema.sql'))
    require(set(restored) == {t for t, n in actual} and
            set(restored) - set(lab) == {'db102_shared_seed_runs'}, 'table inventory')
    for t, sql in lab.items():
        sql = re.sub(r'^  KEY `(?:ix_audit_time_id|ix_stores_status_name_id)` .*?,\n',
                     '', sql, flags=re.M)
        sql = re.sub(r"_latin1(?='[ -~]*?')", '_utf8mb4', sql)
        require(sql == restored[t], 'lab DDL comparison ' + t)
    logs = re.findall(r'^primary\.(\d{6})[ \t]+(\d+)[ \t]+No$', b, re.M)
    require(logs == [(f'{i:06}', str(size)) for i, size in enumerate((
        180, 1074342311, 1074617589, 1074242269, 1074250143, 1074246004,
        1074425018, 1073833629, 1074339608, 1008080396), 1)], 'binary log inventory')
    space = re.findall(r'^C free ([.\d]+) GiB +WSL free ([.\d]+) GiB$', b, re.M)
    require(space and space[0] == ('128.3', '910.9') and space[-1] == ('100.3', '882.2'),
            'first and last free space')
    require('PARTITION BY' not in b and UUID + ':1-10972' in b and
            re.search(r'^primary\.000010\s+1008080396\s+' + UUID + ':1-10972$', b, re.M)
            and 'Compare privately with approved snapshot manifest before acceptance.' in b,
            'validation boundary')
    print('Matched backup receipt, final2026 report, 4900 checkpoints, 24 InnoDB counts,',
          sum(int(n) for t, n in actual), 'rows, 29 FK checks and 23 normalized lab definitions.')


if __name__ == '__main__':
    main()
