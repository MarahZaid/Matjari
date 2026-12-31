#!/usr/bin/env bash
# Read-only. Run in a dedicated download directory with the separately
# authenticated SHA-256 of SHA256SUMS as argument one, optionally followed by the expected part count.
set -euo pipefail
export LC_ALL=C
[[ ( $# == 1 || $# == 2 ) && $1 =~ ^[a-f0-9]{64}$ ]]
python3 -I - "$@" <<'PY'
from pathlib import Path
from hashlib import file_digest,sha256
import sys,re
manifest=Path('SHA256SUMS')
if manifest.is_symlink() or not manifest.is_file() or manifest.stat().st_size>8192:
    sys.exit('Missing or invalid SHA256SUMS')
raw=manifest.read_bytes()
if sha256(raw).hexdigest()!=sys.argv[1]:
    sys.exit('Manifest digest mismatch')
lines=raw.decode('ascii').splitlines()
if not 1<=len(lines)<=64:
    sys.exit('Invalid part count')
if len(sys.argv)==3 and (len(lines)!=int(sys.argv[2]) or not raw.endswith(b"\n")):
    sys.exit("Unexpected manifest length or line ending")
if len(sys.argv)==3 and set(Path(".").glob("physical.age.*"))-{Path(f"physical.age.{i:03d}") for i in range(len(lines))}:
    sys.exit("Unexpected parts or incomplete downloads")
retry=[]
for i,line in enumerate(lines):
    name=f'physical.age.{i:03d}'
    if not re.fullmatch('[0-9a-f]{64}  '+re.escape(name),line):
        sys.exit('Invalid part order')
    p=Path(name)
    if p.is_symlink() or not p.is_file() or not 0<p.stat().st_size<=512*2**20:
        retry.append(name)
        continue
    if len(sys.argv)==3 and i<len(lines)-1 and p.stat().st_size!=512*2**20:
        retry.append(name)
        continue
    with p.open('rb') as src:
        if file_digest(src,'sha256').hexdigest()!=line[:64]:
            retry.append(name)
if retry:
    sys.exit('Download again only:\n'+'\n'.join(retry))
print(f'{len(lines)} encrypted parts verified')
PY
echo "$1  SHA256SUMS" | sha256sum --strict -c -
# Stream only the fixed-format part names, never paths read by the shell.
parts=$(wc -l < SHA256SUMS)
[[ $parts -ge 1 && $parts -le 64 && $parts == "${2:-$parts}" ]]
for ((i=0; i<parts; ++i)); do
  printf -v part 'physical.age.%03d' "$i"
  cat -- "$part" || exit 1
done | age -d -i "$HOME/t08-private/physical-ed25519" | zstd -t -
echo 'T08 receipt authenticated. No data extracted.'
