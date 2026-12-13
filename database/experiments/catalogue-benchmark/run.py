"""Run the MySQL-only catalogue campaign on private pinned Docker instances."""
import argparse
import hashlib
import json
import os
import secrets
import re
import statistics
import subprocess
import time
from pathlib import Path

from generate import COLUMNS, generate
from search import Search

ROOT = Path(__file__).resolve().parents[3]
DOCKER = ['docker', '--host', 'unix:///var/run/docker.sock']
IMAGE = 'mysql:8.4.13'
DB = 'matjari_benchmark'
SOCKET = '/var/run/mysqld/mysqld.sock'
CREDENTIALS = '/dev/shm/matjari-benchmark.cnf'
MIGRATIONS = ('001', '002', '003', '005', '006', '007', '008', '009')


def command(args, *, data=None, source=None, timeout=120):
    return subprocess.run(args, input=data, stdin=source, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          check=True, timeout=timeout).stdout


def docker(*args, **kwargs):
    return command([*DOCKER, *args], **kwargs)


def literal(value):
    if value == r'\N':
        return 'NULL'
    return "'" + value.replace("'", "''") + "'"


def insert_artifact(directory, table, rows_per_statement=500):
    out = directory / f'{table}.sql'
    with (directory / f'{table}.tsv').open() as source, out.open('w') as target:
        target.write('START TRANSACTION;\n')
        chunk = []
        for line in source:
            chunk.append('(' + ','.join(map(literal, line.rstrip('\n').split('\t'))) + ')')
            if len(chunk) == rows_per_statement:
                target.write(f"INSERT INTO {table} ({COLUMNS[table]}) VALUES "+','.join(chunk)+';\n')
                chunk.clear()
        if chunk:
            target.write(f"INSERT INTO {table} ({COLUMNS[table]}) VALUES "+','.join(chunk)+';\n')
        target.write('COMMIT;\n')
    return out


def migrations(directory):
    out = directory / 'schema.sql'
    contents = []
    for prefix in MIGRATIONS:
        [path] = (ROOT/'database/migrations').glob(f'{prefix}_*.sql')
        sql = path.read_text()
        if prefix == '001':
            sql = re.sub(r'^CREATE DATABASE IF NOT EXISTS matjari_shared[^\n]*\n', '', sql, count=1, flags=re.M)
            sql = re.sub(r'^USE matjari_shared;[^\n]*\n', '', sql, count=1, flags=re.M)
            sql = sql.split('-- Initial validation')[0]
        assert not re.search(r'^\s*(?:USE|CREATE DATABASE)\b', sql, re.M | re.I), path
        contents.append(sql)
    out.write_text('\n'.join(contents))
    return out


