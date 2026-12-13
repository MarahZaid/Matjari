"""Restore a verified dump into a new socket-only MySQL 8.0.46 container."""
import argparse
import hashlib
import json
import re
import secrets
import shutil
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DOCKER = ['docker', '--host', 'unix:///var/run/docker.sock']
DATABASE = 'matjari_shared'
IMAGE = 'mysql:8.0.46'
SOCKET = '/var/run/mysqld/mysqld.sock'
EXPECTED = set('audit_logs cart_items carts categories customer_addresses customers events inventory inventory_movements order_items orders payments products store_categories store_media stores tenant_memberships tenants users'.split())
EMPTY = 'products categories inventory inventory_movements cart_items order_items'.split()
LABEL = 'org.matjari.scope=p132-disposable-restore'


class Rehearsal:
    def __init__(self, path, evidence):
        self.dump = path
        self.evidence = evidence
        self.name = 'matjari-p132-' + secrets.token_hex(5)
        self.volume = self.name + '-data'
        self.record = {'container': self.name, 'volume': self.volume, 'stages': {}}

    def save(self, stage, result):
        self.record['stages'][stage] = result
        temporary = self.evidence.with_suffix('.staging')
        temporary.write_text(json.dumps(self.record, indent=2) + '\n')
        temporary.replace(self.evidence)
        print(stage, flush=True)

    def docker(self, *args, data=None, timeout=180):
        p = subprocess.run([*DOCKER,*args], input=data, capture_output=True, timeout=timeout)
        if p.returncode:
            # SQL diagnostics can contain restored row values or hashes.
            raise RuntimeError(f'Docker {args[0]} failed ({p.returncode}). SQL stderr withheld.')
        return p.stdout

    def sql(self, statement, timeout=180):
        return self.docker('exec','-i',self.name,'mysql','--no-defaults','--user=root','--protocol=SOCKET',
                           '--socket='+SOCKET,'--database='+DATABASE,'--default-character-set=utf8mb4',
                           '--batch','--skip-column-names',data=statement,timeout=timeout)

    def query(self, statement):
        return self.sql(statement.encode()).decode().splitlines()

    def validate_dump(self, dump):
        if len(dump) != 22007702 or hashlib.sha256(dump).hexdigest() != '241d9a26788eaf5c7d6f0b399976d12ebf42edcb057c0c37236bc00c7d3b9de8':
            raise RuntimeError('Unexpected backup size or SHA-256')
        if not re.search(rb'(?m)^-- Dump completed on [0-9 :\-]+\r?\n?\Z', dump):
            raise RuntimeError('Missing final mysqldump completion marker')
        tables = {name.decode() for name in re.findall(rb'(?m)^CREATE TABLE `([a-z_]+)`', dump)}
        if tables != EXPECTED:
            raise RuntimeError('Unexpected backup table set')
        executable = re.sub(rb'/\*!\d+\s*', b'', dump)
        if re.search(rb'(?mi)^\s*(?:USE\s|(?:CREATE|DROP)\s+(?:DATABASE|SCHEMA)\s|SOURCE\s|LOAD\s+DATA\s|\\[!.])', executable):
            raise RuntimeError('Unexpected database selection or external file directive')
        self.save('backup', {'bytes':len(dump),'sha256':hashlib.sha256(dump).hexdigest(),
                             'tables':sorted(tables),'completed':True,'selectionDirectives':0})

    def verify(self):
        owner = self.docker('inspect','--format','{{index .Config.Labels "org.matjari.scope"}} {{.HostConfig.NetworkMode}} {{range .Mounts}}{{if eq .Destination "/var/lib/mysql"}}{{.Name}}{{end}}{{end}} {{.Image}}',self.name).decode().strip()
        if owner != f'p132-disposable-restore none {self.volume} {self.image_id}':
            raise RuntimeError('Container ownership check failed')
        rows = self.query('SELECT DATABASE(),@@hostname,VERSION(),@@skip_networking,@@foreign_key_checks,@@transaction_isolation')
        if rows != [f'{DATABASE}\t{self.name}\t8.0.46\t1\t1\tREPEATABLE-READ']:
            raise RuntimeError('Rehearsal identity/version check failed')
        return rows[0].split('\t')

    def snapshot(self, tables):
        result = {}
        for table, columns in tables.items():
            cols = ','.join('`'+column+'`' for column in columns)
            primary = self.query(f"SELECT COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='{table}' AND INDEX_NAME='PRIMARY' ORDER BY SEQ_IN_INDEX")
            ordering = ','.join('`'+column+'`' for column in primary) or cols
            rows = self.sql(f'SELECT {cols} FROM `{table}` ORDER BY {ordering}'.encode())
            count = int(self.query(f'SELECT COUNT(*) FROM `{table}`')[0])
            # Private rows never leave memory as output or appear in the evidence.
            result[table] = {'count':count,'sha256':hashlib.sha256(rows).hexdigest()}
        return result

    def schema(self):
        result = {}
        for row in self.query("SELECT TABLE_NAME,ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() ORDER BY TABLE_NAME"):
            table,engine = row.split('\t')
            result[table] = {'engine':engine,'ddl':self.query(f'SHOW CREATE TABLE `{table}`')[0].split('\t',1)[1].replace(r'\n','\n')}
        return result

    def integrity(self):
        names = self.query("SELECT DISTINCT TABLE_NAME,CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY 1,2")
        counts = {}
        for pair in names:
            table,key = pair.split('\t')
            cols = [line.split('\t') for line in self.query(
                f"SELECT COLUMN_NAME,REFERENCED_TABLE_SCHEMA,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='{table}' AND CONSTRAINT_NAME='{key}' ORDER BY ORDINAL_POSITION")]
            if any(scope != DATABASE for _,scope,_,_ in cols):
                raise RuntimeError('Cross-schema FK in restored database')
            parent = cols[0][2]
            condition = ' AND '.join(f'p.`{ref}`=c.`{col}`' for col,_,_,ref in cols)
            nonnull = ' AND '.join(f'c.`{col}` IS NOT NULL' for col,_,_,_ in cols)
            counts[f'{table}.{key}'] = int(self.query(f'SELECT COUNT(*) FROM `{table}` c LEFT JOIN `{parent}` p ON {condition} WHERE {nonnull} AND p.`{cols[0][3]}` IS NULL')[0])
        if any(counts.values()):
            raise RuntimeError('Restored database has FK orphans')
        return counts

    def migrate(self):
        checks = {
            '005': ('product_media', ['uq_product_media_scope_position','fk_product_media_product','ON DELETE CASCADE','chk_product_media_position','chk_product_media_type','chk_product_media_size','mediumblob']),
            '006': ('inventory_movements', ['`quantity_delta` bigint NOT NULL','chk_movements_nonzero']),
            '007': ('products', ['chk_products_sku_format','chk_products_active','uq_products_store_sku']),
            '008': ('inventory_adjustment_requests', ['varbinary(128)','binary(32)','PRIMARY KEY','fk_adjustment_requests_product','fk_adjustment_requests_actor','chk_adjustment_requests_key','chk_adjustment_requests_body','ix_adjustment_requests_product','ix_adjustment_requests_actor']),
            '009': ('product_search_outbox', ['uq_product_search_revision','ix_product_search_ready','ix_product_search_leases','ix_product_search_retention','chk_product_search_revision','chk_product_search_payload','chk_product_search_lease','chk_product_search_delivery']),
            '010': ('products', ['KEY `ix_products_store_active_newest` (`tenant_id`,`store_id`,`active`,`created_at` DESC,`id` DESC)']),
        }
        for number,(table,expected) in checks.items():
            self.verify()
            [path] = (ROOT/'database/migrations').glob(number+'_*')
            before = self.schema()
            absent = {'005','008','009'}
            if number in absent and table in before:
                raise RuntimeError('Unexpected existing migration object')
            if number in {'007','010'} and any(token in before[table]['ddl'] for token in expected[:1]):
                raise RuntimeError('Unexpected existing constraint or index')
            if number=='009' and 'search_revision' in before['products']['ddl']:
                raise RuntimeError('Unexpected existing search revision')
            if number=='010':
                keys = self.query("SELECT GROUP_CONCAT(CONCAT(COLUMN_NAME,':',COLLATION) ORDER BY SEQ_IN_INDEX) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='products' GROUP BY INDEX_NAME")
                if any(k.startswith('tenant_id:A,store_id:A,active:A,created_at:D,id:D') for k in keys):
                    raise RuntimeError('Equivalent newest key already exists')
            if number=='006' and '`quantity_delta` int NOT NULL' not in before[table]['ddl']:
                raise RuntimeError('Unexpected starting movement delta')
            if number=='007' and self.query("SELECT COUNT(*) FROM products WHERE sku IS NULL OR CHAR_LENGTH(sku) NOT BETWEEN 1 AND 80 OR REGEXP_LIKE(sku,'[^A-Z0-9_-]','c') OR active IS NULL OR active NOT IN(0,1)") != ['0']:
                raise RuntimeError('Existing rows violate product domain')
            self.save('applying',number)
            migration = path.read_bytes()
            self.sql(migration)
            after = self.schema()
            if any(token not in after[table]['ddl'] for token in expected):
                raise RuntimeError('Migration verification failed')
            if number=='009' and ('`search_revision` bigint unsigned NOT NULL DEFAULT' not in after['products']['ddl'] or 'FOREIGN KEY' in after[table]['ddl']):
                raise RuntimeError('Unexpected outbox schema')
            self.save(number,{'file':path.name,'sha256':hashlib.sha256(migration).hexdigest(),'verified':True})

    def smoke(self):
        password = secrets.token_hex(32)
        self.sql(("CREATE USER 'rehearsal'@'localhost' IDENTIFIED BY '"+password+"'; "
                  "GRANT SELECT, INSERT, UPDATE, DELETE ON matjari_shared.* TO 'rehearsal'@'localhost';").encode())
        self.docker('exec','-i',self.name,'sh','-c','umask 077; cat > /dev/shm/p132-key',data=password.encode())
        self.docker('exec',self.name,'mkdir','-p','/opt/p132')
        for src,dest in [
            (Path(shutil.which('node')).resolve(),'/opt/p132/node'),
            (ROOT/'apps/api/package.json','/opt/p132/package.json'),
            (ROOT/'apps/api/src','/opt/p132/src'),
            (ROOT/'apps/api/node_modules','/opt/p132/node_modules'),
            (ROOT/'database/experiments/rehearse-shared-products.mjs','/opt/p132/smoke.mjs'),
        ]:
            self.docker('cp',str(src),self.name+':'+dest)
        output = self.docker('exec',self.name,'/opt/p132/node','/opt/p132/smoke.mjs',timeout=90)
        self.save('smoke',json.loads(output))

    def run(self):
        self.evidence.touch(exist_ok=False)
        dump = self.dump.read_bytes()
        self.validate_dump(dump)
        self.image_id = self.docker('image','inspect','--format','{{.Id}}',IMAGE).decode().strip()
        self.record['image'] = self.docker('image','inspect','--format','{{index .RepoDigests 0}}',IMAGE).decode().strip()
        self.docker('volume','create','--label',LABEL,self.volume)
        self.docker('run','-d','--name',self.name,'--hostname',self.name,'--network','none','--label',LABEL,
                    '--memory','3g','--mount',f'type=volume,src={self.volume},dst=/var/lib/mysql',
                    '-e','MYSQL_ALLOW_EMPTY_PASSWORD=yes','-e','MYSQL_DATABASE='+DATABASE,IMAGE,
                    '--skip-networking','--mysqlx=OFF','--innodb-buffer-pool-size=512M','--skip-log-bin')
        try:
            for _ in range(300):
                if self.docker('exec',self.name,'cat','/proc/1/comm').strip()==b'mysqld':
                    try:
                        self.save('identity',self.verify())
                        break
                    except RuntimeError as error:
                        if 'Docker exec failed' not in str(error):
                            raise
                time.sleep(1)
            else:
                raise RuntimeError('Timed out awaiting isolated MySQL')
            if self.query('SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()') != ['0']:
                raise RuntimeError('Restore schema is not empty')
            self.sql(dump,timeout=240)
            del dump
            base = self.schema()
            if set(base)!=EXPECTED or any(table['engine']!='InnoDB' for table in base.values()):
                raise RuntimeError('Unexpected restored schema')
            columns = {table:self.query(f"SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='{table}' ORDER BY ORDINAL_POSITION") for table in sorted(base)}
            baseline = self.snapshot(columns)
            if any(baseline[t]['count'] for t in EMPTY):
                raise RuntimeError('Expected empty tables were populated')
            self.save('restored',{'schema':base,'data':baseline,'orphanCounts':self.integrity()})
            self.migrate()
            if baseline != self.snapshot(columns):
                raise RuntimeError('Existing row data changed after migrations')
            self.save('migrated',{'schema':self.schema(),'originalDataUnchanged':True,'orphanCounts':self.integrity()})
            self.smoke()
            if baseline != self.snapshot(columns):
                raise RuntimeError('Existing row data changed after smoke cleanup')
            self.save('verified',{'originalDataUnchangedAfterSmoke':True,'newTableCounts':{
                t:int(self.query(f'SELECT COUNT(*) FROM `{t}`')[0]) for t in
                ['product_media','inventory_adjustment_requests','product_search_outbox']}})
        except Exception as error:
            self.save('error',{'type':type(error).__name__,'message':str(error)})
            raise
        finally:
            self.docker('stop','--time','15',self.name,timeout=30)
            self.save('stopped',True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('backup',type=Path)
    parser.add_argument('evidence',type=Path)
    args = parser.parse_args()
    Rehearsal(args.backup,args.evidence).run()
