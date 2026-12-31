"""Offline receipt check only. Never execute, extract or print the payload."""
import argparse
import hashlib
import hmac
import os
from pathlib import Path
import re
import stat

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('archive', type=Path)
parser.add_argument('sha256', help='authenticated SHA-256 for the exact approved transfer file')
parser.add_argument('--bytes', type=int, required=True, dest='length')
args = parser.parse_args()
if not re.fullmatch('[a-fA-F0-9]{64}', args.sha256) or args.length <= 0:
    parser.error('Provide the signed-off positive byte count and SHA-256 digest')
fd = os.open(args.archive, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
with os.fdopen(fd, 'rb') as stream:
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_size != args.length:
        raise SystemExit('Reject: unexpected file type or byte count')
    digest = hashlib.sha256()
    for chunk in iter(lambda: stream.read(4 * 1024 * 1024), b''):
        digest.update(chunk)
    if info.st_mtime_ns != os.fstat(fd).st_mtime_ns or not hmac.compare_digest(
            digest.hexdigest(), args.sha256.lower()):
        raise SystemExit('Reject: digest mismatch or file changed')
print('Byte count and SHA-256 match. Scope, snapshot, GTIDs and restore still require review.')