class Instance:
    def __init__(self, run, count, method):
        self.name = f'matjari-bench-{run}-{count}-{method}'
        self.volume = self.name + '-data'
        self.files = self.name + '-files'
        self.account = 'bench_local'
        self.secret = secrets.token_hex(24)

    def start(self):
        # Root is reachable only through the private container socket. Workloads use
        # a separate benchmark-schema account, with FILE granted on this instance.
        for volume in (self.volume, self.files):
            docker('volume', 'create', '--label', 'org.matjari.scope=db102-benchmark', volume)
        docker('run', '-d', '--name', self.name, '--hostname', self.name, '--network', 'none',
               '--label', 'org.matjari.scope=db102-benchmark', '--memory', '3g',
               '--mount', f'type=volume,src={self.volume},dst=/var/lib/mysql',
               '--mount', f'type=volume,src={self.files},dst=/var/lib/mysql-files',
               '-e', 'MYSQL_ALLOW_EMPTY_PASSWORD=yes', '-e', f'MYSQL_DATABASE={DB}', IMAGE,
               '--skip-networking', '--character-set-server=utf8mb4', '--collation-server=utf8mb4_0900_ai_ci',
               '--innodb-buffer-pool-size=1G', '--innodb-buffer-pool-dump-at-shutdown=OFF',
               '--innodb-buffer-pool-load-at-startup=OFF', '--skip-log-bin', timeout=180)
        try:
            self.wait()
            self.root(f"CREATE USER '{self.account}'@'localhost' IDENTIFIED BY '{self.secret}'; "
                      f"GRANT ALL ON {DB}.* TO '{self.account}'@'localhost'; "
                      f"GRANT FILE ON *.* TO '{self.account}'@'localhost';")
            self.client_config()
            self.verify()
        except BaseException:
            self.stop()
            raise

    def resume(self):
        ownership=docker('inspect','--format','{{index .Config.Labels "org.matjari.scope"}} {{.HostConfig.NetworkMode}}',self.name).decode().strip()
        assert ownership=='db102-benchmark none'
        docker('start',self.name,timeout=45)
        self.wait()
        self.root(f"ALTER USER '{self.account}'@'localhost' IDENTIFIED BY '{self.secret}';")
        self.client_config()
        self.verify()

    def client_config(self):
        config = f'[client]\nuser={self.account}\npassword={self.secret}\n'
        docker('exec', '-i', self.name, 'sh', '-ec', f'umask 077; cat > {CREDENTIALS}', data=config.encode())

    def cold_restart(self):
        docker('restart','--time','20',self.name,timeout=45)
        self.wait()
        self.client_config()
        self.verify()

    def wait(self):
        for attempt in range(300):
            try:
                self.root('SELECT 1')
                if docker('exec', self.name, 'cat', '/proc/1/comm').strip() == b'mysqld':
                    return
            except subprocess.CalledProcessError:
                pass
            time.sleep(1)
        raise RuntimeError('Private MySQL startup did not finish')

    def root(self, sql):
        return docker('exec','-i',self.name,'mysql','--no-defaults','--user=root','--protocol=SOCKET',
                      f'--socket={SOCKET}',f'--database={DB}','-NB',data=sql.encode())

    def verify(self):
        identity = self.query("SELECT DATABASE(),@@hostname,VERSION(),@@skip_networking,@@session.foreign_key_checks,CURRENT_USER()").strip().split('\t')
        assert identity[:2] == [DB,self.name] and re.fullmatch(r'8\.4\.13(?:[.-].*)?',identity[2]) and identity[3:] == ['1','1',f'{self.account}@localhost'], identity

    def query(self, sql=None, *, source=None, timeout=120):
        return docker('exec','-i',self.name,'mysql',f'--defaults-extra-file={CREDENTIALS}',
                      '--protocol=SOCKET',f'--socket={SOCKET}',f'--database={DB}',
                      '--default-character-set=utf8mb4','-NB','--show-warnings',
                      data=sql.encode() if sql is not None else None,source=source,timeout=timeout).decode()

    def stop(self):
        docker('stop','--time','15',self.name,timeout=30)


def seed(instance, directory, manifest, method):
    times = {}
    for table, meta in manifest['tables'].items():
        assert table in COLUMNS
        start = time.perf_counter()
        if method == 'load':
            imported = f'/var/lib/mysql-files/{table}.tsv'
            docker('cp', str(directory/(table+'.tsv')), f'{instance.name}:{imported}', timeout=120)
            docker('exec',instance.name,'chmod','644',imported)
            start = time.perf_counter()
            result = instance.query(f"START TRANSACTION; LOAD DATA INFILE '{imported}' INTO TABLE {table} "
                                    f"CHARACTER SET utf8mb4 FIELDS TERMINATED BY '\\t' LINES TERMINATED BY '\\n' ({COLUMNS[table]}); "
                                    'SHOW COUNT(*) WARNINGS; COMMIT;', timeout=300)
            assert result.strip() == '0', result
        else:
            with (directory/f'{table}.sql').open('rb') as source:
                result = instance.query(source=source, timeout=300)
            assert not result.strip(), result
        elapsed = time.perf_counter()-start
        actual = instance.query(f'SELECT COUNT(*) FROM {table}').strip()
        assert int(actual) == meta['rows'], table
        times[table] = {'seconds':elapsed,'rows':int(actual)}
    return times


def digests(db):
    result = {}
    for table, columns in COLUMNS.items():
        pk = columns.split(',')[0]
        rows = db.query(f'SELECT JSON_ARRAY({columns}) FROM {table} ORDER BY {pk}')
        result[table] = hashlib.sha256(rows.encode()).hexdigest()
    return result


