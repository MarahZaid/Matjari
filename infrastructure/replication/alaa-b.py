"""Run from Alaa's normal WSL shell. No default MySQL endpoint."""
import os
import re
import shutil
import subprocess as sp
import sys
import time
from pathlib import Path
from uuid import UUID

BASE = '/var/lib/matjari-t08'
SOCK = BASE + '/run/server.sock'
DB = 'matjari_shared'
ARCHIVE = Path('/home/alaa/matjari-backups/matjari-post-load-pre-merge-20261228-195457.sql.gz')
DIGEST = 'cec5edf471079fc61f1fdf9d5cc872bd194e9a9daf38d0a8fe78dab7a5ee452d'
SOURCE = '3126e6b2-d46b-11f1-a74e-00155df7b1f1'
G = 2**30
MYSQL = ['sudo', '/usr/bin/env', '-i', 'HOME=/nonexistent', '/usr/bin/mysql',
         '--no-defaults', '--protocol=SOCKET', '--socket='+SOCK, '-uroot',
         '--skip-reconnect', '--binary-mode', '--local-infile=0',
         '--max-allowed-packet=128M', '-NB']
PS = ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command']


def require(ok, msg):
    if not ok:
        raise SystemExit(msg)


def output(*args, timeout=30):
    return sp.check_output(args, text=True, timeout=timeout).strip()


def capacity(minimum):
    c = int(output(*PS, "([IO.DriveInfo]::new('C')).AvailableFreeSpace", timeout=10))
    w = shutil.disk_usage('/var/lib').free
    print(f'C free {c/G:.1f} GiB   WSL free {w/G:.1f} GiB', flush=True)
    require(min(c, w) >= minimum*G, 'Storage threshold reached')


def snapshot_size():
    require(ARCHIVE.is_file() and not ARCHIVE.is_symlink(), 'Missing or unsafe snapshot')
    size = ARCHIVE.stat().st_size
    require(size > 0, 'Empty snapshot')
    print(f'{ARCHIVE}  {size} bytes')
    return str(size)


def check():
    require(os.getenv('WSL_DISTRO_NAME') == 'Ubuntu-24.04' and
            output('hostname').lower() == 'alaadere', 'Wrong WSL host')
    require(not output('ss', '-Hltn', 'sport = :13381'), 'WSL port busy')
    output(*PS, """
$ErrorActionPreference='Stop'
if(Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq 13381){exit 1}
$l=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,13381)
$l.ExclusiveAddressUse=$true
try{$l.Start()}finally{$l.Stop()}
""")
    mem = int(re.search(r'MemAvailable:\s+(\d+)', Path('/proc/meminfo').read_text())[1])
    require(mem >= 8*1024**2, 'Need 8 GiB available RAM')
    capacity(100)
    snapshot_size()
    print('Windows loopback bind and WSL listener checks passed')


def sql(query):
    return output(*MYSQL, '-e', query, timeout=None)


def identity():
    row = sql(f"""SELECT @@server_uuid,
        @@server_id=8201 AND @@version LIKE '8.0.46%' AND @@skip_networking
        AND @@socket='{SOCK}' AND @@datadir='{BASE}/data/'
        AND @@log_bin_basename='{BASE}/bin/primary' AND @@log_bin
        AND @@gtid_mode='ON' AND @@enforce_gtid_consistency='ON'
        AND @@binlog_format='ROW' AND @@binlog_row_image='FULL'
        AND @@event_scheduler='DISABLED' AND @@session.sql_log_bin
        AND @@global.gtid_purged='' AND CURRENT_USER()='root@localhost'""")
    uid, ok = row.split('\t')
    require(ok == '1', 'Wrong target or GTID settings')
    return str(UUID(uid))


def fresh():
    require(sql("""SELECT COUNT(*) FROM information_schema.schemata
        WHERE schema_name NOT IN ('mysql','sys','information_schema','performance_schema')""") == '0',
            'Nonempty target')


def baseline(uid):
    require(identity() == uid, 'Identity changed')
    executed = sql('SELECT @@global.gtid_executed')
    require(re.fullmatch(uid+r':1(?:-[1-9]\d*)?', executed), 'Unexpected GTID history')
    print(uid, executed, sql('SHOW MASTER STATUS'), sep='\n')
    return executed


def bootstrap():
    uid = identity()
    require(uid != SOURCE, 'Mixed UUID rejected')
    fresh()
    require(sql("SELECT @@global.gtid_executed=''") == '1', 'Not fresh')
    sql("ALTER USER 'root'@'localhost' IDENTIFIED WITH auth_socket; SET GLOBAL super_read_only=ON")
    baseline(uid)


