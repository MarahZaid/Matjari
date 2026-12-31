"""Approved Batch D only. Isolated existing importer, no updates, retries or replication."""
import datetime as dt
import json
import os
import shutil
import signal
import subprocess as sp
import sys
import threading
import time
from pathlib import Path

import resume_d as r

require = r.require
call = r.output
now = lambda: dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
G = 1024**3
finished = threading.Event()
started = None
error = []

def capacity():
    c,d = (shutil.disk_usage('/mnt/'+drive).free/G for drive in ['c','d'])
    require(c>1 and d>=35, f'Space safety stop C={c:.2f} D={d:.2f}')
    return round(c,2),round(d,2)

def sample():
    c,d=capacity()
    wsl=int(next(line.split()[1] for line in Path('/proc/meminfo').read_text().splitlines()
                 if line.startswith('MemAvailable:')))//1024
    windows=call('powershell.exe','-NoProfile','-NonInteractive','-Command',
                 '[int]((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1024)')
    print('MONITOR',now(),'C/D GiB',c,d,'Windows/WSL available MiB',windows,wsl,flush=True)
    if not started:
        return
    mem = r.docker('cat','/sys/fs/cgroup/memory.current')
    status=r.docker('mysql',*r.CLIENT,'-BN','-e',"""SELECT total,seq FROM t08_recovery.cursor_d;
    SHOW GLOBAL STATUS WHERE Variable_name IN ('Innodb_redo_log_capacity_resized','Innodb_log_waits',
      'Innodb_buffer_pool_wait_free','Innodb_rows_inserted','Innodb_data_written');""")
    logs=sp.run(['docker','logs','--since',str(int(started)),r.ID],stdout=sp.PIPE,stderr=sp.STDOUT,check=True)
    print('PROGRESS',int(time.time()-started),'sec memory MiB',int(mem)//1048576,
          'redo warnings',logs.stdout.count(b'MY-014084'),status.replace('\n',' '),flush=True)

def watch():
    try:
        while not finished.wait(30):
            sample()
    except Exception as exc:
        error.append(exc)
        os.kill(os.getpid(),signal.SIGINT)

def main():
    global started
    os.umask(0o077)
    require(sys.argv[1:]==['continue-approved'], 'Explicit approval required')
    obj,=json.loads(call('docker','inspect',r.ID))
    h=obj['HostConfig']
    require(obj['State']['Status']=='exited' and obj['Name']=='/matjari-t08-hiba-import'
        and h['NetworkMode']=='none' and not h['PortBindings'] and not h['AutoRemove']
        and obj['Path']=='mysqld' and obj['Args']==['--defaults-file=/etc/hiba.cnf','--super-read-only=OFF','--read-only=OFF']
        and any(m['Destination']=='/var/lib/mysql' and m.get('Name')=='matjari-t08-hiba-data' for m in obj['Mounts'])
        and not call('docker','ps','-q','--filter','volume=matjari-t08-hiba-data'), 'Wrong target/volume')
    require(Path('/mnt/d/DockerData/DockerDesktopWSL/disk/docker_data.vhdx').is_file(), 'D: disk missing')
    conf=r.PRIVATE/'hiba-admin.cnf'
    require(not conf.is_symlink() and conf.stat().st_uid==os.getuid() and conf.stat().st_mode&0o777==0o600,'Unsafe credential file')
    sample()
    print('Starting only dedicated importer',now(),flush=True)
    sp.run(['docker','start',r.ID],check=True)
    monitor=threading.Thread(target=watch,daemon=True)
    try:
        monitor.start()
        require(sp.check_output(['docker','exec',r.ID,'cat','/etc/hiba.cnf'])==
                (r.HERE/'hiba-replica.cnf.example').read_bytes(),'Wrong config')
        r.docker('sh','-ec','for i in $(seq 1 900); do if test -S /var/run/mysqld/hiba.sock; then exit 0; fi; sleep 2; done; exit 1')
        with conf.open('rb') as f:
            sp.run(['docker','exec','-i',r.ID,'sh','-ec','umask 077; cat > /var/run/mysqld/recover.cnf'],stdin=f,check=True)
        def mark(t):
            global started
            started=t
            print('FIRST_BATCH_UTC',now(),flush=True)
        with r.client() as db, r.seed() as stream:
            r.continuation(db,stream,mark)
    finally:
        finished.set()
        monitor.join(timeout=15)
        sp.run(['docker','stop','-t','-1',r.ID],check=True)
        print('Dedicated importer stopped',now(),flush=True)
        if error:
            raise error[0]

if __name__=='__main__':
    main()
