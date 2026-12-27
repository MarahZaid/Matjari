"""P18. Run from the repository root with python3 -B."""
import argparse
import time
import hashlib
import json
import secrets
import statistics
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent), str(HERE.parent/'p17'), str(HERE.parent/'catalogue-benchmark')]
from p17.run import BASE, IMAGE, node, require, save, utc
sys.path.insert(0, str(HERE.parent/'catalogue-benchmark'))
from run import COLUMNS, migrations, generate

USE = 'USE p18; '
INDEX = 'ix_products_store_active_newest'
SCOPE = 'tenant_id=1 AND store_id=1 AND active=1'
BROWSE = 'SELECT id,name,price,currency FROM products WHERE ' + SCOPE
NEWEST = BROWSE + ' ORDER BY created_at DESC,id DESC LIMIT 21'
QUERIES = {
    'newest': NEWEST,
    'global recent': 'SELECT id,name,price,currency FROM products WHERE active=1 ORDER BY created_at DESC,id DESC LIMIT 21',
    'text search': "SELECT id,name FROM products WHERE active=1 AND (name LIKE '%Coffee%' OR description LIKE '%Coffee%') ORDER BY created_at DESC,id DESC LIMIT 21",
    'price': BROWSE + " AND currency='EUR' AND price BETWEEN 10 AND 150 ORDER BY price,id LIMIT 21",
    'category': BROWSE + ' AND category_id=1 ORDER BY created_at DESC,id DESC LIMIT 21',
    'availability': 'SELECT p.id,p.name,p.price FROM products p JOIN inventory i ON i.tenant_id=p.tenant_id AND i.store_id=p.store_id AND i.product_id=p.id WHERE p.tenant_id=1 AND p.store_id=1 AND p.active=1 AND i.quantity_on_hand>i.reserved_quantity ORDER BY p.price,p.id LIMIT 21',
    'inventory page': 'SELECT i.product_id,i.quantity_on_hand,i.reserved_quantity,p.name FROM inventory i JOIN products p ON p.id=i.product_id AND p.tenant_id=i.tenant_id AND p.store_id=i.store_id WHERE i.tenant_id=1 AND i.store_id=1 ORDER BY i.product_id LIMIT 20 OFFSET 1000',
    'stock totals': 'SELECT COUNT(*),SUM(quantity_on_hand),SUM(reserved_quantity) FROM inventory WHERE tenant_id=1 AND store_id=1',
    'category counts': 'SELECT category_id,COUNT(*) FROM products WHERE ' + SCOPE + ' GROUP BY category_id ORDER BY category_id',
    'alphabetical': BROWSE + ' ORDER BY name,id LIMIT 21',
    'missing inventory': 'SELECT p.id FROM products p LEFT JOIN inventory i ON i.product_id=p.id AND i.tenant_id=p.tenant_id AND i.store_id=p.store_id WHERE p.tenant_id=1 AND p.store_id=1 AND i.product_id IS NULL ORDER BY p.id LIMIT 20',
    'low stock': 'SELECT product_id,quantity_on_hand-reserved_quantity AS available FROM inventory WHERE tenant_id=1 AND store_id=1 AND quantity_on_hand-reserved_quantity BETWEEN 1 AND 5 ORDER BY available,product_id LIMIT 20'
}
RANK = """SELECT DIGEST,COUNT_STAR,AVG_TIMER_WAIT,SUM_ROWS_EXAMINED,SUM_ERRORS,
SUM_TIMER_WAIT,MAX_TIMER_WAIT,DIGEST_TEXT,QUERY_SAMPLE_TEXT FROM performance_schema.events_statements_summary_by_digest
WHERE SCHEMA_NAME='p18' AND DIGEST_TEXT LIKE 'SELECT %'
ORDER BY AVG_TIMER_WAIT DESC,DIGEST"""


def sha(data):
    return hashlib.sha256(data).hexdigest()


def load(db, work, report):
    src = BASE/'p9p10-20261211181217'/'100000'
    if not (src/'manifest.json').exists():
        src = work/'100000'
        generate(src, 100000)
    manifest = json.loads((src/'manifest.json').read_text())
    require(manifest['products'] == 100000 and manifest['seed'] == 28102, 'Unexpected seed')
    schema = migrations(work).read_text()
    db.sql('CREATE DATABASE p18; ' + USE + schema)
    report.update(dataset=manifest, schemaSHA256=sha(schema.encode()))
    for table, columns in COLUMNS.items():
        data = (src/(table+'.tsv')).read_bytes()
        meta = manifest['tables'][table]
        require(sha(data) == meta['sha256'], table)
        target = '/var/lib/mysql-files/' + table + '.tsv'
        db.execute('sh','-c','cat > '+target,data=data)
        res = db.sql(USE + f"LOAD DATA INFILE '{target}' INTO TABLE {table} CHARACTER SET utf8mb4 ({columns}); SHOW COUNT(*) WARNINGS; SELECT COUNT(*) FROM {table}")
        require(res.split() == ['0', str(meta['rows'])], res)
        print(table, meta['rows'], flush=True)
    require(db.sql(USE + 'SELECT COUNT(*) FROM inventory WHERE reserved_quantity>quantity_on_hand') == '0', 'stock')


