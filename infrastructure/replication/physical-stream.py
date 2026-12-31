"""Reject unsafe xbstream names and offsets before forwarding to pinned xbstream."""
import re
import struct
import sys

src, dst = sys.stdin.buffer, sys.stdout.buffer
offsets = {}
closed = set()
total = 0


def read(n):
    data = src.read(n)
    if len(data) != n:
        raise SystemExit("Truncated xbstream")
    return data


while header := src.read(14):
    if len(header) != 14:
        raise SystemExit("Short xbstream header")
    magic, flags, kind, n = struct.unpack("<8sBcI", header)
    if magic != b"XBSTCK01" or flags or kind not in (b"P", b"E") or not 1 <= n <= 1024:
        raise SystemExit("Unsupported xbstream record. Review before extraction.")
    path = read(n)
    name = path.removeprefix(b"./")
    if not re.fullmatch(rb"[a-zA-Z0-9_#@.+/-]+", name) or any(
        item in (b"", b".", b"..") for item in name.split(b"/")
    ) or name in closed or len(offsets) > 4096:
        raise SystemExit("Unsafe or duplicate xbstream member")
    if kind == b"E":
        closed.add(name)
        dst.write(header + path)
        continue
    fields = read(20)
    size, pos, crc = struct.unpack("<QQI", fields)
    total += size
    if pos != offsets.get(name, 0) or total > 32 * 2**30:
        raise SystemExit("Unexpected member offset or extraction size")
    offsets[name] = pos + size
    dst.write(header + path + fields)
    while size:
        block = read(min(size, 1024**2))
        dst.write(block)
        size -= len(block)
if not total or offsets.keys() - closed:
    raise SystemExit("Empty or incomplete xbstream")
