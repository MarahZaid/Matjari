"""T07 and T09: run only through the guarded socket-only Lab."""
from __future__ import annotations
import datetime as dt
import json, re, shutil, subprocess, time
from pathlib import Path
from lab import ROOT,SCHEMA,Lab,commands,require,sha,jwrite,timed,env_for,GIB

def utc():
    return dt.datetime.now(dt.timezone.utc).isoformat()
def checksums(lab):
    tables=lab.sql("SHOW TABLES",SCHEMA).splitlines()
    require(tables and all(re.fullmatch(r"[a-z_]+",t) for t in tables),"Unexpected tables")
    counts={t:int(lab.sql(f"SELECT COUNT(*) FROM {t}",SCHEMA)) for t in tables}
    raw=lab.sql("CHECKSUM TABLE "+",".join(tables)+" EXTENDED",SCHEMA)
    checks=dict(line.split("\t") for line in raw.splitlines())
    require(len(checks)==len(tables) and all(v!="NULL" for v in checks.values()),"Unavailable checksums")
    return {"counts":counts,"checksums":checks}

def backup(lab,out,number):
    lab.check(); lab.disk(2*GIB)
    lab.sql("FLUSH BINARY LOGS")
    before=lab.status(); start=utc(); file=out/f"snapshot-{number}.sql"
    with file.open("xb") as f:
        _,elapsed=timed(lambda:lab.run(lab.client("mysqldump")+["--single-transaction","--quick","--source-data=2","--set-gtid-purged=OFF","--no-tablespaces","--hex-blob","--order-by-primary","--databases",SCHEMA],stdout=f))
    after=lab.status()
    require(before==after,"Unexpected writer or log rotation during backup; discard snapshot")
    # Inspect embedded consistent snapshot coordinate without reading entire dump.
    coord=None
    with file.open("rb") as f:
        for _ in range(100):
            line=f.readline().decode(errors="replace")
            if not line: break
            match=re.search(r"(?:SOURCE|MASTER)_LOG_FILE='([^']+)', (?:SOURCE|MASTER)_LOG_POS=(\d+)",line)
            if match: coord=[match.group(1),match.group(2)]; break
    require(coord==before,f"Dump coordinate {coord} differs from server {before}")
    return {"number":number,"started_at":start,"completed_at":utc(),"elapsed_s":elapsed,"bytes":file.stat().st_size,"sha256":sha(file),"file":file.name,"binlog":before[0],"position":int(before[1])}

