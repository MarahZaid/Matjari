#!/usr/bin/env python3
"""Alaa's isolated Batch E. Run as alaa in Ubuntu WSL only after approval."""
import contextlib, hashlib, json, os, secrets, signal, subprocess, sys, time
from pathlib import Path

SOURCE = '2dd61afe-0391-11f2-b226-00155d801291'
BASE = 10972
DB = 't08_batch_e'
TABLE = DB + '.markers'
SOCK = '/var/lib/matjari-t08/run/server.sock'
MYSQL = ['/usr/bin/mysql', '--no-defaults', '--protocol=SOCKET', '--socket='+SOCK,
         '-uroot', '--skip-reconnect', '--local-infile=0', '--connect-timeout=5', '-BNr']
ADMIN = ['sudo','-n','/usr/bin/env','-i','HOME=/nonexistent','PATH=/usr/bin:/bin']
IDENTITY = f"""@@server_uuid='{SOURCE}' AND @@server_id=8201 AND @@socket='{SOCK}'
 AND @@datadir='/var/lib/matjari-t08/data/' AND CURRENT_USER()='root@localhost'"""
SAFE = IDENTITY + """ AND @@read_only AND @@gtid_mode='ON' AND @@log_bin
 AND @@session.sql_log_bin AND @@binlog_format='ROW' AND @@event_scheduler='DISABLED'
 AND NOT EXISTS(SELECT 1 FROM mysql.user WHERE account_locked='N'
  AND NOT (Host='localhost' AND ((User='root' AND plugin='auth_socket') OR
  (User='t08_stream' AND ssl_type='SPECIFIED' AND Repl_slave_priv='Y'))))
 AND EXISTS(SELECT 1 FROM performance_schema.threads WHERE PROCESSLIST_USER='t08_stream'
  AND PROCESSLIST_COMMAND LIKE 'Binlog Dump%')"""
SIZES = [1] + [1]*20 + [100]*20 + [500]*20
LAST = BASE + 2 + len(SIZES)
END = LAST + 2
ABSENT = f"NOT EXISTS(SELECT 1 FROM information_schema.schemata WHERE schema_name='{DB}')"


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def boundary(n):
    return f'{SOURCE}:1-{n}'


def gtid(i):
    return f'{SOURCE}:{BASE+3+i}'


def receipt(tokens):
    return hashlib.sha256(''.join(f'{gtid(i)}:{v}:{SIZES[i]}\n'
                                  for i,v in enumerate(tokens)).encode()).hexdigest()


def check_rows(rows):
    tokens=[]
    for i,row in enumerate(rows):
        seq,token,count,lo,hi,bad = row.split('\t')
        require(i<len(SIZES) and (int(seq),int(count),int(lo),int(hi),int(bad))
                ==(i,SIZES[i],1,SIZES[i],0), 'Marker payload or range mismatch')
        tokens.append(token)
    require(len(set(tokens))==len(tokens)==len(SIZES), 'Missing or duplicate markers')
    return tokens


VERIFY = f"""SELECT seq,token,COUNT(*),MIN(item),MAX(item),
 SUM(payload<>UNHEX(REPEAT(SHA2(CONCAT(token,':',item),256),8)))
 FROM {TABLE} GROUP BY seq,token ORDER BY seq"""
COUNT = f"""(SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='{DB}')=1
 AND NOT EXISTS(SELECT 1 FROM information_schema.routines WHERE routine_schema='{DB}')
 AND NOT EXISTS(SELECT 1 FROM information_schema.events WHERE event_schema='{DB}')
 AND NOT EXISTS(SELECT 1 FROM information_schema.triggers WHERE trigger_schema='{DB}')"""


def sql(query):
    return subprocess.run(ADMIN+MYSQL, input=query+';\n', text=True, check=True,
                          stdout=subprocess.PIPE, timeout=12).stdout.strip()


def guarded(condition, statement):
    # The mysql batch client aborts on PREPARE failure. Guard and action use one connection.
    return f"""SET @e=IF(({condition}),'{statement.replace("'", "''")}','ABORT_BATCH_E');
    PREPARE e FROM @e; EXECUTE e; DEALLOCATE PREPARE e;"""


SEAL = guarded(IDENTITY,'SET GLOBAL super_read_only=ON')
# Independent root watchdog, pinned to this socket and UUID. Reseal on EOF or timeout.
WATCH = """import subprocess,select,sys,signal
for sig in (signal.SIGINT,signal.SIGHUP,signal.SIGTERM):
    signal.signal(sig,signal.SIG_IGN)
print('armed',flush=True)
if not select.select([sys.stdin],[],[],90)[0] or sys.stdin.readline()!='done\\n':
    subprocess.run(sys.argv[2:], input=sys.argv[1]+'\\n', text=True, check=True)
"""


