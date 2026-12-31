#!/usr/bin/env bash
# Public certificate handoff for this Batch C only. Never extract arbitrary tar paths.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
private=$HOME/t08-private
image=alpine/socat@sha256:c20bdf9720e300a0bf4995b28f795e45ff76ad1ad154a659e8e5f4e8e91e9ef6
ip=100.86.41.43
[[ $(stat -c %a:%u "$private") == "700:$UID" && ! -L $private ]]
[[ $(sha256sum "$private/client.csr" | cut -d' ' -f1) == 6568b537fb9ad66f2b4d68b4e26bc80837c2e1484455d287f5e9bc2b6cc5ae08 ]]
case ${1:-} in
  peer)
    [[ ${2:-} =~ ^[a-f0-9]{64}$ ]]
    ca=$2
    python3 - "$private" "$ca" "${3:-/mnt/c/Users/Hiba/Downloads/t08-public.tar.gz}" <<'PY'
from pathlib import Path
import hashlib, sys, tarfile
p, expected, archive = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])
if archive.stat().st_size > 65536:
    sys.exit("Oversized certificate bundle")
certs = {}
with tarfile.open(archive, 'r:gz') as tar:
    for member in tar:
        if (not member.isfile() or member.name not in ('ca.pem','client-cert.pem')
                or member.name in certs or not 0 < member.size <= 16384):
            sys.exit('Unexpected certificate bundle')
        certs[member.name] = tar.extractfile(member).read()
if len(certs)!=2 or hashlib.sha256(certs['ca.pem']).hexdigest()!=expected:
    sys.exit('Missing certificate or CA digest mismatch')
for name, data in certs.items():
    dest = p/name
    if dest.is_symlink() or (dest.exists() and dest.read_bytes()!=data):
        sys.exit('Conflicting certificate')
    if not dest.exists():
        with dest.open('xb') as f:
            f.write(data)
PY
    ;;
  verify)
    ca=$(cat "$private/verified-ca.sha256") ;;
  *) echo "Usage: bash hiba-exchange.sh peer AUTHENTICATED_CA_SHA256 [archive] | verify" >&2; exit 2 ;;
esac
bash hiba-c.sh "$1" "$ca" "$ip" "$image"
if [[ $1 == peer ]]; then
  printf '%s\n' "$ca" > "$private/verified-ca.sha256"
fi