def gate(db):
    assert db.query('SELECT COUNT(*) FROM inventory WHERE reserved_quantity>quantity_on_hand').strip() == '0'
    assert db.query('SELECT COUNT(*) FROM products p LEFT JOIN categories c ON c.tenant_id=p.tenant_id AND c.store_id=p.store_id AND c.id=p.category_id WHERE p.category_id IS NOT NULL AND c.id IS NULL').strip() == '0'
    table = db.query("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND engine='InnoDB'").strip()
    assert table == '22', table
    high = db.query("""START TRANSACTION;
    INSERT INTO products(id,tenant_id,store_id,sku,name,price,currency,active)
    VALUES (9223372036854775809,1,1,'BENCH-HIGH-ID','high id',99999999999.99,'USD',0);
    SELECT CAST(id AS CHAR),CAST(price AS CHAR) FROM products WHERE id=CAST('9223372036854775809' AS UNSIGNED);
    ROLLBACK;
    """).strip()
    assert high == '9223372036854775809\t99999999999.99', high
    rejected={}
    for name, statement, expected in [
        ('inventory_reserved','UPDATE inventory SET reserved_quantity=quantity_on_hand+1 WHERE product_id=(SELECT MIN(id) FROM products WHERE id IN (SELECT product_id FROM inventory))',3819),
        ('sku_format',"UPDATE products SET sku='invalid sku' WHERE id=1",3819),
        ('category_scope','UPDATE products SET category_id=1200 WHERE id=1',1452),
    ]:
        # One transaction per negative probe. On error the client disconnects and rolls back.
        if name=='inventory_reserved':
            statement='UPDATE inventory SET reserved_quantity=quantity_on_hand+1 ORDER BY product_id LIMIT 1'
        if name=='category_scope':
            statement='UPDATE products SET category_id=1200 WHERE store_id<>200 ORDER BY id LIMIT 1'
        try:
            db.query('START TRANSACTION; '+statement+'; ROLLBACK;')
        except subprocess.CalledProcessError as exc:
            assert f'ERROR {expected} '.encode() in exc.stderr, name
            rejected[name]=expected
        else:
            raise AssertionError(f'{name} should have failed')
    return {'innodbTables':int(table),'largeIdAndPrice':high.split('\t'),'negativeProbes':rejected}


def measure(instance, query, reps=10):
    assert query.startswith('SELECT ')
    assert 1 <= reps <= 50
    rows = instance.query(query)
    reads_query = "SHOW GLOBAL STATUS WHERE Variable_name IN ('Innodb_buffer_pool_reads','Innodb_buffer_pool_read_requests')"
    before = dict(line.split('\t') for line in instance.query(reads_query).splitlines())
    batches = ['SET @t=NOW(6); '+query+'; SELECT CONCAT("MEAS:",TIMESTAMPDIFF(MICROSECOND,@t,NOW(6)));']*reps
    sample = instance.query('\n'.join(batches))
    after = dict(line.split('\t') for line in instance.query(reads_query).splitlines())
    times = [int(x[5:])/1000 for x in sample.splitlines() if x.startswith('MEAS:')]
    assert len(times)==reps
    return {'samplesMs':times,'medianMs':statistics.median(times),
            'digest':hashlib.sha256(rows.encode()).hexdigest(),
            'bufferCounters':{k:int(value)-int(before[k]) for k,value in after.items()},
            'plan':instance.query('EXPLAIN FORMAT=JSON '+query),
            'actualPlan':instance.query('EXPLAIN ANALYZE '+query)}


def shape(store, order='created_at DESC,id DESC', extra='', limit='21'):
    return f'SELECT id,name,price,currency FROM products WHERE tenant_id={(store-1)//5+1} AND store_id={store} AND active=1 {extra} ORDER BY {order} LIMIT {limit}'


