"""Disposable DB102 campaign. No application configuration or host MySQL client."""
import argparse
import hashlib
import json
import secrets
import statistics
import subprocess
import sys
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from dashboard import monitor

BASE = Path('/mnt/d/MatjariDB102')
IMAGE = 'mysql@sha256:32e5836cf9530d670b55a27114f647c7d6bca27efacb87b47f83b41e7362c378'
DOCKER = ['docker', '--host', 'unix:///var/run/docker.sock']
CLIENT = ['mysql', '--no-defaults', '-uroot', '--protocol=socket', '-BN', '--raw']


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def docker(*args, data=None, timeout=300):
    return subprocess.run([*DOCKER, *args], input=data, stdout=subprocess.PIPE,
                          timeout=timeout, check=True).stdout


def save(path, obj):
    temp = path.with_suffix('.tmp')
    temp.write_text(json.dumps(obj, indent=2) + '\n')
    temp.replace(path)


def utc():
    return datetime.now(timezone.utc).isoformat()


class Node:
    def __init__(self, cid):
        self.cid = cid

    def execute(self, *args, data=None):
        return docker('exec', '-i', self.cid, *args, data=data)

    def sql(self, statement):
        return self.execute(*CLIENT, data=statement.encode()).decode().strip()

    def background(self, statement):
        return subprocess.Popen([*DOCKER, 'exec', self.cid, *CLIENT, '-e', statement],
                                stdout=subprocess.DEVNULL)


@contextmanager
def node(report):
    tag = 'p17-' + secrets.token_hex(8)
    label = 'org.matjari.p17=' + tag
    cid = docker('run', '--pull=never', '-d', '--rm', '--network=none', '--memory=2g',
                 '--name', tag, '--label', label, '-e', 'MYSQL_ALLOW_EMPTY_PASSWORD=yes',
                 IMAGE, '--skip-networking', '--log-bin=p17', '--server-id=17',
                 '--sync-binlog=1', '--innodb-flush-log-at-trx-commit=1',
                 '--innodb-buffer-pool-size=512M').decode().strip()
    db = Node(cid)
    try:
        info = json.loads(docker('inspect', cid))[0]
        require(info['HostConfig']['NetworkMode'] == 'none' and
                info['Config']['Labels']['org.matjari.p17'] == tag, 'Isolation failed')
        volume, = [m['Name'] for m in info['Mounts'] if m['Destination'] == '/var/lib/mysql']
        for attempt in range(480):
            if attempt % 30 == 0:
                logs = subprocess.run([*DOCKER, 'logs', '--tail', '2', cid], capture_output=True)
                print(tag, attempt, (logs.stdout + logs.stderr).decode().strip(), flush=True)
            if db.execute('cat', '/proc/1/comm').strip() == b'mysqld':
                ready = subprocess.run([*DOCKER, 'exec', cid, 'mysqladmin', '--protocol=socket',
                                        'ping'], capture_output=True)
                if ready.returncode == 0:
                    break
            time.sleep(1)
        else:
            raise RuntimeError('MySQL startup timed out')
        version = db.sql('SELECT VERSION(),@@log_bin,@@binlog_format,@@sync_binlog,'
                         '@@innodb_flush_log_at_trx_commit,@@skip_networking,@@foreign_key_checks')
        require(version == '8.4.13\t1\tROW\t1\t1\t1\t1', version)
        report['mysql'] = version.split()
        yield db
    finally:
        # The immutable ID comes only from this process's successful docker run.
        docker('stop', '-t', '40', cid)
        for _ in range(30):
            if not docker('ps', '-aq', '--filter', 'label=' + label).strip() and not docker(
                    'volume', 'ls', '-q', '--filter', 'name=^' + volume + '$').strip():
                break
            time.sleep(0.5)
        else:
            raise RuntimeError('Automatic removal incomplete for ' + tag)
        report['cleaned'].append(dict(name=tag, containerAbsent=True, volumeAbsent=True))
        print(tag, 'removed with its anonymous data volume', flush=True)


