"""Exercise the C/D handoff using only temporary synthetic files and local parsers."""
import gzip
import hashlib
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
UUID = '2dd61afe-0391-11f2-b226-00155d801291'
GTID = UUID + ':1-10972'
STATUS = 'primary.000011\t157\t\t\t' + GTID
HEADER = f"""SET @@SESSION.SQL_LOG_BIN= 0;
SET @@GLOBAL.GTID_PURGED=/*!80000 '+'*/ '{GTID}';
-- CHANGE REPLICATION SOURCE TO SOURCE_LOG_FILE='primary.000011', SOURCE_LOG_POS=157;
USE `matjari_shared`;
-- Dump completed on 2026-12-29 17:35:00
"""


LEGACY = HEADER.replace("CHANGE REPLICATION SOURCE", "CHANGE MASTER").replace("SOURCE_LOG_", "MASTER_LOG_")


class Offline(unittest.TestCase):
    def test_recovery_metadata(self):
        code = (HERE / 'recover-d.sh').read_text().split("<<'PY'\n")[1].split("\nPY\n")[0]
        for text, accepted in [
            (LEGACY, True), (HEADER, True),
            (LEGACY.replace('10972','10971'), False),
            (LEGACY.replace('157;', '158;'), False),
            (LEGACY.replace('-- CHANGE', 'CHANGE'), False),
            (LEGACY.replace('USE ', HEADER.splitlines()[2]+'\nUSE '), False),
            (LEGACY.replace('SQL_LOG_BIN= 0','SQL_LOG_BIN= 1'), False),
            (LEGACY.replace('matjari_shared','other'), False),
            (LEGACY.split('-- Dump completed')[0], False),
        ]:
            with tempfile.TemporaryDirectory() as d:
                original = gzip.compress(text.encode())
                partial = Path(d) / 'seed.partial'
                partial.write_bytes(original)
                result = subprocess.run([sys.executable, '-c', code, d, STATUS, GTID],
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode == 0, accepted, result.stderr)
                self.assertEqual((Path(d) / 'seed.manifest.pending').exists(), accepted)
                self.assertEqual(partial.read_bytes(), original)

    def test_syntax(self):
        for name in ('alaa-c', 'alaa-d', 'hiba-c', 'hiba-d'):
            path = HERE / (name + '.sh')
            subprocess.run(['bash', '-n', path], check=True)
            for code in re.findall(r"<<'PY'\n(.*?)\nPY\n", path.read_text(), re.S):
                compile(code, str(path), 'exec')

    def make_manifest(self, folder, header):
        # Isolate the pure header parser. Never run a service entry point.
        code, = [s for s in re.findall(r"<<'PY'\n(.*?)\nPY\n",
                                        (HERE / 'alaa-d.sh').read_text(), re.S)
                 if 'GTID_PURGED' in s]
        (folder / 'seed.partial').write_bytes(gzip.compress(header.encode()))
        return subprocess.run([sys.executable, '-c', code, folder, STATUS, GTID],
                              capture_output=True, text=True)

    def test_wrong_boundary(self):
        for header in (HEADER.replace('10972', '10971'), HEADER.replace('157', '158'),
                       HEADER.replace('SQL_LOG_BIN= 0', 'SQL_LOG_BIN= 1')):
            with tempfile.TemporaryDirectory() as d:
                result = self.make_manifest(Path(d), header)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse((Path(d) / 'seed.manifest').exists())

    def test_handoff(self):
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d)
            result = self.make_manifest(folder, HEADER)
            self.assertEqual(result.returncode, 0, result.stderr)
            manifest = folder / 'seed.manifest'
            digest = hashlib.sha256(manifest.read_bytes()).hexdigest()
            parser = re.search(r'^read_manifest\(\) \{.*?^\}', (HERE / 'hiba-d.sh').read_text(),
                               re.M | re.S).group()
            reader = ['bash', '-euc', parser + '''
manifest=$1
source_uuid=$2
read_manifest "$3"
[[ $seed_gtid == "$4" ]]
python3 check-seed.py "$5" "$digest" --bytes "$bytes"
''', 'offline', manifest, UUID, digest, GTID, folder / 'seed.sql.gz']
            subprocess.run(reader, cwd=HERE, check=True)
            (folder / 'seed.sql.gz').write_bytes(b'incomplete')
            self.assertNotEqual(subprocess.run(reader, cwd=HERE, capture_output=True).returncode, 0)
            manifest.write_text('changed')
            self.assertNotEqual(subprocess.run(reader, cwd=HERE, capture_output=True).returncode, 0)


if __name__ == '__main__':
    unittest.main()