def matrix(db):
    cases = {}
    q = {f'browse_{s}':shape(s) for s in (1, 50, 175)}
    q.update(price=shape(1,'price,id',"AND currency='USD' AND price BETWEEN 10 AND 150"),
             category_price=shape(1,'price,id',"AND category_id=1 AND currency='USD' AND price BETWEEN 10 AND 150"),
             prefix_tenant='SELECT COUNT(*) FROM products WHERE tenant_id=1',
             prefix_store='SELECT COUNT(*) FROM products WHERE store_id=1')
    boundary = db.query(shape(1,'created_at DESC,id DESC',limit='1 OFFSET 999')).strip()
    # Boundary timestamp is fetched explicitly because it is absent from the public card.
    identifier = int(boundary.split('\t')[0])
    ts = db.query(f"SELECT DATE_FORMAT(created_at,'%Y-%m-%d %H:%i:%s.%f') FROM products WHERE id={identifier}").strip()
    q['availability']='SELECT p.id,p.name,p.price,p.currency FROM products p JOIN inventory i ON i.tenant_id=p.tenant_id AND i.store_id=p.store_id AND i.product_id=p.id WHERE p.tenant_id=1 AND p.store_id=1 AND p.active=1 AND p.currency="USD" AND p.price BETWEEN 10 AND 150 AND i.quantity_on_hand-i.reserved_quantity>0 ORDER BY p.price,p.id LIMIT 21'
    q.update(offset=shape(1,limit='20 OFFSET 1000'),
             keyset=shape(1,extra=f"AND (created_at<'{ts}' OR (created_at='{ts}' AND id<{identifier}))",limit='20'))
    stages = [
        ('baseline',None,list(q)),
        ('newest','bench_newest ON products(tenant_id,store_id,active,created_at DESC,id DESC)',
         [name for name in q if name not in ('price','category_price','availability')]),
        ('price','bench_price ON products(tenant_id,store_id,active,currency,price,id)',['price','availability']),
        ('category','bench_category ON products(tenant_id,store_id,category_id,active,currency,price,id)',['category_price']),
    ]
    for label,index,names in stages:
        if index:
            db.query('CREATE INDEX '+index)
        cases[label]={name:measure(db,q[name]) for name in names}
        if index:
            for name in names:
                assert cases[label][name]['digest']==cases['baseline'][name]['digest'], name
            db.query('DROP INDEX '+index.split()[0]+' ON products')
    for rows in (cases['baseline'],cases['newest']):
        assert rows['offset']['digest']==rows['keyset']['digest']
    cases['coldInnoDB']=cold_comparison(db,cases['baseline'])
    cases['writeMaintenance']=write_cost(db)
    return cases


def cold_comparison(db,baseline):
    cold={}
    counter="SHOW GLOBAL STATUS WHERE Variable_name IN ('Innodb_buffer_pool_reads','Innodb_buffer_pool_read_requests')"
    for store in (1,175):
        db.cold_restart()
        before=dict(line.split('\t') for line in db.query(counter).splitlines())
        start=time.perf_counter()
        result=db.query(shape(store))
        elapsed=(time.perf_counter()-start)*1000
        after=dict(line.split('\t') for line in db.query(counter).splitlines())
        assert hashlib.sha256(result.encode()).hexdigest()==baseline[f'browse_{store}']['digest']
        cold[str(store)]={'firstClientQueryMs':elapsed,'bufferCounters':{k:int(v)-int(before[k]) for k,v in after.items()},
                          'description':'InnoDB buffer pool restarted; OS page cache uncontrolled; includes client launch'}
    return cold