def drill(lab,interval):
    commands("mysqlbinlog"); lab.check()
    require(1<=interval<=86400,"Backup interval must be 1..86400s")
    out=lab.path/"recovery"; out.mkdir(mode=0o700)
    ev=lab.evidence(); lab.disk(3*GIB)
    require(int(lab.sql("SELECT COUNT(*) FROM products",SCHEMA))>=2,"Seed the local lab first")
    settings=lab.sql("SELECT VERSION(),@@log_bin,@@binlog_format,@@sync_binlog,@@innodb_flush_log_at_trx_commit,@@binlog_expire_logs_seconds",headers=True)
    require(lab.sql("SELECT CONCAT(@@log_bin,'|',@@binlog_format,'|',@@sync_binlog,'|',@@innodb_flush_log_at_trx_commit)")=="1|ROW|1|1","Durability settings not as intended")
    # Repeated, genuine backup jobs, scheduled on a monotonic clock; never overlap.
    backups=[]; start=time.monotonic()
    for tick in range(2):
        time.sleep(max(0,start+tick*interval-time.monotonic()))
        b=backup(lab,out,tick+1); backups.append(b)
        jwrite(ev/"t07-scheduled-backups.json",{"interval_s":interval,"backups":backups})
        print(json.dumps(b),flush=True)
    baseline=checksums(lab); latest=backups[-1]
    old=lab.sql("SELECT id,price FROM products WHERE id IN(1,2) ORDER BY id",SCHEMA)
    # Controlled commits only. No workload is allowed on this lab.
    lab.sql("START TRANSACTION; UPDATE products SET price=price+1.25 WHERE id=1; COMMIT;",SCHEMA)
    lab.sql("START TRANSACTION; UPDATE products SET price=price+2.50 WHERE id=2; COMMIT;",SCHEMA)
    desired_time=utc(); boundary=lab.status()
    require(boundary[0]==latest["binlog"],"Log rotated: this single-segment rehearsal refuses incomplete chains")
    desired=lab.sql("SELECT id,price FROM products WHERE id IN(1,2) ORDER BY id",SCHEMA)
    require(desired!=old,"Good transactions did not change data")
    expected=checksums(lab)
    require(lab.status()==boundary,"Unexpected writes during verification")
    lab.sql("START TRANSACTION; UPDATE products SET price=1.00 WHERE id IN(1,2); COMMIT;",SCHEMA)
    incident_time=utc(); incident_monotonic=time.monotonic()
    bad=lab.sql("SELECT id,price FROM products WHERE id IN(1,2) ORDER BY id",SCHEMA)
    require(bad=="1\t1.00\n2\t1.00","Mistake not committed")
    end=lab.status(); require(end[0]==boundary[0] and int(end[1])>int(boundary[1]),"Unexpected binary log boundary")
    lab.sql("FLUSH BINARY LOGS")
    log_name=latest["binlog"]; require(re.fullmatch(r"binlog\.\d+",log_name),"Unexpected log filename")
    archive=out/log_name; shutil.copyfile(lab.data/log_name,archive)
    event_listing=ev/"t07-binlog-events.txt"
    # Human-readable event listing; only synthetic product modifications.
    with event_listing.open("wb") as f:
        lab.run(["mysqlbinlog","--no-defaults","--verify-binlog-checksum","--base64-output=DECODE-ROWS","-vv",f"--start-position={latest['position']}",f"--stop-position={end[1]}",str(archive)],stdout=f)
    replay=out/"replay.sql"
    with replay.open("wb") as f:
        lab.run(["mysqlbinlog","--no-defaults","--verify-binlog-checksum","--skip-gtids",f"--start-position={latest['position']}",f"--stop-position={boundary[1]}",str(archive)],stdout=f)
    require(replay.stat().st_size>0,"Empty replay")
    # Restore beside the source to an independent new datadir/socket. The source is not overwritten.
    require(sha(out/latest["file"])==latest["sha256"],"Snapshot checksum mismatch")
    lab.disk(2*GIB)
    restore=Lab(out/"restore",init=True,buffer_mb=lab.buffer,restore=True)
    try:
        restore.start(new=True); restore.bootstrap(restore=True); restore.check()
        with (out/latest["file"]).open("rb") as f:
            _,restore_s=timed(lambda:restore.run(restore.client(),stdin=f))
        restored,baseline_verify_s=timed(lambda:checksums(restore))
        require(restored==baseline,"Restored snapshot differs from source baseline")
        with replay.open("rb") as f:
            _,replay_s=timed(lambda:restore.run(restore.client(),stdin=f))
        actual,final_verify_s=timed(lambda:checksums(restore))
        require(actual==expected,"Recovered database does not match exact desired table counts/checksums")
        recovered=restore.sql("SELECT id,price FROM products WHERE id IN(1,2) ORDER BY id",SCHEMA)
        require(recovered==desired and recovered!=bad,"PITR result mismatch")
        rto=time.monotonic()-incident_monotonic
        result={"settings":settings,"backup_schedule_interval_s":interval,"backups":backups,
           "binary_log":{"name":log_name,"bytes":archive.stat().st_size,"sha256":sha(archive),"start_position":latest["position"],"exclusive_stop_position":int(boundary[1]),"bad_transaction_end":int(end[1]),"replay_sha256":sha(replay)},
           "before":old,"wanted":desired,"bad_committed":bad,"recovered":recovered,
           "snapshot_verified":restored,"desired_verified":expected,"recovered_verified":actual,
           "valid_commits_recovered":2,"valid_commits_lost":0,"desired_point_time":desired_time,"incident_time":incident_time,"validated_at":utc(),
           "measured_recovery_point_gap_s":(dt.datetime.fromisoformat(incident_time)-dt.datetime.fromisoformat(desired_time)).total_seconds(),
           "measured_incident_to_validated_restore_s":rto,"restore_s":restore_s,"baseline_verify_s":baseline_verify_s,"replay_s":replay_s,"final_verify_s":final_verify_s,
           "scope":"Local synthetic schema; no traffic/cutover/off-host transfer. Zero valid commits lost in this controlled drill, not a production RPO guarantee."}
        jwrite(ev/"t07-recovery.json",result); print(json.dumps(result,indent=2),flush=True)
    finally:
        restore.stop(); restore.lock.close()