@contextlib.contextmanager
def window(n,condition):
    subprocess.run(['sudo','-v'],check=True)
    require(sql(f"SELECT {SAFE} AND @@super_read_only AND @@global.gtid_executed='{boundary(n)}' AND {condition}")=='1',
            'Expected sealed dedicated source, exact GTID, active dump thread and test schema state')
    watch=subprocess.Popen(ADMIN+['/usr/bin/python3','-I','-c',WATCH,SEAL]+MYSQL,
                           stdout=subprocess.PIPE,stdin=subprocess.PIPE,text=True)
    require(watch.stdout.readline().strip()=='armed','Watchdog failed')
    try:
        sql(guarded(f"{SAFE} AND @@super_read_only AND @@global.gtid_executed='{boundary(n)}' AND {condition}",
                    "SET GLOBAL super_read_only=OFF"))
        yield
    finally:
        try:
            require(sql(SEAL+"SELECT @@read_only AND @@super_read_only")=='1','Check source seal immediately')
            print('Source read_only and super_read_only ON',flush=True)
            watch.stdin.write('done\n')
        finally:
            watch.stdin.close()
            require(watch.wait(timeout=20)==0,'Inspect watchdog status')


def commit(n,statement,extra='1'):
    cond=f"{SAFE} AND NOT @@super_read_only AND @@global.gtid_executed='{boundary(n)}' AND ({extra})"
    result=sql(guarded(cond,statement)+'SELECT @@global.gtid_executed')
    require(result==boundary(n+1),'Unexpected GTID after statement. Preserve test schema.')


def run():
    require(sys.argv[1:]==['--approved'] and os.isatty(0) and os.geteuid()!=0
            and Path.home()==Path('/home/alaa'),'Use a private alaa terminal after explicit approval')
    os.umask(0o077)
    signal.signal(signal.SIGTERM,lambda *_:sys.exit('Interrupted'))
    tokens=[secrets.token_hex(16) for _ in SIZES]
    path=Path.home()/('t08-e-'+tokens[0]+'.jsonl')
    with path.open('x',buffering=1) as log:
        print('Evidence:',path,flush=True)
        with window(BASE,ABSENT):
            commit(BASE,f'CREATE DATABASE {DB}',ABSENT)
            commit(BASE+1,f"""CREATE TABLE {TABLE} (seq INT NOT NULL,item INT NOT NULL,
              token CHAR(32) CHARACTER SET ascii NOT NULL,payload VARBINARY(256) NOT NULL,
              PRIMARY KEY(seq,item)) ENGINE=InnoDB""")
            for i,(token,size) in enumerate(zip(tokens,SIZES)):
                start=time.monotonic_ns()
                commit(BASE+2+i,f"""INSERT INTO {TABLE} (seq,item,token,payload)
                 WITH RECURSIVE r AS (SELECT 1 AS j UNION ALL SELECT j+1 FROM r WHERE j<{size})
                 SELECT {i},j,'{token}',UNHEX(REPEAT(SHA2(CONCAT('{token}',':',j),256),8)) FROM r""")
                elapsed=(time.monotonic_ns()-start)/1e6
                print(json.dumps(dict(seq=i,gtid=gtid(i),rows=size,token=token,
                                      client_return_ns=time.time_ns(),elapsed_ms=elapsed)),file=log)
                if i==0: print('First token:',token,flush=True)
                if i in (0,20,40,60): print('Committed',gtid(i),'marker',i,flush=True)
                if i<60: time.sleep(max(0,1-elapsed/1000))
        require(check_rows(sql(VERIFY).splitlines())==tokens,'Source payload mismatch')
        print('Source sealed. Send Hiba the first token for comparison:',tokens[0],flush=True)
        proof=input('Paste the replica receipt from Hiba to clean up (blank preserves data): ').strip()
        require(secrets.compare_digest(proof,receipt(tokens)),'No matching receipt. Test data retained.')
        require(check_rows(sql(VERIFY).splitlines())==tokens,'Source changed before cleanup')
        with window(LAST,COUNT):
            commit(LAST,f'DROP TABLE {TABLE}',COUNT)
            commit(LAST+1,f'DROP DATABASE {DB}',COUNT.replace('=1','=0',1))
        require(sql(f"SELECT {IDENTITY} AND @@super_read_only AND @@read_only AND {ABSENT} AND @@global.gtid_executed='{boundary(END)}'")=='1','Cleanup not confirmed')
        print(json.dumps(dict(receipt=proof,final=boundary(END),sealed=True,utc_ns=time.time_ns())),file=log)
        print('Cleanup complete and source sealed:',boundary(END))


if __name__=='__main__':
    run()
