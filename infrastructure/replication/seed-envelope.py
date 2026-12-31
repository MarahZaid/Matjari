"""Offline T08 transport. Authenticate the complete tar digest out of band."""
import gzip
import zlib
import hashlib
import io
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile

HOME = Path.home() / 't08-private'
CERT = HOME / 'client-cert.pem'
PIN = '65540ec03b6a8a601864c7505cda49be208c4554afba2e870e3f10fd9ecca2e8'
UUID = '2dd61afe-0391-11f2-b226-00155d801291'
CHUNK = 16 * 1024**2  # Bound CMS decoding memory even for multi-GiB seeds.


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def cms(data, encrypt):
    options = (['-encrypt', '-outform', 'DER', '-aes-256-gcm', '-recip', CERT,
                '-keyopt', 'rsa_padding_mode:oaep', '-keyopt', 'rsa_oaep_md:sha256']
               if encrypt else ['-decrypt', '-inform', 'DER', '-recip', CERT,
                                '-inkey', HOME / 'client-key.pem'])
    return subprocess.run(['openssl', 'cms', '-binary', *options], input=data,
                          stdout=subprocess.PIPE, check=True).stdout


def parse(raw):
    fields = dict(line.split('=', 1) for line in raw.decode('ascii').splitlines())
    require(len(raw.splitlines()) == 6 and set(fields) ==
            {'uuid','gtid','file','position','bytes','sha256'}, 'Invalid manifest')
    require(fields['uuid'] == UUID and fields['gtid'] == UUID + ':1-10972' and
            re.fullmatch(r'primary\.\d+', fields['file']) and
            re.fullmatch('[1-9][0-9]*', fields['position']) and
            re.fullmatch('[1-9][0-9]*', fields['bytes']) and
            re.fullmatch('[0-9a-f]{64}', fields['sha256']), 'Unexpected seed boundary')
    return fields


def pack():
    require(Path.home() == Path('/home/alaa'), 'Use only on Alaa')
    folder = Path.home() / 't08-alaa-cd'
    if not (HOME / 'seed.manifest').exists():
        require(hashlib.sha256((folder / 'alaa-d.sh').read_bytes()).hexdigest() ==
                '4089707485d00fa781f48128aea35bf3a9c58171a6a73f5b3c2be7a21fa5768c',
                'Unexpected source script')
        subprocess.run(['bash', 'alaa-d.sh'], cwd=folder, check=True)
    raw = (HOME / 'seed.manifest').read_bytes()
    fields = parse(raw)
    final = HOME / 't08-seed.tar'
    part = HOME / 't08-seed.partial'
    require(not final.exists(), 'Existing package')
    import shutil
    size = int(fields['bytes'])
    free = int(subprocess.check_output(['powershell.exe','-NoProfile','-NonInteractive',
            '-Command', "([IO.DriveInfo]::new('C')).AvailableFreeSpace"]))
    require(min(free, shutil.disk_usage(HOME).free) > size + 36 * 1024**3,
            'Insufficient capacity for encrypted package')
    digest = hashlib.sha256()
    with (HOME / 'seed.sql.gz').open('rb') as seed, tarfile.open(part, 'x:') as out:
        require(os.fstat(seed.fileno()).st_size == int(fields['bytes']), 'Size mismatch')
        for i, data in enumerate(iter(lambda: seed.read(CHUNK), b'')):
            digest.update(data)
            encrypted = cms(data, True)
            entry = tarfile.TarInfo(f'{i}.cms')
            entry.size = len(encrypted)
            out.addfile(entry, io.BytesIO(encrypted))
        require(digest.hexdigest() == fields['sha256'], 'Seed changed')
        raw = cms(raw, True)
        entry = tarfile.TarInfo('seed.manifest.cms')
        entry.size = len(raw)
        out.addfile(entry, io.BytesIO(raw))
    part.rename(final)
    subprocess.run(['sha256sum', final, HOME / 'seed.manifest'], check=True)