def write_cost(db):
    data={}
    for variant,index in [('physically_absent',None),
                          ('physically_present','bench_price ON products(tenant_id,store_id,active,currency,price,id)')]:
        begin=time.perf_counter()
        if index:
            db.query('CREATE INDEX '+index)
        build=time.perf_counter()-begin if index else None
        workload={
          'indexedPrice':(
              'UPDATE products SET price=price+0.01,updated_at=updated_at WHERE id BETWEEN 1 AND 1000',
              'UPDATE products SET price=price-0.01,updated_at=updated_at WHERE id BETWEEN 1 AND 1000'),
          'metadata':(
              "UPDATE products SET description=CONCAT(description,' x'),updated_at=updated_at WHERE id BETWEEN 1 AND 1000",
              'UPDATE products SET description=LEFT(description,CHAR_LENGTH(description)-2),updated_at=updated_at WHERE id BETWEEN 1 AND 1000'),
          'batchInsert':(
              "INSERT INTO products(id,tenant_id,store_id,category_id,sku,name,description,price,currency,active,created_at,updated_at) "
              "SELECT id+1000000,tenant_id,store_id,category_id,CONCAT('W-',sku),name,description,price,currency,active,created_at,updated_at "
              "FROM products WHERE id BETWEEN 1 AND 1000 ORDER BY id",
              "DELETE FROM products WHERE id BETWEEN 1000001 AND 1001000 AND sku LIKE 'W-BENCH-%'"),
        }
        data[variant]={'buildSeconds':build,'workloads':{}}
        for name,(change,restore) in workload.items():
            commands=[]
            for _ in range(10):
                commands.append(f"SET @t=NOW(6); START TRANSACTION; {change}; COMMIT; SELECT CONCAT('MEAS:',TIMESTAMPDIFF(MICROSECOND,@t,NOW(6)));")
                commands.append(restore+';')
            script='\n'.join(commands)
            values=[int(x[5:])/1000 for x in db.query(script,timeout=600).splitlines() if x.startswith('MEAS:')]
            assert len(values)==10
            data[variant]['workloads'][name]={'samplesMs':values,'medianMs':statistics.median(values),'rowsPerTransaction':1000}
        if index:
            db.query('DROP INDEX bench_price ON products')
    return data


def mapping(path):
    target=path/'search-mapping.json'
    # Import the existing mapping without constructing a live API or connecting.
    code="import {indexDefinition} from './apps/api/src/search/index.js'; console.log(JSON.stringify(indexDefinition))"
    target.write_bytes(command(['node','--input-type=module','-e',code]))
    return target


def cross_engine(db,path,config):
    db.query("""INSERT INTO products (id,tenant_id,store_id,sku,name,price,currency,active,created_at)
      VALUES (9007199254740993,1,1,'P9-HIGH-A','bigidprobe',99999999999.99,'USD',1,'2026-02-01 00:00:00.000'),
      (9223372036854775809,1,1,'P9-HIGH-B','bigidprobe',99999999999.99,'USD',1,'2026-02-01 00:00:00.000')""")
    engine=Search(config,f'matjari-bench-{path.name}-bigid')
    try:
        engine.create(mapping(path))
        indexed=engine.seed(db,high=True)
        raw=engine.matching('bigidprobe')['hits']['hits']
        assert indexed['rows']==2 and {row['_id'].split(':')[-1] for row in raw}=={'9007199254740993','9223372036854775809'}
        # Give the private API the actual Elasticsearch candidates and sort data.
        # The rank order is changed deliberately here to share the SQL fixture expectation.
        hits=sorted(({**row['_source'],'sort':[*row['sort'],0]} for row in raw),
                    key=lambda hit:hit['productId'].zfill(20),reverse=True)
        for node_hit in hits:
            assert node_hit['price']=='99999999999.99'
        evidence=path/'es-high-hits.json'
        evidence.write_text(json.dumps(hits,indent=2)+'\n')
        docker('exec',db.name,'mkdir','-p','/opt/p9-api')
        docker('cp',str(ROOT/'apps/api/src'),f'{db.name}:/opt/p9-api/src',timeout=90)
        docker('cp',str(ROOT/'apps/api/package.json'),f'{db.name}:/opt/p9-api/package.json')
        docker('cp',str(ROOT/'apps/api/node_modules'),f'{db.name}:/opt/p9-api/node_modules',timeout=180)
        node=command(['which','node']).decode().strip()
        docker('cp',str(Path(node).resolve()),f'{db.name}:/opt/p9-node',timeout=120)
        docker('cp',str(Path(__file__).with_name('bigint.mjs')),f'{db.name}:/opt/p9-api/bigint.mjs')
        docker('cp',str(evidence),f'{db.name}:/opt/p9-es-high-hits.json')
        api=json.loads(docker('exec',db.name,'/opt/p9-node','/opt/p9-api/bigint.mjs',timeout=60))
        return {'index':engine.index,'realElasticsearch':indexed,'api':api,
                'note':'Network-disabled API hydrates captured Elasticsearch candidates through real MySQL'}
    finally:
        engine.close()