def restore():
    check()
    uid = str(UUID(input('Batch A UUID: ')))
    require(uid != SOURCE, 'Wrong identity or path')
    require(input('Alaa approves B and owner authorizes this reviewed post-load SQL for local restore [APPROVE B]: ')
            == 'APPROVE B', 'No approval')
    length = snapshot_size()
    require(input('Exact bytes recorded at preflight: ').strip() == length, 'Size mismatch')
    sp.run([sys.executable, Path(__file__).with_name('check-seed.py'), ARCHIVE,
            DIGEST, '--bytes', length], check=True)
    sp.run(['gzip', '-t', '--', ARCHIVE], check=True)
    capacity(100)
    sp.run(['sudo', '-v'], check=True)
    before = baseline(uid)
    require(before == uid+':1', 'Expected only the bootstrap transaction')
    fresh()
    require(sql("SELECT @@super_read_only,plugin FROM mysql.user WHERE user='root' AND host='localhost'")
            == '1\tauth_socket', 'Bootstrap incomplete')
    # Guard the actual import connection before changing read-only state.
    guard = f"""SET @q=IF(@@server_uuid='{uid}' AND @@server_id=8201 AND
      @@datadir='{BASE}/data/' AND @@skip_networking AND @@super_read_only
      AND @@global.gtid_executed='{before}' AND @@session.sql_log_bin,
      'SELECT 1','INVALID TARGET'); PREPARE s FROM @q; EXECUTE s; DEALLOCATE PREPARE s;
      SET GLOBAL read_only=OFF;"""
    with sp.Popen(['bash', '-ec', 'printf "%s\\n" "$1"; exec gzip -dc -- "$2"',
                   'stream', guard, ARCHIVE], stdout=sp.PIPE) as gz:
        try:
            with sp.Popen(MYSQL, stdin=gz.stdout,
                          stdout=sp.DEVNULL) as client:
                gz.stdout.close()
                try:
                    while client.poll() is None:
                        capacity(35)
                        time.sleep(5)
                    require(client.returncode == 0 and gz.wait() == 0, 'Import failed')
                except BaseException:
                    client.terminate()
                    raise
        finally:
            if gz.poll() is None:
                gz.terminate()
            if identity() == uid:
                sql('SET GLOBAL super_read_only=ON')
    require(baseline(uid) != before, 'Missing import GTIDs')
    validate(uid)


def validate(uid):
    baseline(uid)
    require(sql("SELECT @@super_read_only,@@foreign_key_checks") == '1\t1', 'Not sealed')
    require(sql("""SELECT schema_name FROM information_schema.schemata
        WHERE schema_name NOT IN ('mysql','sys','information_schema','performance_schema')""")
            == DB, 'Schema mismatch')
    require(sql(f"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='{DB}' AND table_type='BASE TABLE' AND engine<>'InnoDB'") == '0', 'Unexpected engine')
    tables = sql(f"""SELECT table_name FROM information_schema.tables
        WHERE table_schema='{DB}' AND table_type='BASE TABLE' ORDER BY table_name""").splitlines()
    require({'products','stores','tenants'}.issubset(tables), 'Missing core tables')
    for table in tables:
        require(re.fullmatch(r'\w+', table), 'Unexpected table name')
        name = f'{DB}.`{table}`'
        print(table, sql(f'SELECT COUNT(*) FROM {name}'), flush=True)
        print(sql(f'SHOW CREATE TABLE {name}'))
    keys = sql(f"""SELECT table_name,constraint_name,column_name,referenced_table_schema,
        referenced_table_name,referenced_column_name FROM information_schema.key_column_usage
        WHERE table_schema='{DB}' AND referenced_table_name IS NOT NULL
        ORDER BY table_name,constraint_name,ordinal_position""")
    groups = {}
    for row in keys.splitlines():
        t, k, c, db, p, r = row.split('\t')
        require(db == DB and all(re.fullmatch(r'\w+', x) for x in (t,c,p,r)), 'Unexpected FK')
        groups.setdefault((t,k,p), []).append((c,r))
    for (t,k,p), cols in groups.items():
        nonnull = ' AND '.join(f'a.`{c}` IS NOT NULL' for c,_ in cols)
        join = ' AND '.join(f'a.`{c}`=b.`{r}`' for c,r in cols)
        require(not sql(f"""SELECT 1 FROM {DB}.`{t}` a WHERE {nonnull} AND NOT EXISTS
            (SELECT 1 FROM {DB}.`{p}` b WHERE {join}) LIMIT 1"""), f'Orphan in {t}.{k}')
    require(groups, 'No foreign keys')
    print('Foreign keys checked:', len(groups))
    print(sql(f"""SELECT table_name,table_type,engine FROM information_schema.tables WHERE table_schema='{DB}';
        SHOW TRIGGERS FROM {DB}; SHOW EVENTS FROM {DB};
        SELECT routine_name,routine_type FROM information_schema.routines WHERE routine_schema='{DB}';
        SHOW BINARY LOGS"""))
    baseline(uid)
    print('Compare privately with approved snapshot manifest before acceptance.')


if __name__ == '__main__':
    {'check': check, 'bootstrap': bootstrap, 'restore': restore,
     'validate': lambda: validate(str(UUID(input('Batch A UUID: '))))}[sys.argv[1]]()
