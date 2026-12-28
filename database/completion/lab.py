#!/usr/bin/env python3
"""Private socket-only MySQL 8.4 lab. Never connects to an existing server."""
from __future__ import annotations
import argparse, collections, fcntl, hashlib, json, os, re, shutil, stat, subprocess, sys, time, uuid
from pathlib import Path
from generate import COLS, DIMENSIONS, FACTS, config, dimensions, facts, write_batch

ROOT=Path(__file__).resolve().parents[2]
SCHEMA="matjari_completion_lab"
CONTROL="matjari_completion_control"
ANALYSIS="matjari_completion_analysis"
GIB=1024**3
SAFE=re.compile(r"^/[a-zA-Z0-9_./-]+$")
def jwrite(path,obj):
    tmp=path.with_suffix(path.suffix+".tmp")
    tmp.write_text(json.dumps(obj,indent=2,default=str)+"\n"); tmp.replace(path)
def sha(path):
    with path.open("rb") as f: return hashlib.file_digest(f,"sha256").hexdigest()
def timed(fn):
    t=time.perf_counter(); value=fn(); return value,time.perf_counter()-t
def require(ok,message):
    if not ok: raise RuntimeError(message)
def commands(*names):
    for name in names: require(shutil.which(name),f"Missing local executable: {name}")
def resource(path):
    return {"disk_free_bytes":shutil.disk_usage(path).free,"cpu_count":os.cpu_count(),
            "platform":os.uname().sysname+" "+os.uname().release,
            "meminfo":Path("/proc/meminfo").read_text().splitlines()[:3]}
def env_for(path):
    return {"PATH":os.environ["PATH"],"HOME":str(path),"LC_ALL":"C","TZ":"UTC",
            "MYSQL_TEST_LOGIN_FILE":str(path/"no-login-file")}
def private_dir(path):
    require(path.is_absolute() and SAFE.fullmatch(str(path)) and len(str(path))<75,
            "Use a short absolute path containing letters, digits, / . _ - only")
    require(not path.is_symlink() and path.resolve()==path,"Symlinked lab path refused")
    if path.exists():
        s=path.stat(); require(s.st_uid==os.getuid() and stat.S_IMODE(s.st_mode)==0o700,"Lab must be owned by you, mode 700")
    else: path.mkdir(mode=0o700)
    return path

