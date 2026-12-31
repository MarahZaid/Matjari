"""Offline G2 guard fixtures. No Docker, MySQL, service, file or network changes."""
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import unittest

HERE = Path(__file__).resolve().parent
A = "2dd61afe-0391-11f2-b226-00155d801291"
H = "9446c4a2-0482-11f2-bda9-8c5d2bc14825"
G2 = f"{A}:1-11042,{H}:1"
channel = (HERE / "physical-channel.sh").read_text()


def bash(code, *args):
    return subprocess.check_output(
        ["/bin/bash", "--noprofile", "--norc", "-euc", code, "test", *args],
        cwd=HERE, env={"PATH": "/usr/bin:/bin"}, text=True,
    ).strip()


def transactions(value):
    # Small fixture model for the single continuous intervals in these records.
    result = set()
    for entry in value.split(","):
        uuid, span = entry.strip().split(":")
        lo, _, hi = span.partition("-")
        result.update((uuid, n) for n in range(int(lo), int(hi or lo) + 1))
    return result


class Recovery(unittest.TestCase):
    def test_dispatch(self):
        # Evaluate only the option parser, stopping before any private state reads.
        parser = channel[channel.index("boundary=$source_uuid"):channel.index("id=$(cat")]
        code = (f'source ./g2.bash\nsource_uuid={A}\nuuid={H}\n' + parser +
                'printf "%s %s %s" "$1" "$boundary" "$post_cleanup"')
        for verb in ("start", "boot", "check", "status"):
            self.assertEqual(bash(code, verb+"-g2"), f"{verb} {G2} yes")
        for verb, expected in (("start", f"{A}:1-10972"), ("start-f", f"{A}:1-11037"),
                               ("start-g0", f"{A}:1-11040"), ("start-g1", f"{A}:1-11040,{H}:1")):
            self.assertEqual(bash(code, verb), f"start {expected} no")

    def test_set_policy(self):
        policy = bash('source ./g2.bash; printf "%s" "$g2_seal"')
        terms = re.findall(r"GTID_SUBSET\([^)]*gtid_executed[^)]*\)", policy)
        self.assertEqual(len(terms), 2)
        query = "SELECT " + " AND ".join(terms).replace("@@global.gtid_executed", ":actual")
        db = sqlite3.connect(":memory:")
        try:
            db.create_function("GTID_SUBSET", 2, lambda x, y: transactions(x) <= transactions(y))
            for actual in (G2, f"{H}:1,\n{A}:1-11042"):
                self.assertEqual(db.execute(query, {"actual": actual}).fetchone(), (1,))
            for actual in (f"{A}:1-11042", f"{A}:1-11040,{H}:1", G2+"-2",
                           f"{A}:1-11043,{H}:1", G2+",unexpected:1"):
                self.assertEqual(db.execute(query, {"actual": actual}).fetchone(), (0,))
        finally:
            db.close()

    def test_owner_pin(self):
        # Run only the embedded pure JSON validator against synthetic inspect output.
        block = channel.split('if [[ $1 == boot ]]; then', 1)[1]
        validator = block.split("python3 -I -c '", 1)[1].split("' \"$cid\"", 1)[0]
        args = bash('source ./physical-options.bash; printf "%s\\n" "${options[@]}"').splitlines()
        node = dict(Id="id", State=dict(Status="exited"), Config=dict(Image="image", User="999:999",
                    Labels={"matjari.t08.physical": "run"}), Path="mysqld", Args=args,
                    HostConfig=dict(Privileged=False, ReadonlyRootfs=True, PortBindings={},
                                    RestartPolicy={"Name": "no"}, Tmpfs={"/var/run/mysqld": ""}),
                    NetworkSettings=dict(Networks={"internal": {}}),
                    Mounts=[dict(Type="volume", Name="data", Destination="/var/lib/mysql")])

        def accepted():
            proc = subprocess.run([sys.executable, "-I", "-c", validator, "id", "image",
                                   "data", "run", "internal", *args],
                                  input=json.dumps([node]), capture_output=True, text=True)
            return proc.returncode == 0

        self.assertTrue(accepted())
        for key, wrong in (("Id", "offline"), ("State", {"Status": "running"}),
                           ("Args", args + ["--super-read-only=OFF"]), ("Mounts", []),
                           ("NetworkSettings", {"Networks": {"public": {}}})):
            saved, node[key] = node[key], wrong
            self.assertFalse(accepted(), key)
            node[key] = saved


if __name__ == "__main__":
    unittest.main()