def monitor(lab):
    commands("node","redis-server","redis-cli")
    lab.check(); ev=lab.evidence()
    script=ROOT/"apps/api/scripts/verify-db102-monitor.mjs"
    require((ROOT/"apps/api/node_modules/mysql2").is_dir(),"Run npm --prefix apps/api ci on Ubuntu first")
    sock=lab.path/"redis.sock"
    require(not sock.exists(),"Unexpected preexisting Redis socket")
    log=(lab.path/"redis.log").open("wb")
    proc=subprocess.Popen(["redis-server","--port","0","--unixsocket",str(sock),"--unixsocketperm","700","--dir",str(lab.path),"--save","","--appendonly","no"],env=env_for(lab.path),stdout=log,stderr=log)
    try:
        for _ in range(30):
            require(proc.poll() is None,"Local Redis exited")
            try:
                if lab.run(["redis-cli","-s",str(sock),"ping"]).strip()=="PONG": break
            except RuntimeError: pass
            time.sleep(1)
        else: raise RuntimeError("Redis did not start")
        job=subprocess.run(["node",str(script),str(lab.path)],env=env_for(lab.path),stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
        (ev/"t09-console.txt").write_bytes(job.stdout)
        print(job.stdout.decode(errors="replace"),flush=True)
        require(job.returncode==0,"Monitoring demonstration failed; see t09-console.txt")
    finally:
        if proc.poll() is None: proc.terminate(); proc.wait(timeout=30)
        log.close()

def archive_closed(lab):
    """Copy only closed private binlogs. Retain all copies; never purge source logs."""
    lab.check(); lab.disk(2*GIB)
    lab.sql("FLUSH BINARY LOGS")
    current=lab.status()[0]
    archive=lab.path/"binlog-archive"; archive.mkdir(mode=0o700,exist_ok=True)
    result=[]
    for src in sorted(lab.data.glob("binlog.*")):
        if not re.fullmatch(r"binlog\.\d+",src.name) or src.name>=current: continue
        destination=archive/src.name
        digest=sha(src)
        if destination.exists():
            require(sha(destination)==digest,"Existing archive differs; do not overwrite")
        else:
            require(shutil.disk_usage(archive).free>src.stat().st_size+GIB,"Archive disk guard")
            partial=destination.with_suffix(destination.suffix+".partial")
            require(not partial.exists(),"Incomplete prior archive; inspect manually")
            shutil.copyfile(src,partial)
            require(sha(partial)==digest,"Archive checksum failure")
            partial.replace(destination)
        result.append({"file":src.name,"bytes":src.stat().st_size,"sha256":digest})
    return result

def scheduled_job(lab,mode):
    """Timer-compatible one-shot jobs for the isolated, normally stopped lab."""
    lab.check()
    report={"mode":mode,"started_at":utc(),"lab_identity":lab.identity}
    if mode=="snapshot":
        dest=lab.path/"snapshots"/dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
        dest.mkdir(mode=0o700,parents=True,exist_ok=False)
        report["backup"]=backup(lab,dest,1)
        report["backup_directory"]=str(dest)
    report["closed_binlogs"]=archive_closed(lab)
    report["completed_at"]=utc()
    log=lab.evidence()/"t07-recurring-jobs.jsonl"
    with log.open("a") as f: f.write(json.dumps(report)+"\n")
    print(json.dumps(report,indent=2),flush=True)