class Lab:
    def __init__(self,path,*,init=False,buffer_mb=256,restore=False):
        self.path=private_dir(path); self.buffer=buffer_mb; self.proc=None
        self.data=path/"data"; self.sock=path/"mysql.sock"; self.staging=path/"staging"; self.staging.mkdir(mode=0o700,exist_ok=True)
        self.marker=path/"identity.json"; self.log=path/"mysql.log"
        self.lock=(path/"lab.lock").open("a")
        fcntl.flock(self.lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if init:
            # Existing directory with arbitrary files must never be adopted.
            require(not self.marker.exists() and not self.data.exists() and set(p.name for p in path.iterdir()) <= {"lab.lock","staging"},"Fresh lab directory required")
            self.data.mkdir(mode=0o700)
            self.identity=str(uuid.uuid4())
            self.run(["mysqld","--no-defaults","--initialize-insecure",f"--datadir={self.data}",f"--log-error={self.log}"])
            jwrite(self.marker,{"identity":self.identity,"data":str(self.data),"buffer_mb":buffer_mb,"role":"restore" if restore else "source"})
        else:
            require(self.marker.is_file() and self.data.is_dir(),"Not an initialized completion lab")
            m=json.loads(self.marker.read_text()); require(m["data"]==str(self.data),"Data path mismatch")
            self.identity=m["identity"]; self.buffer=m["buffer_mb"]
    def run(self,args,*,input=None,stdin=None,stdout=None):
        if isinstance(input,str): input=input.encode()
        result=subprocess.run(args,input=input,stdin=stdin,stdout=stdout if stdout is not None else subprocess.PIPE,stderr=subprocess.PIPE,env=env_for(self.path))
        if result.returncode:
            raise RuntimeError(f"{args[0]} exit {result.returncode}: {result.stderr.decode(errors='replace')[-4000:]}")
        return result.stdout.decode(errors="replace") if result.stdout is not None else ""
    def client(self,program="mysql"):
        return [program,"--no-defaults","--protocol=SOCKET",f"--socket={self.sock}","--user=root","--skip-password"]
    def sql(self,sql,db=None,*,headers=False):
        args=self.client()+["--batch","--raw"]+([] if headers else ["--skip-column-names"])+([db] if db else [])
        return self.run(args,input=sql+"\n").strip()
    def check(self,marker=True):
        require(self.sql("SELECT CONCAT(@@skip_networking,'|',@@datadir)")=="1|"+str(self.data)+"/","Wrong server identity")
        require(self.sql("SELECT VERSION()").startswith("8.4."),"MySQL 8.4 required; no substitute engine")
        if marker: require(self.sql(f"SELECT token FROM {CONTROL}.identity")==self.identity,"Database identity mismatch")
    def start(self,new=False):
        require(self.proc is None,"Already started")
        args=["mysqld","--no-defaults",f"--datadir={self.data}",f"--socket={self.sock}",f"--pid-file={self.path/'mysqld.pid'}","--skip-networking","--mysqlx=OFF",
              f"--innodb-buffer-pool-size={self.buffer}M","--innodb-buffer-pool-dump-at-shutdown=OFF","--innodb-buffer-pool-load-at-startup=OFF","--innodb-flush-log-at-trx-commit=1","--sync-binlog=1","--binlog-format=ROW","--server-id=28102","--log-bin=binlog","--binlog-expire-logs-seconds=604800","--performance-schema=ON",
              f"--secure-file-priv={self.staging}",f"--log-error={self.log}"]
        self.proc=subprocess.Popen(args,env=env_for(self.path),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            for _ in range(180):
                require(self.proc.poll() is None,f"MySQL failed; see {self.log}")
                try:
                    self.check(marker=not new); return
                except RuntimeError as e:
                    if "exit" not in str(e): raise
                time.sleep(1)
            raise RuntimeError("MySQL startup timed out")
        except BaseException:
            self.stop(); raise
    def stop(self):
        if self.proc is not None:
            if self.proc.poll() is None:
                self.proc.terminate()
                try: self.proc.wait(timeout=120)
                except subprocess.TimeoutExpired: raise RuntimeError("MySQL shutdown still pending; inspect owned lab before retry")
            self.proc=None
    def bootstrap(self,cfg=None,restore=False):
        self.check(marker=False)
        self.sql(f"CREATE DATABASE {CONTROL}; CREATE TABLE {CONTROL}.identity(token CHAR(36) PRIMARY KEY); INSERT INTO {CONTROL}.identity VALUES ('{self.identity}');")
        if restore: return
        migrations=sorted((ROOT/"database/migrations").glob("0[01][0-9]_*.sql"))
        require([p.name[:3] for p in migrations]==[f"{i:03d}" for i in range(1,12)],"Review migrations before continuing (expected 001–011)")
        output=[]
        for p in migrations:
            sql=p.read_text()
            if p.name.startswith("001"): sql=sql.replace("matjari_shared",SCHEMA)
            output.append({"migration":p.name,"sha256":sha(p),"output":self.sql(sql,None if p.name.startswith("001") else SCHEMA)})
        jwrite(self.path/"schema-application.json",output)
        self.sql(f"CREATE TABLE {CONTROL}.assert_count(ok INT NOT NULL CHECK(ok=1)); CREATE TABLE {CONTROL}.progress(id INT PRIMARY KEY, config_json JSON NOT NULL, next_order BIGINT NOT NULL, dimensions_done BOOLEAN NOT NULL, elapsed DOUBLE NOT NULL); INSERT INTO {CONTROL}.progress VALUES (1,'{json.dumps(cfg)}',1,0,0);")
        self.check()
    def evidence(self):
        d=self.path/"evidence"; d.mkdir(exist_ok=True); return d
    def ddl(self):
        self.check()
        out=self.evidence()/"full-tested-schema.sql"
        with out.open("wb") as f:
            self.run(self.client("mysqldump")+["--no-data","--skip-comments","--set-gtid-purged=OFF","--no-tablespaces","--skip-add-drop-table","--databases",SCHEMA],stdout=f)
        return out
    def status(self):
        return self.sql("SHOW BINARY LOG STATUS").split("\t")[:2]
    def disk(self,min_bytes=GIB):
        require(shutil.disk_usage(self.path).free>=min_bytes,f"Disk guard: less than {min_bytes/GIB:.1f} GiB free")

def load_statement(lab,table,count):
    # Non-LOCAL LOAD DATA, strict SQL mode, no IGNORE and FK checks remain on.
    cols=",".join(COLS[table].split())
    path=lab.staging/(table+".tsv")
    return (f"LOAD DATA INFILE '{path}' INTO TABLE {SCHEMA}.{table} CHARACTER SET utf8mb4 "
            f"FIELDS TERMINATED BY '\\t' ESCAPED BY '\\\\' LINES TERMINATED BY '\\n' ({cols});\n"
            f"INSERT INTO {CONTROL}.assert_count VALUES (ROW_COUNT()={count});\n")

def load(lab,cfg):
    lab.check(); lab.disk(2*GIB)
    raw=lab.sql(f"SELECT config_json,next_order,dimensions_done,elapsed FROM {CONTROL}.progress WHERE id=1").split("\t")
    require(json.loads(raw[0])==cfg,"Resume config differs; use original seed/records/batch")
    next_id,done,previous=int(raw[1]),int(raw[2]),float(raw[3])
    # Advisory file lock covers the only supported loader; no other writers in this lab.
    ev=lab.evidence(); logfile=ev/"load-progress.jsonl"
    session="SET SESSION sql_mode='STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION'; SET SESSION foreign_key_checks=1; START TRANSACTION;\n"
    def one(stage,tables,rows,end):
        lab.disk(2*GIB); start=time.perf_counter(); counts=write_batch(lab.staging,tables,rows)
        generation=time.perf_counter()-start
        sql=session+"".join(load_statement(lab,t,counts[t]) for t in tables)
        # Atomic checkpoint in same transaction. Timings are kept separately; after a crash
        # the wall-clock report covers successful runs recorded, not interrupted work.
        sql+=f"DELETE FROM {CONTROL}.assert_count; UPDATE {CONTROL}.progress SET dimensions_done=1,next_order={end+1} WHERE id=1; COMMIT;"
        _,db_seconds=timed(lambda:lab.sql(sql,SCHEMA))
        spent=time.perf_counter()-start
        lab.sql(f"UPDATE {CONTROL}.progress SET elapsed=elapsed+{spent:.9f} WHERE id=1")
        rec={"stage":stage,"next_order":end+1,"counts":counts,"generation_s":generation,"database_load_s":db_seconds,"batch_elapsed_s":spent,"disk_free_bytes":shutil.disk_usage(lab.path).free}
        with logfile.open("a") as f: f.write(json.dumps(rec)+"\n")
        print(json.dumps(rec),flush=True)
        for t in tables: (lab.staging/(t+".tsv")).unlink()
    if not done:
        one("dimensions",DIMENSIONS,dimensions(),0); next_id=1
    for start in range(next_id,cfg["orders"]+1,cfg["batch_orders"]):
        end=min(start+cfg["batch_orders"]-1,cfg["orders"])
        one("facts",FACTS,facts(start,end,cfg["orders"],cfg["seed"]),end)
    report=verify(lab,cfg)
    report["resources"]=resource(lab.path)
    report["server"]=lab.sql("SELECT VERSION(),@@innodb_buffer_pool_size,@@innodb_page_size,@@log_bin,@@sync_binlog,@@innodb_flush_log_at_trx_commit",headers=True)
    lines=[json.loads(x) for x in logfile.read_text().splitlines()] if logfile.exists() else []
    # On ambiguous client failure the durable checkpoint is authoritative; timing can be incomplete.
    report["recorded_batch_seconds"]=sum(x["batch_elapsed_s"] for x in lines)
    report["recorded_database_seconds"]=sum(x["database_load_s"] for x in lines)
    report["recorded_loaded_rows"]=sum(sum(x["counts"].values()) for x in lines)
    report["recorded_fact_records"]=sum(x["counts"].get("orders",0)+x["counts"].get("events",0) for x in lines)
    report["complete_timing"]=report["recorded_fact_records"]==cfg["records"] and report["recorded_loaded_rows"]==sum(report["counts"].values())
    if report["recorded_database_seconds"]>0:
        report["recorded_rows_per_database_second"]=report["recorded_loaded_rows"]/report["recorded_database_seconds"]
    if report["complete_timing"] and report["recorded_batch_seconds"]>0:
        report["target_records_per_end_to_end_second"]=cfg["records"]/report["recorded_batch_seconds"]
    report["datadir_bytes"]=sum(p.stat().st_size for p in lab.data.rglob("*") if p.is_file())
    if cfg["records"]==1_000_000:
        # Scale observed current database footprint conservatively, including binlogs/overhead.
        factor=50
        projected=report["datadir_bytes"]*factor
        report["full_scale_estimate"]={"factor":factor,"projected_datadir_bytes_conservative":projected,
             "minimum_free_bytes_with_two_copy_headroom":projected*3+2*GIB,
             "estimated_batch_seconds":report["recorded_batch_seconds"]*factor if report["complete_timing"] else None,
             "note":"Linear upper planning heuristic including fixed overhead; not a measured 50M result. Additional backup/archive and index-rebuild capacity may be required."}
    jwrite(ev/"t03-load.json",report); lab.ddl()
    print(json.dumps(report,indent=2),flush=True)

def verify(lab,cfg):
    counts={t:int(lab.sql(f"SELECT COUNT(*) FROM {SCHEMA}.{t}")) for t in COLS}
    expected={"tenants":200,"users":50200,"tenant_memberships":200,"stores":200,"categories":200,"products":12000,"inventory":12000,"customers":50000,"customer_addresses":50000,"orders":cfg["orders"],"payments":cfg["orders"],"events":cfg["events"]}
    require(all(counts[k]==v for k,v in expected.items()),f"Count mismatch {counts}")
    checks={
       "order_totals":"""SELECT COUNT(*) FROM orders o LEFT JOIN (SELECT order_id,SUM(line_total) AS subtotal FROM order_items GROUP BY order_id) i ON i.order_id=o.id WHERE i.subtotal IS NULL OR o.subtotal<>i.subtotal OR o.total_amount<>o.subtotal+o.shipping_amount""",
       "item_scope_currency_math":"SELECT COUNT(*) FROM order_items i JOIN orders o ON o.id=i.order_id JOIN products p ON p.id=i.product_id WHERE i.tenant_id<>o.tenant_id OR i.store_id<>o.store_id OR i.tenant_id<>p.tenant_id OR i.store_id<>p.store_id OR i.currency<>o.currency OR i.currency<>p.currency OR i.line_total<>i.unit_price*i.quantity",
       "payment_totals_status":"SELECT COUNT(*) FROM orders o LEFT JOIN payments p ON p.order_id=o.id WHERE p.id IS NULL OR p.currency<>o.currency OR p.amount<>o.total_amount OR p.status<>CASE o.payment_status WHEN 'paid' THEN 'succeeded' WHEN 'failed' THEN 'failed' WHEN 'refunded' THEN 'refunded' ELSE 'pending' END",
       "payment_duplicates":"SELECT COUNT(*) FROM (SELECT order_id FROM payments GROUP BY order_id HAVING COUNT(*)<>1) d",
       "store_currency":"SELECT COUNT(*) FROM orders o JOIN stores s ON s.id=o.store_id WHERE o.tenant_id<>s.tenant_id OR o.currency<>s.currency",
       "inventory":"SELECT COUNT(*) FROM products p LEFT JOIN inventory i ON i.product_id=p.id WHERE i.product_id IS NULL OR i.tenant_id<>p.tenant_id OR i.store_id<>p.store_id OR i.reserved_quantity>i.quantity_on_hand",
       "events_scope":"SELECT COUNT(*) FROM events e LEFT JOIN stores s ON s.id=e.store_id LEFT JOIN customers c ON c.id=e.customer_id WHERE s.id IS NULL OR c.id IS NULL OR s.tenant_id<>e.tenant_id",
       "event_order_link":"SELECT COUNT(*) FROM events e LEFT JOIN orders o ON o.id=CAST(JSON_UNQUOTE(JSON_EXTRACT(e.metadata,'$.orderId')) AS UNSIGNED) WHERE e.event_type IN('purchase','order_cancelled') AND (o.id IS NULL OR o.tenant_id<>e.tenant_id OR o.store_id<>e.store_id OR o.customer_id<>e.customer_id OR (e.event_type='order_cancelled' AND o.status<>'cancelled'))",
       "missing_or_duplicate_purchase":"SELECT COUNT(*) FROM orders o LEFT JOIN (SELECT CAST(JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.orderId')) AS UNSIGNED) oid,COUNT(*) n FROM events WHERE event_type='purchase' GROUP BY oid) e ON e.oid=o.id WHERE e.n IS NULL OR e.n<>1",
       "missing_or_duplicate_cancellation":"SELECT COUNT(*) FROM orders o LEFT JOIN (SELECT CAST(JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.orderId')) AS UNSIGNED) oid,COUNT(*) n FROM events WHERE event_type='order_cancelled' GROUP BY oid) e ON e.oid=o.id WHERE (o.status='cancelled' AND (e.n IS NULL OR e.n<>1)) OR (o.status<>'cancelled' AND e.n IS NOT NULL)",
       "owner_membership":"SELECT COUNT(*) FROM tenants t LEFT JOIN tenant_memberships m ON m.tenant_id=t.id AND m.role='owner' WHERE m.user_id IS NULL"
    }
    violations={k:int(lab.sql(v,SCHEMA)) for k,v in checks.items()}
    require(not any(violations.values()),f"Integrity failures {violations}")
    distribution=lab.sql("SELECT CASE WHEN store_id<=20 THEN 'large' WHEN store_id<=60 THEN 'medium' ELSE 'small' END AS tier,COUNT(*) FROM orders GROUP BY tier",SCHEMA,headers=True)
    lab.sql("ANALYZE TABLE orders,order_items,payments,events,products",SCHEMA)
    footprint=lab.sql(f"SET SESSION information_schema_stats_expiry=0; SELECT table_name,table_rows,data_length,index_length FROM information_schema.tables WHERE table_schema='{SCHEMA}' ORDER BY table_name",headers=True)
    table_bytes={}
    for line in footprint.splitlines()[1:]:
        name,approx,data,index=line.split("\t"); table_bytes[name]={"approximate_rows":int(approx),"data_bytes":int(data),"index_bytes":int(index),"allocated_bytes_per_exact_row":(int(data)+int(index))/counts[name] if counts.get(name) else None}
    return {"config":cfg,"counts":counts,"integrity_violations":violations,"skew":distribution,"information_schema_footprint":table_bytes}

def cold(lab):
    lab.check(); ev=lab.evidence()
    result=[]
    selection=lab.sql("SELECT store_id,COUNT(*) AS n FROM orders GROUP BY store_id ORDER BY n,store_id",SCHEMA).splitlines()
    require(len(selection)>=2,"Need more than one populated store")
    for label,line in [("small",selection[0]),("large",selection[-1])]:
        s,n=map(int,line.split("\t"))
        lab.stop(); lab.start()
        q=f"SELECT currency,COUNT(*),SUM(total_amount) FROM orders WHERE tenant_id={s} AND store_id={s} AND placed_at >= '2026-01-01' AND placed_at < '2027-01-01' GROUP BY currency"
        pages=lambda:int(lab.sql("SHOW GLOBAL STATUS LIKE 'Innodb_buffer_pool_reads'").split("\t")[1])
        b=pages(); answer,elapsed=timed(lambda:lab.sql(q,SCHEMA)); a=pages()
        plan=lab.sql("EXPLAIN ANALYZE "+q,SCHEMA)
        result.append({"tier":label,"store":s,"orders":n,"query":q,"result":answer,"cold_wall_s":elapsed,"global_physical_buffer_reads_delta":a-b,"warm_explain_analyze":plan})
    jwrite(ev/"t03-cold.json",{"note":"Cold InnoDB pool (dump/load disabled), not OS page cache; global read delta includes background I/O. Plan follows measured cold query.","samples":result})
    print(json.dumps(result,indent=2),flush=True)

def partition(lab):
    lab.check(); lab.disk(2*GIB); ev=lab.evidence()
    require(lab.sql(f"SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name='{ANALYSIS}'")=="0","Partition analysis already exists; use a fresh lab or preserve existing evidence")
    base="""(id BIGINT UNSIGNED NOT NULL,event_time DATETIME(3) NOT NULL,tenant_id BIGINT UNSIGNED NULL,store_id BIGINT UNSIGNED NULL,customer_id BIGINT UNSIGNED NULL,event_type VARCHAR(70) NOT NULL,PRIMARY KEY(id,event_time)) ENGINE=InnoDB"""
    parts=["PARTITION p_before VALUES LESS THAN ('2026-01-01')"]+[f"PARTITION p{m:02d} VALUES LESS THAN ('2026-{m+1:02d}-01')" for m in range(1,12)]+["PARTITION p12 VALUES LESS THAN ('2027-01-01')","PARTITION p_future VALUES LESS THAN (MAXVALUE)"]
    partition_sql=" PARTITION BY RANGE COLUMNS(event_time) ("+",".join(parts)+")"
    lab.sql(f"CREATE DATABASE {ANALYSIS}; CREATE TABLE {ANALYSIS}.events_plain {base}; CREATE TABLE {ANALYSIS}.events_partitioned {base}{partition_sql};")
    timings={}
    for table in ("events_plain","events_partitioned"):
        _,t=timed(lambda:lab.sql(f"INSERT INTO {ANALYSIS}.{table} SELECT id,event_time,tenant_id,store_id,customer_id,event_type FROM {SCHEMA}.events ORDER BY id"))
        _,idx=timed(lambda:lab.sql(f"ALTER TABLE {ANALYSIS}.{table} ADD INDEX ix_time_type(event_time,event_type), ADD INDEX ix_scope_time_type(tenant_id,store_id,event_time,event_type)"))
        lab.sql(f"ANALYZE TABLE {ANALYSIS}.{table}")
        timings[table]={"load_seconds":t,"index_build_seconds":idx,"count":int(lab.sql(f"SELECT COUNT(*) FROM {ANALYSIS}.{table}"))}
    source_count=int(lab.sql(f"SELECT COUNT(*) FROM {SCHEMA}.events"))
    for table in timings:
        require(timings[table]["count"]==source_count,"Projection count mismatch")
        diff=lab.sql(f"SELECT COUNT(*) FROM {SCHEMA}.events e LEFT JOIN {ANALYSIS}.{table} p ON p.id=e.id AND p.event_time=e.event_time WHERE p.id IS NULL OR NOT(p.tenant_id<=>e.tenant_id AND p.store_id<=>e.store_id AND p.customer_id<=>e.customer_id AND p.event_type=e.event_type)")
        require(diff=="0","Projection differs from canonical source")
    qcases=[
        ("one_month","event_time >= '2026-06-01' AND event_time < '2026-07-01'","p06"),
        ("two_months","event_time >= '2026-06-01' AND event_time < '2026-08-01'","p06,p07"),
        ("scoped","tenant_id=1 AND store_id=1 AND event_time >= '2026-06-01' AND event_time < '2026-07-01'","p06"),
        ("unbounded","1=1",",".join(["p_before"]+[f"p{m:02d}" for m in range(1,13)]+["p_future"]))]
    comparisons=[]
    import statistics
    for name,predicate,expected in qcases:
        queries={table:f"SELECT event_type,COUNT(*) FROM {ANALYSIS}.{table} WHERE {predicate} GROUP BY event_type ORDER BY event_type" for table in timings}
        answers={t:lab.sql(q) for t,q in queries.items()}; require(len(set(answers.values()))==1,"Query result mismatch")
        plans={t:lab.sql("EXPLAIN "+q,headers=True) for t,q in queries.items()}
        plan=plans["events_partitioned"].splitlines(); header=plan[0].split("\t"); actual=plan[1].split("\t")[header.index("partitions")]
        require(set(actual.split(","))==set(expected.split(",")),f"Unexpected pruning: {actual}, expected {expected}")
        times={t:[] for t in queries}
        for i in range(9):
            for t in list(queries)[::(-1 if i%2 else 1)]:
                _,seconds=timed(lambda:lab.sql(queries[t]))
                if i>0: times[t].append(seconds*1000)
        comparisons.append({"case":name,"sql":queries,"result":answers["events_plain"],"partitions":actual,"explain":plans,"wall_ms":times,"median_ms":{t:statistics.median(v) for t,v in times.items()}})
    ddl=ev/"t06-tested-projection.sql"
    with ddl.open("wb") as f: lab.run(lab.client("mysqldump")+["--no-data","--skip-comments","--set-gtid-purged=OFF","--no-tablespaces","--skip-add-drop-table","--databases",ANALYSIS],stdout=f)
    result={"source_count":source_count,"lab_only":True,"load_and_index_build":timings,"comparisons":comparisons,
      "partition_rows":lab.sql(f"SELECT table_name,partition_name,table_rows,data_length,index_length FROM information_schema.partitions WHERE table_schema='{ANALYSIS}' ORDER BY table_name,partition_ordinal_position",headers=True),
      "note":"Equivalent analytics projection, not replacement for FK-bearing events. Timings include local CLI startup; warm medians, not endpoint latency."}
    jwrite(ev/"t06-partition.json",result); print(json.dumps(result,indent=2),flush=True)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("mode",choices=["resources","rehearse","resume","cold","partition","recovery","monitor","snapshot","archive","full-local"])
    p.add_argument("--lab",type=Path,required=True)
    p.add_argument("--records",type=int,default=1_000_000); p.add_argument("--seed",type=int,default=28102)
    p.add_argument("--batch-orders",type=int,default=5000); p.add_argument("--buffer-mb",type=int,default=256)
    p.add_argument("--rehearsal-evidence",type=Path); p.add_argument("--accept-local-full-load",action="store_true")
    p.add_argument("--backup-interval",type=int,default=3)
    a=p.parse_args(); path=a.lab.absolute()
    require(os.getuid()!=0,"Run as ordinary Ubuntu user, never sudo")
    require(64<=a.buffer_mb<=4096,"buffer pool must be 64..4096 MiB")
    if a.mode=="resources":
        print(json.dumps(resource(path if path.exists() else path.parent),indent=2)); return
    commands("mysqld","mysql","mysqldump")
    cfg=config(a.records,a.seed,a.batch_orders)
    fresh=a.mode in ("rehearse","full-local")
    if a.mode=="rehearse": require(a.records<=1_000_000,"Rehearsal limited to 1M")
    if a.mode=="full-local":
        require(a.records==50_000_000 and a.accept_local_full_load and a.rehearsal_evidence,"Requires explicit local 50M opt-in and actual 1M load evidence")
        e=json.loads(a.rehearsal_evidence.read_text())
        require(e["config"]["records"]==1_000_000 and not any(e["integrity_violations"].values()) and e["complete_timing"],"Successful actual rehearsal required")
        require(e["config"]["seed"]==a.seed and e["config"]["batch_orders"]==a.batch_orders,"Use same rehearsal config")
        require(shutil.disk_usage(path.parent).free>=e["full_scale_estimate"]["minimum_free_bytes_with_two_copy_headroom"],"Projected capacity unavailable; stop")
    if fresh: require(shutil.disk_usage(path.parent).free>=3*GIB,"Need at least 3 GiB available before initializing")
    lab=Lab(path,init=fresh,buffer_mb=a.buffer_mb)
    try:
        lab.start(new=fresh)
        if fresh: lab.bootstrap(cfg)
        if a.mode in ("rehearse","resume","full-local"): load(lab,cfg)
        elif a.mode=="cold": cold(lab)
        elif a.mode=="partition": partition(lab)
        elif a.mode=="recovery":
            from recovery import drill
            drill(lab,a.backup_interval)
        elif a.mode=="monitor":
            from recovery import monitor
            monitor(lab)
        elif a.mode in ("snapshot","archive"):
            from recovery import scheduled_job
            scheduled_job(lab,a.mode)
    finally:
        lab.stop()
        print("Private lab retained:",path,flush=True)
if __name__=="__main__": main()