def search_matrix(db,path,config):
    engine=Search(config,f'matjari-bench-{path.name}-search')
    try:
        engine.create(mapping(path))
        load=engine.seed(db)
        results={}
        for term in ('commonprobe','Coffee','قهوة','Headphons'):
            escaped=term.replace("'", "''")
            pattern=f"AND (name LIKE '%{escaped}%' OR description LIKE '%{escaped}%')"
            sql=shape(1,extra=pattern,limit='20')
            literal=measure(db,sql)
            elastic=[]
            mysql_client=[]
            js="import { searchQuery } from './apps/api/src/search/index.js'; console.log(JSON.stringify(searchQuery(process.argv[1], {tenantId:'1',storeId:'1'})));"
            ranked_query=json.loads(command(['node','--input-type=module','-e',js,term]))
            for _ in range(11):
                mysql_begin=time.perf_counter()
                db.query(sql)
                mysql_client.append(1000*(time.perf_counter()-mysql_begin))
                begin=time.perf_counter()
                response=engine.matching(term,query=ranked_query)
                choose=[int(row['_source']['productId']) for row in response['hits']['hits']]
                during=time.perf_counter()
                if choose:
                    keys=','.join(map(str,choose))
                    live=db.query(f"""SELECT CAST(p.id AS CHAR), CAST(p.price AS CHAR), p.currency,
                      CASE WHEN i.product_id IS NULL THEN 'UNKNOWN' WHEN i.quantity_on_hand>i.reserved_quantity
                      THEN 'IN_STOCK' ELSE 'OUT_OF_STOCK' END
                      FROM products p JOIN stores s ON s.tenant_id=p.tenant_id AND s.id=p.store_id
                      JOIN tenants t ON t.id=s.tenant_id LEFT JOIN inventory i ON i.tenant_id=p.tenant_id
                      AND i.store_id=p.store_id AND i.product_id=p.id WHERE p.tenant_id=1 AND p.store_id=1
                      AND p.active=1 AND s.status='active' AND t.status='active' AND p.search_revision=0 AND p.id IN ({keys})""")
                    assert {int(row.split('\t')[0]) for row in live.splitlines()}==set(choose)
                elastic.append({'ms':1000*(time.perf_counter()-begin),'elasticsearchMs':response['took'],
                               'candidateMs':1000*(during-begin),'orderedIds':choose})
            results[term]={'literal':literal,'literalClientSamplesMs':mysql_client[1:],'ranked':elastic[1:],
                           'equivalentOrderedPage': [int(row.split('\t')[0]) for row in db.query(sql).splitlines()]==elastic[-1]['orderedIds']}
        return {'index':engine.index,'bulk':load,'queries':results,
                'stats':engine.request('/'+engine.index+'/_stats/docs,store')}
    finally:
        engine.close()


def nonempty_filters(db):
    where="p.tenant_id=1 AND p.store_id=1 AND p.active=1 AND p.currency='EUR' AND p.price BETWEEN 10 AND 150"
    columns="SELECT p.id,p.name,p.price,p.currency FROM products p "
    join="LEFT JOIN inventory i ON i.tenant_id=p.tenant_id AND i.store_id=p.store_id AND i.product_id=p.id "
    variants = {
      'price':('', '', 'bench_price', 'tenant_id,store_id,active,currency,price,id'),
      'category_price':('', ' AND p.category_id=1', 'bench_category', 'tenant_id,store_id,category_id,active,currency,price,id'),
      'in_stock':(join,' AND i.quantity_on_hand>i.reserved_quantity','bench_price','tenant_id,store_id,active,currency,price,id'),
      'out_of_stock':(join,' AND i.product_id IS NOT NULL AND i.quantity_on_hand=i.reserved_quantity','bench_price','tenant_id,store_id,active,currency,price,id'),
      'unknown':(join,' AND i.product_id IS NULL','bench_price','tenant_id,store_id,active,currency,price,id'),
    }
    result={}
    for label,(relation,extra,index,keys) in variants.items():
        clause=f' WHERE {where}{extra}'
        query=columns+relation+clause+' ORDER BY p.price,p.id LIMIT 21'
        matches=int(db.query('SELECT COUNT(*) FROM products p '+relation+clause).strip())
        assert matches>0
        before=measure(db,query)
        db.query(f'CREATE INDEX {index} ON products({keys})')
        try:
            after=measure(db,query)
        finally:
            db.query(f'DROP INDEX {index} ON products')
        assert before['digest']==after['digest']
        result[label]={'matchingRows':matches,'sql':query,'baseline':before,'candidate':after}
    return result


