"""Prompt locally for the approved shared API smoke inputs and pass them by pipe."""
import argparse
import getpass
import json
import os
from pathlib import Path
import shutil
import subprocess

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('evidence', type=Path)
args = parser.parse_args()
try:
    with open('/dev/tty', 'r+'):
        pass
except OSError:
    parser.error('Run from an interactive local WSL terminal')
node = shutil.which('node')
if node is None:
    parser.error('Node.js is required')
if args.evidence.exists():
    parser.error('Choose a new evidence filename')
config = {
    'host': input('DB hostname on the server TLS certificate: ').strip(),
    'port': int(input('Approved TCP port [3306]: ').strip() or '3306'),
    'caPath': str(Path(input('Approved MySQL CA PEM path: ').strip()).expanduser().resolve(strict=True)),
    'dbUser': input('Existing read-only database account: ').strip(),
    'dbPassword': getpass.getpass('Database password: '),
    'email': getpass.getpass('Existing approved seller email: '),
    'password': getpass.getpass('Seller password: '),
    'tenant': input('Seller tenant ID: ').strip(),
    'store': input('Seller store ID: ').strip(),
    'slug': input('Seller store public slug: ').strip(),
    'otherTenant': input('Different tenant ID with no seller membership: ').strip(),
    'otherStore': input('Known active store ID in that different tenant: ').strip(),
}
runner = Path(__file__).with_suffix('.mjs')
with args.evidence.open('xb') as result:
    completed = subprocess.run(
        [node, str(runner)], input=json.dumps(config).encode(), stdout=result,
        env={'PATH': os.defpath}, timeout=150, check=False,
    )
print(f'Sanitized evidence saved to {args.evidence}')
raise SystemExit(completed.returncode)
