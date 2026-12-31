#!/usr/bin/env bash
# One-time recovery for the original December 29 export. No export path.
set -euo pipefail
cd "$HOME/t08-alaa-cd"
pack=/mnt/c/Users/alaad/Downloads/seed-envelope.py
sha256sum -c - <<'HASH'
d23e54fbfd2ef86ac32fd9fffe2cf1add8898338bbc18ce071b3becbc597de96  alaa-c.sh
3a17407219515761e2d1f900211dca4e9efc14a2f48cef16e690c1ff125ec667  /mnt/c/Users/alaad/Downloads/seed-envelope.py
HASH
source ./alaa-c.sh
private_dir
seed=$private/seed.partial
[[ -f $seed && ! -L $seed && -O $seed && -s $seed && $(stat -c%a "$seed") == 600 ]] ||
  die 'Missing, empty or unsafe ~/t08-private/seed.partial. Stop. Do not re-export.'
stat -c '%n %s bytes, modified %y' "$seed"
for path in "$private"/{seed.sql.gz,seed.manifest,t08-seed.tar,t08-seed.partial}; do
  [[ ! -e $path && ! -L $path ]] || die "Existing $path. Stop for review."
done
check_source "$online"
before=$(sql 'SHOW MASTER STATUS')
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
with (folder/'seed.manifest.pending').open('x') as f:
    for key,value in manifest.items():
        print(f'{key}={value}', file=f)
PY
check_source "$online"
[[ $(sql 'SHOW MASTER STATUS') == "$before" ]] || die 'Source moved during recovery'
ln "$seed" "$private/seed.sql.gz"
ln "$private/seed.manifest.pending" "$private/seed.manifest"
cat "$private/seed.manifest"
# Invoke the pinned packager only with a validated manifest. Disallow its export branch.
python3 -I - "$pack" <<'PY'
import sys, runpy, hashlib
code = runpy.run_path(sys.argv[1])
if not (code['HOME']/'seed.manifest').is_file():
    raise SystemExit('Missing validated manifest')
if hashlib.sha256(code['CERT'].read_bytes()).hexdigest() != code['PIN']:
    raise SystemExit('Wrong Hiba certificate')
def forbid_export(event, args):
    if event == 'subprocess.Popen' and args[0] not in ('openssl','powershell.exe','sha256sum'):
        raise SystemExit('Unexpected command blocked')
sys.addaudithook(forbid_export)
code['pack']()
PY
echo 'Verified and packaged. Send only ~/t08-private/t08-seed.tar and authenticate its SHA-256 separately.'