def partition(db, count, work):
    src = BASE / 'p9p10-20261211181217' / str(count)
    if not (src / 'manifest.json').exists():
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'catalogue-benchmark'))
        from generate import generate
        src = work / str(count)
        generate(src, count)
    manifest = json.loads((src / 'manifest.json').read_text())
    rows = (src / 'products.tsv').read_bytes()
    sha = hashlib.sha256(rows).hexdigest()
    require(manifest['seed'] == 28102 and sha == manifest['tables']['products']['sha256'],
            'Wrong catalogue input')
    db.execute('sh', '-c', 'cat > /var/lib/mysql-files/products.tsv', data=rows)
    schema = 'catalog' + str(count)
    use = 'USE ' + schema + '; '
    db.sql('CREATE DATABASE ' + schema + '; ' + use + """
    CREATE TABLE plain_products (
      id BIGINT UNSIGNED, tenant_id BIGINT UNSIGNED, store_id BIGINT UNSIGNED,
      price DECIMAL(13,2) NOT NULL, currency CHAR(3), active BOOLEAN, created_at DATETIME(3),
      PRIMARY KEY(id,created_at),
      KEY newest(tenant_id,store_id,active,created_at DESC,id DESC),
      KEY dates(created_at,active,price)
    ) ENGINE=InnoDB;
    CREATE TABLE weekly LIKE plain_products;
    ALTER TABLE weekly PARTITION BY RANGE COLUMNS(created_at) (
      PARTITION w1 VALUES LESS THAN ('2026-01-08'),
      PARTITION w2 VALUES LESS THAN ('2026-01-15'),
      PARTITION w3 VALUES LESS THAN ('2026-01-22'),
      PARTITION w4 VALUES LESS THAN (MAXVALUE));
    LOAD DATA INFILE '/var/lib/mysql-files/products.tsv' INTO TABLE plain_products
      CHARACTER SET utf8mb4 (id,tenant_id,store_id,@category,@sku,@name,@description,price,currency,active,created_at);
    INSERT INTO weekly SELECT * FROM plain_products;
    ANALYZE TABLE plain_products,weekly;""")
    tables = ['plain_products', 'weekly']
    hashes = []
    for table in tables:
        data = db.sql(use + 'SELECT * FROM ' + table + ' ORDER BY id,created_at')
        hashes.append(hashlib.sha256(data.encode()).hexdigest())
    dist = list(map(int, db.sql(use + ' UNION ALL '.join(
        f'SELECT COUNT(*) FROM weekly PARTITION(w{i})' for i in range(1, 5))).split()))
    require(sum(dist) == count and min(dist) > 0 and hashes[0] == hashes[1] and
            int(db.sql(use + 'SELECT COUNT(DISTINCT id) FROM weekly')) == count, 'Load mismatch')
    tenant = db.sql(use + 'SELECT tenant_id FROM weekly WHERE store_id=1 LIMIT 1')
    queries = [
        "SELECT COUNT(*),COUNT(price) FROM {} WHERE active=1 AND created_at >= '2026-01-08' AND created_at < '2026-01-15'",
        "SELECT COUNT(*),COUNT(price) FROM {} WHERE active=1 AND created_at >= '2026-01-08' AND created_at < '2026-01-22'",
        f"SELECT id,created_at FROM {{}} WHERE tenant_id={int(tenant)} AND store_id=1 AND active=1 ORDER BY created_at DESC,id DESC LIMIT 20"]
    result = dict(inputSHA256=sha, orderedHashes=hashes, distribution=dist, queries=[])
    for query, expected in zip(queries, ['w2', 'w2,w3', 'w1,w2,w3,w4']):
        variants = {}
        statements = []
        for table in tables:
            q = query.format(table)
            plan = db.sql(use + 'EXPLAIN ' + q)
            if table == 'weekly':
                require(plan.split('\t')[3] == expected, plan)
            variants[table] = dict(explain=plan, output=db.sql(use + q), samplesUs=[])
        require(variants['weekly']['output'] == variants['plain_products']['output'] != '', 'Query mismatch')
        # Alternate execution order in a single session. NOW(6) changes per statement.
        order = []
        for i in range(34):
            for table in tables[::1 if i % 2 == 0 else -1]:
                order.append(table)
                statements.append('SET @t=NOW(6);' + query.format(table) +
                                  ";SELECT CONCAT('elapsed=',TIMESTAMPDIFF(MICROSECOND,@t,NOW(6)));")
        samples = [int(s[8:]) for s in db.sql(use + '\n'.join(statements)).splitlines()
                   if s.startswith('elapsed=')]
        require(len(samples) == len(order), 'Incomplete measurements')
        for table, us in list(zip(order, samples))[8:]:
            variants[table]['samplesUs'].append(us)
        for v in variants.values():
            v.update(medianUs=statistics.median(v['samplesUs']), p95Us=sorted(v['samplesUs'])[28])
        result['queries'].append(dict(sql=query, variants=variants))
        print(count, expected, 'plain / weekly median us', *[v['medianUs'] for v in variants.values()], flush=True)
    return result


