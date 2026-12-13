"""Orchestrate the isolated PI-TX and PI-CC MySQL 8.4 campaigns."""
import argparse
import fcntl
import json
import re
import shutil
import subprocess
import time
from pathlib import Path

from run import Instance, ROOT, docker, migrations

DIGEST = 'mysql@sha256:32e5836cf9530d670b55a27114f647c7d6bca27efacb87b47f83b41e7362c378'
HERE = Path(__file__).resolve().parent


def verify_container(db, running=True):
    template = '{{index .Config.Labels "org.matjari.scope"}} {{.HostConfig.NetworkMode}} {{.Config.Hostname}} {{range .Mounts}}{{if eq .Destination "/var/lib/mysql"}}{{.Name}}{{end}}{{end}} {{.Image}}'
    actual = docker('inspect', '--format', template, db.name).decode().split()
    image = docker('image', 'inspect', '--format', '{{.Id}}', DIGEST).decode().strip()
    if actual != ['db102-benchmark', 'none', db.name, db.volume, image]:
        raise RuntimeError('Benchmark container identity mismatch')
    if not running:
        return actual
    db.verify()
    if docker('exec', db.name, 'cat', '/proc/1/comm').strip() != b'mysqld':
        raise RuntimeError('Benchmark PID 1 is not mysqld')
    return actual


def stop_owned(db):
    try:
        verify_container(db, running=False)
    except subprocess.CalledProcessError:
        return
    state = docker('inspect', '--format', '{{.State.Running}}', db.name).decode().strip()
    if state == 'true':
        db.stop()


def prepare(db, path):
    db.start()
    verify_container(db)
    with migrations(path).open('rb') as source:
        db.query(source=source)
    db.root("GRANT PROCESS ON *.* TO 'bench_local'@'localhost'; "
            "GRANT SELECT ON performance_schema.* TO 'bench_local'@'localhost'; "
            "GRANT SELECT, EXECUTE ON sys.* TO 'bench_local'@'localhost'; "
            "SET GLOBAL innodb_print_all_deadlocks=ON;")
    docker('exec', db.name, 'mkdir', '-p', '/opt/pi')
    for source, dest in [
        (Path(shutil.which('node')).resolve(), '/opt/pi-node'),
        (ROOT/'apps/api/node_modules', '/opt/pi/node_modules'),
        (ROOT/'apps/api/src/transaction.js', '/opt/pi/transaction.mjs'),
        (HERE/'transactions.mjs', '/opt/pi/transactions.mjs'),
    ]:
        docker('cp', str(source), f'{db.name}:{dest}', timeout=180)


def invoke(db, mode, output, skip=()):
    docker_args = ['docker', '--host', 'unix:///var/run/docker.sock', 'exec', db.name,
                   '/opt/pi-node', '/opt/pi/transactions.mjs', mode, *skip]
    with output.open('xb') as out:
        subprocess.run(docker_args, stdout=out, check=True, timeout=420)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--resume', action='store_true')
    args = parser.parse_args()
    path = args.directory.resolve()
    if not re.fullmatch(r'/mnt/d/MatjariDB102/pi-[a-z0-9-]{4,30}', str(path)):
        parser.error('Choose a dedicated /mnt/d/MatjariDB102/pi-<run-id> path')
    if docker('image', 'inspect', '--format', '{{index .RepoDigests 0}}', 'mysql:8.4.13').decode().strip() != DIGEST:
        raise RuntimeError('Unexpected MySQL image digest')
    path.mkdir(exist_ok=args.resume)
    lock = (path/'.campaign.lock').open('a')
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    def output(stem):
        return path / f'{stem}-{len(list(path.glob(stem+"-*.ndjson")))+1}.ndjson'

    completed = set()
    for old in path.glob('lab-*.ndjson'):
        for line in old.read_text().splitlines():
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            if event.get('status') == 'passed':
                completed.add(event['id'])
    lab = Instance(path.name, 8, 'lab')
    if len(completed) < 8:
        if args.resume:
            verify_container(lab, running=False)
        try:
            if args.resume:
                lab.resume()
                verify_container(lab)
                lab.root("GRANT SELECT, EXECUTE ON sys.* TO 'bench_local'@'localhost'; "
                         "SET GLOBAL innodb_print_all_deadlocks=ON;")
                docker('cp', str(HERE/'transactions.mjs'), f'{lab.name}:/opt/pi/transactions.mjs')
            else:
                prepare(lab, path)
            invoke(lab, 'lab', output('lab'), sorted(completed))
        finally:
            stop_owned(lab)

    if any('"status":"passed"' in f.read_text() for f in path.glob('recovery-*.ndjson')):
        return
    for prior in sorted(path.glob('crash-[0-9]*.ndjson'), reverse=True):
        entries = []
        for line in prior.read_text().splitlines():
            try:
                entries.append(json.loads(line))
            except json.JSONDecodeError:
                continue
        target = next((event['identity'] for event in entries if event.get('kind') == 'verified-kill-target'), None)
        if not target:
            continue
        prior_name = target[2]
        match = re.fullmatch(r'matjari-bench-(' + re.escape(path.name) + r'(?:-r[0-9]+)?)-8-crash', prior_name)
        if not match:
            raise RuntimeError('Unexpected recorded crash target')
        candidate = Instance(match[1], 8, 'crash')
        if verify_container(candidate, running=False) != target:
            raise RuntimeError('Recorded crash identity changed')
        state = docker('inspect', '--format', '{{.State.Status}} {{.State.ExitCode}}', candidate.name).decode().strip()
        if state.startswith('running '):
            raise RuntimeError('Recorded crash target is already running; inspect before resuming')
        if state == 'exited 137':
            candidate.resume()
            try:
                verify_container(candidate)
                invoke(candidate, 'recovery', output('recovery'))
            finally:
                candidate.stop()
            return
    previous_crashes = list(path.glob('crash-[0-9]*.ndjson'))
    run = path.name if not previous_crashes else f'{path.name}-r{len(previous_crashes)+1}'
    crash = Instance(run, 8, 'crash')
    try:
        prepare(crash, path)
        ready = output('crash')
        with ready.open('xb') as out:
            process = subprocess.Popen(['docker', '--host', 'unix:///var/run/docker.sock', 'exec', crash.name,
                                        '/opt/pi-node', '/opt/pi/transactions.mjs', 'crash'], stdout=out)
            try:
                for _ in range(150):
                    if '"kind":"ready-to-kill"' in ready.read_text():
                        break
                    if process.poll() is not None:
                        raise RuntimeError('Crash fixture process exited before barrier')
                    time.sleep(.2)
                else:
                    raise TimeoutError('Crash barrier timed out')
                identity = verify_container(crash)
                out.write((json.dumps({'kind':'verified-kill-target','identity':identity,'signal':'SIGKILL'})+'\n').encode())
                out.flush()
                docker('kill', '--signal', 'KILL', crash.name)
            finally:
                if process.poll() is None:
                    process.terminate()
                process.wait(timeout=15)
        crash.resume()
        verify_container(crash)
        invoke(crash, 'recovery', output('recovery'))
        with output('crash-mysql').with_suffix('.log').open('xb') as log:
            subprocess.run(['docker', '--host', 'unix:///var/run/docker.sock', 'logs', crash.name],
                           stdout=log, stderr=subprocess.STDOUT, check=True, timeout=30)
    finally:
        stop_owned(crash)


if __name__ == '__main__':
    main()
