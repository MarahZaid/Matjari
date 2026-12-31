# Batch D · Receipt verified

Hiba ran the receipt-only verifier from 19:32:08 to 19:33:30 UTC on 2026-12-29. Exit status 0. All six manifest fields and the independently supplied manifest digest matched Alaa's recovery output.

| Item | Verified value |
|---|---|
| Encrypted archive | D:\Downloads\t08-seed.tar, 1,762,631,680 bytes |
| Archive SHA-256 | `6d771e12c537c5181289f5fdb608fad5b2c405e67e1b97b45d25cba988a74c81` |
| Manifest SHA-256 | `086738c81d99403ef064f0fbd888ffaad2ba5d22c89782fa797ac37ed4e7d0fd` |
| Compressed seed | 1,762,456,968 bytes |
| Seed SHA-256 | `a6dfe54147c4c55f8c76c9dbe8c425d49e03af9b81e987a162edacbcf7f5039e` |
| GTID_PURGED | `2dd61afe-0391-11f2-b226-00155d801291:1-10972` |
| Commented coordinates | primary.000011, position 197 |
| Session binary logging | Disabled in dump header |

Authenticated CMS decryption, compressed stream digest, gzip integrity and header checks passed in memory. Only seed.manifest and receipt.sha256 were written under ~/t08-private. Keep the encrypted file in place for approved import. No replica initialization, import, count comparison on Hiba or replication start occurred. Separate approval is required.