def prices(db):
    return db.sql('SELECT id,price FROM recovery.products ORDER BY id').splitlines()


def position(db):
    name, offset, *_ = db.sql('SHOW BINARY LOG STATUS').split('\t')
    return name, int(offset)


def incident(db, work, interval, ticks):
    db.sql("""CREATE DATABASE recovery;
      CREATE TABLE recovery.products(id BIGINT PRIMARY KEY,price DECIMAL(13,2) NOT NULL CHECK(price>=0));
      INSERT INTO recovery.products VALUES (1,125.00),(2,70.00),(3,60.00);
      FLUSH BINARY LOGS""")
    info = dict(intervalSeconds=interval, schedule=[], baseline=prices(db))
    deadline = time.monotonic() + interval
    for i in range(ticks):
        time.sleep(max(0, deadline-time.monotonic()))
        start = time.monotonic()
        event = dict(startUTC=utc(), latenessMs=round((start-deadline)*1000, 2))
        # No other writer exists during the snapshot. Verify both coordinates.
        before = position(db)
        dump = db.execute('mysqldump', '--no-defaults', '-uroot', '--protocol=socket',
                          '--single-transaction', '--skip-lock-tables', '--set-gtid-purged=OFF',
                          '--databases', 'recovery')
        path = work / f'snapshot-{i}.sql'
        path.write_bytes(dump)
        require(position(db) == before and path.read_bytes() == dump and
                b'Dump completed' in dump, 'Invalid snapshot')
        event.update(seconds=round(time.monotonic()-start, 4), size=len(dump),
                     sha256=hashlib.sha256(dump).hexdigest(), coordinate=before)
        info['schedule'].append(event)
        print('Backup tick', event, flush=True)
        deadline = max(deadline + interval, time.monotonic())
    db.sql('UPDATE recovery.products SET price=135 WHERE id=1;'
           'UPDATE recovery.products SET price=75 WHERE id=2;')
    info['intended'] = prices(db)
    stop = position(db)
    db.sql('START TRANSACTION; UPDATE recovery.products SET price=1 WHERE id=1; COMMIT;')
    info['damaged'] = prices(db)
    end = position(db)
    require(info['damaged'] == ['1\t1.00','2\t75.00','3\t60.00'] and
            info['intended'] == ['1\t135.00','2\t75.00','3\t60.00'] and
            before[0] == stop[0] == end[0] and before[1] < stop[1] < end[1], 'Incident mismatch')
    info.update(stopExclusive=stop, afterBadCommit=end)
    events = db.sql(f"SHOW BINLOG EVENTS IN '{before[0]}' FROM {before[1]}")
    info['events'] = events.splitlines()
    require(events.count('\tXid\t') == 3, 'Expected three commits')
    db.sql('FLUSH BINARY LOGS')
    # The pinned server image omits mysqlbinlog. Decode a closed file offline.
    log = work / before[0]
    log.write_bytes(db.execute('cat', '/var/lib/mysql/' + before[0]))
    info['logSHA256'] = hashlib.sha256(log.read_bytes()).hexdigest()
    info['reader'] = subprocess.check_output(['/usr/bin/mysqlbinlog', '--no-defaults',
                                              '--version'], text=True).strip()
    replay = subprocess.check_output(['/usr/bin/mysqlbinlog', '--no-defaults',
                                      '--verify-binlog-checksum', f'--start-position={before[1]}',
                                      f'--stop-position={stop[1]}', str(log)])
    require(replay.count(b'COMMIT') >= 2, 'Incomplete log stream')
    (work / 'replay.sql').write_bytes(replay)
    info['replaySHA256'] = hashlib.sha256(replay).hexdigest()
    print('Committed incident', info['damaged'], 'stop before', stop, flush=True)
    return info


