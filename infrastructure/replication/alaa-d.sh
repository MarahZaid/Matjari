#!/usr/bin/env bash
# Produce private recovery media only. No transport or replication start.
set -euo pipefail
source "$(dirname "$0")/alaa-c.sh"
private_dir
check_source "$online"
[[ $(sql "SELECT COUNT(*) FROM matjari_shared.db102_shared_seed_runs
 WHERE run_id='final2026' AND next_order=10000001 AND items_loaded=14001325
 AND verified_through=10000000 AND ABS(load_seconds-16320.082191228908)<0.001") == 1 ]] ||
  die 'Restored loader checkpoint differs from the accepted evidence'
[[ $(sql "SELECT COUNT(*) FROM mysql.user WHERE User='t08_stream' AND ssl_type='SPECIFIED'
 AND x509_issuer='/CN=t08-ca' AND x509_subject='/CN=t08-hiba'
 AND Repl_slave_priv='Y' AND account_locked='N'") == 1 ]]
[[ $(sql "SELECT GROUP_CONCAT(schema_name) FROM information_schema.schemata
 WHERE schema_name NOT IN ('mysql','sys','performance_schema','information_schema')") == matjari_shared ]]
[[ $(sql "SELECT COUNT(*)=24 AND SUM(table_type='BASE TABLE' AND engine='InnoDB')=24
 AND NOT EXISTS(SELECT 1 FROM information_schema.triggers WHERE trigger_schema='matjari_shared')
 AND NOT EXISTS(SELECT 1 FROM information_schema.events WHERE event_schema='matjari_shared')
 AND NOT EXISTS(SELECT 1 FROM information_schema.routines WHERE routine_schema='matjari_shared')
 FROM information_schema.tables WHERE table_schema='matjari_shared'") == 1 ]]
for path in "$private"/seed.{partial,sql.gz,manifest}; do
  [[ ! -e $path && ! -L $path ]] || die "Existing $path"
done
approve 'Alaa approves private seed after snapshot acceptance, verified mTLS, scoped grants and no DDL/writes' 'APPROVE D'
sudo -v
before=$(sql 'SHOW MASTER STATUS')
date -u
python3 - "$private" "$socket" <<'PY'
import runpy, subprocess as sp, sys, time
from pathlib import Path
capacity = runpy.run_path('alaa-b.py')['capacity']
capacity(55)
cmd = ['sudo','-n','/usr/bin/env','-i','HOME=/nonexistent','/usr/bin/mysqldump',
       '--no-defaults','--protocol=SOCKET','--socket='+sys.argv[2],'-uroot',
       '--single-transaction','--quick','--hex-blob','--no-tablespaces',
       '--set-gtid-purged=ON','--source-data=2','--routines','--events',
       '--triggers','--databases','matjari_shared']
with (Path(sys.argv[1])/'seed.partial').open('xb') as out, sp.Popen(cmd,stdout=sp.PIPE) as dump:
    try:
        with sp.Popen(['gzip','-1'],stdin=dump.stdout,stdout=out) as gz:
            dump.stdout.close()
            try:
                while gz.poll() is None:
                    capacity(35)
                    time.sleep(5)
                if gz.returncode or dump.wait():
                    raise SystemExit('Seed creation failed')
            finally:
                if gz.poll() is None:
                    gz.terminate()
    finally:
        if dump.poll() is None:
            dump.terminate()
PY
check_source "$online"
[[ $(sql 'SHOW MASTER STATUS') == "$before" ]] || die 'Source moved'
# Full gzip read checks CRC and binds the dump's own header to the frozen source.
python3 - "$private" "$before" "$boundary" <<'PY'
import gzip, hashlib, re, sys
from pathlib import Path
folder, status, boundary = Path(sys.argv[1]), *sys.argv[2:]
name, pos, include, exclude, executed = status.split('\t')
if include or exclude or executed != boundary or not re.fullmatch(r'primary\.\d+', name) or not pos.isdigit():
    raise SystemExit('Unexpected source coordinates or filters')
seed = folder/'seed.partial'
stat = seed.stat()
with gzip.open(seed, 'rb') as f:
    start = f.read(65536)
    header, sep, rest = start.partition(b'\nUSE ')
    if not sep or not rest.startswith(b'`matjari_shared`;\n'):
        raise SystemExit('Missing expected matjari_shared USE boundary')
    header = header.decode('ascii', errors='replace')
    tail = start[-4096:]
    while chunk := f.read(4194304):
        tail = (tail + chunk[-4096:])[-4096:]
    if not re.search(rb'^-- Dump completed on [0-9: -]+\s*\Z', tail, re.M):
        raise SystemExit('Missing mysqldump completion footer')
gtids = re.findall(r"^SET @@GLOBAL\.GTID_PURGED\s*=\s*(?:/\*!80000 '\+'\*/\s*)?'([^']+)';$",header,re.M)
legacy = re.findall(r"^-- CHANGE MASTER TO MASTER_LOG_FILE='(primary\.\d+)', MASTER_LOG_POS=(\d+);$",header,re.M)
modern = re.findall(r"^-- CHANGE REPLICATION SOURCE TO SOURCE_LOG_FILE='(primary\.\d+)', SOURCE_LOG_POS=(\d+);$",header,re.M)
print('Dump coordinate syntax:', 'MASTER' if legacy else 'SOURCE' if modern else 'unrecognized')
print('Expected from sealed source:', name, pos, boundary)
for line in header.splitlines():
    if line.startswith(('SET @@GLOBAL.GTID_PURGED', 'SET @@SESSION.SQL_LOG_BIN', '-- CHANGE ', 'CHANGE ')):
        print('Dump:', ascii(line[:220]))
if header.count('GTID_PURGED') != 1 or gtids != [boundary]:
    raise SystemExit('GTID missing, duplicate or different from sealed source')
if len(re.findall(r'CHANGE\s+(?:MASTER|REPLICATION\s+SOURCE)\s+TO\b', header, re.I)) != 1 or legacy + modern != [(name,pos)]:
    raise SystemExit('Missing, duplicate, executable or mismatched coordinates')
if re.findall(r'^SET @@SESSION\.SQL_LOG_BIN.*$',header,re.M) != ['SET @@SESSION.SQL_LOG_BIN= 0;']:
    raise SystemExit('Session binlogging guard missing or ambiguous')
with seed.open('rb') as f:
    digest = hashlib.file_digest(f,'sha256').hexdigest()
after = seed.stat()
if (stat.st_ino,stat.st_size,stat.st_mtime_ns) != (after.st_ino,after.st_size,after.st_mtime_ns):
    raise SystemExit('Dump changed during verification')
manifest = dict(uuid=boundary.split(':')[0],gtid=boundary,file=name,position=pos,
                bytes=seed.stat().st_size,sha256=digest)
seed.rename(folder/'seed.sql.gz')
with (folder/'seed.manifest').open('x') as f:
    for key,value in manifest.items():
        print(f'{key}={value}', file=f)
PY
date -u
cat "$private/seed.manifest"
sha256sum "$private/seed.manifest"
echo 'Keep private pending scope review and owner authorization for transfer.'