def attempt(db, queries, reps):
    # Only statements between the reset and the read can enter the measured window.
    sql = list(queries.values())
    db.sql(USE + ';'.join(sql))
    workload = [q for i in range(reps) for q in sql[i:]+sql[:i]]
    start = time.monotonic()
    db.sql(USE + 'TRUNCATE performance_schema.events_statements_summary_by_digest;\n' +
           ';\n'.join(workload) + ';')
    elapsed = time.monotonic()-start
    results = []
    mapping = {q:name for name,q in queries.items()}
    for row in db.sql(RANK).splitlines():
        digest, n, avg, rows, errors, total, peak, normalized, sample = row.split('\t',8)
        sample = sample.strip().rstrip(';').strip()
        if sample not in mapping:
            continue
        require(int(n)==reps and errors=='0', row)
        results.append(dict(name=mapping[sample], digest=digest, normalized=normalized,
                            sql=sample, totalPs=int(total), maxPs=int(peak), wallSeconds=elapsed, calls=int(n), avgPs=int(avg), meanMs=int(avg)/1e9,
                            examinedTotal=int(rows), examinedPerCall=int(rows)/int(n), errors=int(errors)))
    require(len(results)==len(queries), 'Incomplete digest ranking: '+str([v['name'] for v in results]))
    return results


def rank(db, queries, reps, report):
    for _ in range(3):
        results = attempt(db, queries, reps)
        bad = [r for r in results if not (
            0 < r['avgPs'] <= r['maxPs'] <= r['totalPs'] <= r['wallSeconds']*1e12
            and abs(r['totalPs']/reps-r['avgPs']) <= 1_000_000)]
        if not bad and sum(r['totalPs'] for r in results) <= results[0]['wallSeconds']*1e12:
            break
        report.setdefault('rejectedWindows',[]).append(results)
        print('Timer check rejected window', [r['name'] for r in bad], flush=True)
    else:
        raise RuntimeError('Unreliable timer readings')
    for v in results[:10]:
        v['plan'] = db.sql(USE + 'EXPLAIN ANALYZE '+v['sql']).replace('\\n','\n')
        require('actual time' in v['plan'], v['name'])
        print(v['name'], v['meanMs'], v['examinedPerCall'], flush=True)
    return results


def fingerprint(db):
    return sha(db.sql(USE + 'SELECT * FROM products ORDER BY id').encode())


def arm(db, present, report):
    db.sql(USE + 'ANALYZE TABLE products, inventory')
    pages = db.sql("""SELECT index_name,stat_value,@@innodb_page_size
      FROM mysql.innodb_index_stats WHERE database_name='p18' AND table_name='products'
      AND stat_name='size' ORDER BY index_name""")
    allocation = {}
    for line in pages.splitlines():
        idx, n, size = line.split()
        allocation[idx] = int(n)*int(size)
    require((INDEX in allocation)==present, pages)
    out = dict(allocatedBytes=allocation, beforeSHA256=fingerprint(db),
               page=db.sql(USE + NEWEST), read=rank(db,{'newest':NEWEST},15,report)[0])
    writes = {
        'insert': """INSERT INTO products(id,tenant_id,store_id,category_id,sku,name,description,price,currency,active,created_at)
        SELECT id+1000000,tenant_id,store_id,category_id,CONCAT('P18-',sku),name,description,price,currency,active,created_at
        FROM products WHERE id BETWEEN 1 AND 500 ORDER BY id""",
        'toggle': 'UPDATE products SET active=1-active,updated_at=updated_at WHERE id BETWEEN 1 AND 500'
    }
    # Rollback isolates DML maintenance from fsync and keeps logical inputs identical.
    for label, stmt in writes.items():
        block = ('START TRANSACTION; SET @t=NOW(6); '+stmt+
                 '; SELECT ROW_COUNT(),TIMESTAMPDIFF(MICROSECOND,@t,NOW(6)); ROLLBACK;\n')
        measured = [list(map(int,line.split())) for line in db.sql(USE + block*9).splitlines()]
        require(len(measured)==9 and all(n==500 for n,t in measured), label)
        samples = [t for n,t in measured]
        out[label] = dict(sql=stmt, warmupUs=samples[:2], samplesUs=samples[2:],
                          medianMs=statistics.median(samples[2:])/1000)
        print(label, out[label]['medianMs'], flush=True)
    out['afterSHA256'] = fingerprint(db)
    require(out['afterSHA256']==out['beforeSHA256'], 'Rollback mismatch')
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--ranking-only', action='store_true')
    args = parser.parse_args()
    require(Path('/mnt/d/DockerData/DockerDesktopWSL/disk/docker_data.vhdx').is_file()
            and BASE.is_dir() and not BASE.is_symlink(), 'D: storage unavailable')
    work = BASE/('p18-'+secrets.token_hex(6))
    work.mkdir()
    print(work, flush=True)
    report = dict(image=IMAGE, start=utc(), cleaned=[], rankingSQL=RANK, status='FAIL')
    try:
        with node(report) as db:
            load(db, work, report)
            if not args.ranking_only:
                report['before'] = arm(db,False,report)
            ddl = (HERE.parents[1]/'migrations/010_proposed_products_store_newest_index.sql').read_text()
            report['indexDDL'] = ddl
            db.sql(USE + ddl)
            if args.ranking_only:
                db.sql(USE + 'ANALYZE TABLE products, inventory')
            else:
                report['after'] = arm(db,True,report)
                for key in ['page','beforeSHA256']:
                    require(report['before'][key]==report['after'][key], key)
            report['ranking'] = rank(db,QUERIES,7,report)
        report['status'] = 'PASS'
    finally:
        report['finish'] = utc()
        save(work/'results.json', report)


if __name__ == '__main__':
    main()