def restore(db, work, info):
    start = time.monotonic()
    dump = (work / f"snapshot-{len(info['schedule'])-1}.sql").read_bytes()
    require(hashlib.sha256(dump).hexdigest() == info['schedule'][-1]['sha256'], 'Dump changed')
    db.execute(*CLIENT, data=dump)
    require(prices(db) == info['baseline'], 'Snapshot mismatch')
    restored = time.monotonic()
    replay = (work / 'replay.sql').read_bytes()
    require(hashlib.sha256(replay).hexdigest() == info['replaySHA256'], 'Replay changed')
    db.execute(*CLIENT, '--binary-mode', data=replay)
    info['recovered'] = prices(db)
    require(info['recovered'] == info['intended'], 'PITR mismatch')
    info.update(restoreSeconds=round(restored-start, 4),
                replayAndCheckSeconds=round(time.monotonic()-restored, 4))
    print('PITR verified', info['recovered'], flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=['all','partition','recovery','dashboard','operations'], nargs='?', default='all')
    parser.add_argument('--interval', type=int, default=3, help='seconds between scheduled backups')
    parser.add_argument('--ticks', type=int, default=2)
    parser.add_argument('--hold', type=int, default=6, help='seconds to hold dashboard row lock')
    args = parser.parse_args()
    require(1 <= args.interval <= 86400 and 1 <= args.ticks <= 31 and 3 <= args.hold <= 60, 'Invalid bounds')
    require(Path('/mnt/d/DockerData/DockerDesktopWSL/disk/docker_data.vhdx').is_file()
            and BASE.is_dir() and not BASE.is_symlink(), 'Confirm D: Docker storage and campaign directory')
    work = BASE / ('p17-' + secrets.token_hex(6))
    work.mkdir()
    print('Run directory', work, flush=True)
    report = dict(startUTC=utc(), image=IMAGE, cleaned=[], mode=args.mode)
    try:
        with node(report) as source:
            if args.mode in ('all','partition'):
                for count in [10000, 100000]:
                    report[str(count)] = partition(source, count, work)
            if args.mode in ('all','dashboard','operations'):
                report['health'] = monitor(source, work, args.hold)
                report['diagnosticErrors'] = source.sql(
                    'SELECT IFNULL(SCHEMA_NAME,"(no schema)"), LEFT(DIGEST_TEXT,120), SUM_ERRORS '
                    'FROM performance_schema.events_statements_summary_by_digest WHERE SUM_ERRORS>0 '
                    'ORDER BY SUM_ERRORS DESC LIMIT 5').splitlines()
            if args.mode in ('all','recovery','operations'):
                report['recovery'] = incident(source, work, args.interval, args.ticks)
                clock = time.monotonic()
        if 'recovery' in report:
            with node(report) as target:
                restore(target, work, report['recovery'])
                report['recovery']['rebuildThroughVerificationSeconds'] = round(time.monotonic()-clock, 3)
        report['status'] = 'PASS'
    except BaseException:
        report['status'] = 'FAIL'
        raise
    finally:
        report['finishUTC'] = utc()
        save(work / 'results.json', report)


if __name__ == '__main__':
    main()