def unpack(path, expected, emit):
    require(re.fullmatch('[0-9a-f]{64}', expected), 'Expected authenticated SHA-256')
    with path.open('rb') as src:
        require(hashlib.file_digest(src, 'sha256').hexdigest() == expected, 'Package mismatch')
        src.seek(0)
        with tarfile.open(fileobj=src, mode='r:') as t:
            members = t.getmembers()
            last = members.pop()
            require(last.name == 'seed.manifest.cms' and last.isfile() and last.size < 4096,
                    'Missing manifest')
            raw = cms(t.extractfile(last).read(), False)
            fields = parse(raw)
            dest = HOME / 'seed.manifest'
            if emit:
                require(dest.read_bytes() == raw, 'Changed manifest')
            digest = hashlib.sha256()
            count = 0
            check = zlib.decompressobj(31)
            for i, member in enumerate(members):
                require(member.name == f'{i}.cms' and member.isfile() and
                        member.size <= CHUNK + 8192, 'Invalid CMS part')
                block = cms(t.extractfile(member).read(), False)
                if i == 0:
                    header = gzip.GzipFile(fileobj=io.BytesIO(block)).read(65536).split(b'\nUSE ',1)[0]
                    gtid = re.findall(rb"^SET @@GLOBAL\.GTID_PURGED\s*=\s*(?:/\*!80000 '\+'\*/\s*)?'([^']+)';$", header, re.M)
                    coords = re.findall(rb"^-- CHANGE MASTER TO MASTER_LOG_FILE='(primary\.\d+)', MASTER_LOG_POS=(\d+);$", header, re.M)
                    coords += re.findall(rb"^-- CHANGE REPLICATION SOURCE TO SOURCE_LOG_FILE='(primary\.\d+)', SOURCE_LOG_POS=(\d+);$", header, re.M)
                    require(header.count(b'GTID_PURGED') == 1 and gtid == [fields['gtid'].encode()] and
                            len(re.findall(rb'CHANGE\s+(?:MASTER|REPLICATION\s+SOURCE)\s+TO\b', header, re.I)) == 1 and
                            coords == [(fields['file'].encode(), fields['position'].encode())] and
                            re.findall(rb'^SET @@SESSION\.SQL_LOG_BIN.*$', header, re.M) ==
                            [b'SET @@SESSION.SQL_LOG_BIN= 0;'], 'Dump header mismatch')
                count += len(block)
                digest.update(block)
                if emit:
                    sys.stdout.buffer.write(block)
                else:
                    while block:
                        check.decompress(block, 1024**2)
                        require(not check.unused_data, 'Trailing content after gzip')
                        block = check.unconsumed_tail
            require(count == int(fields['bytes']) and digest.hexdigest() == fields['sha256'],
                    'Seed digest or byte count mismatch')
            if not emit:
                require(check.eof, 'Truncated gzip stream')
                if dest.exists():
                    require(dest.read_bytes() == raw, 'Existing different manifest')
                else:
                    with dest.open('xb') as f:
                        f.write(raw)
                print('Manifest SHA-256', hashlib.sha256(raw).hexdigest(), file=sys.stderr)


if __name__ == '__main__':
    os.umask(0o077)
    require(hashlib.sha256(CERT.read_bytes()).hexdigest() == PIN, 'Wrong recipient certificate')
    if sys.argv[1:] == ['pack']:
        pack()
    elif len(sys.argv) == 4 and sys.argv[1] in ('check', 'stream'):
        require(sys.argv[1] == 'check' or not sys.stdout.isatty(), 'Pipe compressed output to gzip')
        unpack(Path(sys.argv[2]), sys.argv[3], sys.argv[1] == 'stream')
    else:
        sys.exit('Usage: seed-envelope.py pack | check|stream ARCHIVE AUTHENTICATED_SHA256')