def literal_control(db,path,config):
    engine=Search(config,f'matjari-bench-{path.name}-search')
    try:
        filters=[{'term':{'tenantId':'1'}},{'term':{'storeId':'1'}},{'term':{'deleted':False}},{'term':{'name':'commonprobe'}}]
        predicate="tenant_id=1 AND store_id=1 AND active=1 AND (name LIKE '%commonprobe%' OR description LIKE '%commonprobe%')"
        count=int(db.query('SELECT COUNT(*) FROM products WHERE '+predicate).strip())
        expected=db.query('SELECT id FROM products WHERE '+predicate+' ORDER BY id LIMIT 20').splitlines()
        assert count>20 and len(expected)==20
        mysql_ms=[]
        elastic_ms=[]
        es_took=[]
        for _ in range(11):
            start=time.perf_counter()
            assert db.query('SELECT id FROM products WHERE '+predicate+' ORDER BY id LIMIT 20').splitlines()==expected
            mysql_ms.append(1000*(time.perf_counter()-start))
            start=time.perf_counter()
            found=engine.request('/'+engine.alias+'/_search','POST',{'size':20,'track_total_hits':True,
                'query':{'bool':{'filter':filters}},'sort':['productSort']})
            ids=[a['_source']['productId'] for a in found['hits']['hits']]
            assert ids==expected and found['hits']['total']=={'value':count,'relation':'eq'}
            loaded=db.query('SELECT id FROM products WHERE '+predicate+' AND search_revision=0 AND id IN ('+','.join(ids)+') ORDER BY id').splitlines()
            assert ids==loaded
            elastic_ms.append(1000*(time.perf_counter()-start))
            es_took.append(found['took'])
        return {'matches':count,'orderedPage':expected,'mysqlClientMs':mysql_ms[1:],
                'elasticsearchPlusMySqlClientMs':elastic_ms[1:],'elasticsearchTookMs':es_took[1:],
                'note':'Fixed literal token control with equivalent ordered SQL and Elasticsearch candidate pages and live MySQL hydration'}
    finally:
        engine.close()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory',type=Path)
    parser.add_argument('--gate-only',action='store_true')
    parser.add_argument('--resume-final',action='store_true')
    parser.add_argument('--followup',action='store_true')
    parser.add_argument('--corrected-fixtures',action='store_true')
    parser.add_argument('--search-config',type=Path,default=Path.home()/'matjari-search.V51dqtVN')
    args=parser.parse_args()
    path=args.directory.resolve()
    assert str(path).startswith('/mnt/d/') and re.fullmatch(r'[a-z0-9-]{4,40}',path.name)
    if not (args.resume_final or args.followup or args.corrected_fixtures):
        path.mkdir()
    report={'version':IMAGE,'imageDigest':docker('image','inspect','--format','{{index .RepoDigests 0}}',IMAGE).decode().strip(),
            'stages':{}}
    def checkpoint():
        (path/'evidence.json').write_text(json.dumps(report,indent=2)+'\n')
    if args.corrected_fixtures:
        report=json.loads((path/'evidence.json').read_text())
        tier=report['stages']['100000']
        assert tier['insert']['digests']==tier['load']['digests']
        db=Instance(path.name,100_000,'insert')
        assert tier['insert']['container']==db.name
        db.resume()
        try:
            assert digests(db)==tier['insert']['digests']
            if 'verifiedFilterPairs' not in tier:
                tier['verifiedFilterPairs']=nonempty_filters(db)
                checkpoint()
            if 'literalControl' not in tier:
                tier['literalControl']=literal_control(db,path,args.search_config)
                checkpoint()
        finally:
            db.stop()
        return
    if args.followup:
        report=json.loads((path/'evidence.json').read_text())
        tier=report['stages']['100000']
        assert tier['load']['digests']==tier['insert']['digests']
        db=Instance(path.name,100_000,'insert')
        assert tier['insert']['container']==db.name
        db.resume()
        try:
            assert digests(db)==tier['insert']['digests']
            tier['supplemental']={}
            query='SELECT p.id,p.name,p.price,p.currency FROM products p JOIN inventory i ON i.tenant_id=p.tenant_id AND i.store_id=p.store_id AND i.product_id=p.id WHERE p.tenant_id=1 AND p.store_id=1 AND p.active=1 AND p.currency="USD" AND p.price BETWEEN 10 AND 150 AND i.quantity_on_hand-i.reserved_quantity>0 ORDER BY p.price,p.id LIMIT 21'
            before=measure(db,query)
            db.query('CREATE INDEX bench_price ON products(tenant_id,store_id,active,currency,price,id)')
            try:
                after=measure(db,query)
                assert after['digest']==before['digest']
            finally:
                db.query('DROP INDEX bench_price ON products')
            tier['supplemental']['availability']={'baseline':before,'candidate':after}
            checkpoint()
            tier['supplemental']['writeMaintenance']=write_cost(db)
            checkpoint()
            tier['supplemental']['coldInnoDB']=cold_comparison(db,tier['queryMatrix']['baseline'])
            assert digests(db)==tier['insert']['digests']
            checkpoint()
        finally:
            db.stop()
        return
    if args.resume_final:
        report=json.loads((path/'evidence.json').read_text())
        assert report['stages']['10000']['crossEngineGate']['api']
    for count in ((100_000,) if args.resume_final else (10_000,100_000)):
        directory=path/str(count)
        manifest=generate(directory,count)
        if count==10_000:
            assert manifest==generate(path/'repro-10000',count)
        for table in COLUMNS:
            insert_artifact(directory,table)
        schema=migrations(directory)
        tier=report['stages'][str(count)]={'fixture':manifest}
        before=None
        for method in ('load','insert'):
            db=Instance(path.name,count,method)
            tier[method] = {'container':db.name,'status':'starting'}
            checkpoint()
            try:
                db.start()
            except BaseException as exc:
                tier[method]['status']='startup_failed'
                tier[method]['error']=str(exc)
                checkpoint()
                raise
            try:
                with schema.open('rb') as source:
                    db.query(source=source)
                timing=seed(db,directory,manifest,method)
                digest=digests(db)
                tier[method]={'container':db.name,'status':'loaded','load':timing,'digests':digest,
                              'storage':db.query("SELECT TABLE_NAME, DATA_LENGTH, INDEX_LENGTH FROM information_schema.tables WHERE table_schema=DATABASE() ORDER BY TABLE_NAME")}
                tier[method]['environment']=db.query("SELECT VERSION(),@@sql_mode,@@innodb_buffer_pool_size,@@innodb_flush_log_at_trx_commit,@@log_bin,@@transaction_isolation,@@innodb_buffer_pool_dump_at_shutdown,@@innodb_buffer_pool_load_at_startup")
                checkpoint()
                if before is None:
                    before=digest
                else:
                    assert before==digest
                    if count==10_000:
                        tier['sqlGate']=gate(db)
                        checkpoint()
                        tier['crossEngineGate']=cross_engine(db,path,args.search_config)
                    else:
                        tier['queryMatrix']=matrix(db)
                        checkpoint()
                        tier['searchMatrix']=search_matrix(db,path,args.search_config)
                checkpoint()
            finally:
                db.stop()
        print(f'{count} product stage completed',flush=True)
        if count==10_000 and args.gate_only:
            break
    print(path/'evidence.json',flush=True)


if __name__=='__main__':
    main()
