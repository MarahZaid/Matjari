#!/usr/bin/env python3
"""Observe the already-running physical replica. Never start a channel or change a setting."""
import json, math, os, re, runpy, statistics, subprocess, sys, time
from pathlib import Path

a=runpy.run_path(str(Path(__file__).with_name('alaa-batch-e.py')))
SOURCE,BASE,DB,TABLE,SIZES,LAST,END,ABSENT,require,boundary,gtid=[a[k] for k in
    'SOURCE BASE DB TABLE SIZES LAST END ABSENT require boundary gtid'.split()]
UUID='9446c4a2-0482-11f2-bda9-8c5d2bc14825'
private=Path.home()/'t08-private'
state=private/'physical-7ac0b0ea6eb00cccf03406b3ee001fea0d4fc26a31aee79244dafd3ee650402e'
HEALTH=f"""SELECT @@server_uuid='{UUID}' AND @@server_id=8203 AND @@read_only AND @@super_read_only
 AND @@skip_networking AND CURRENT_USER()='root@localhost' AND @@gtid_mode='ON'
 AND EXISTS(SELECT 1 FROM performance_schema.replication_connection_status
 WHERE channel_name='t08' AND source_uuid='{SOURCE}' AND service_state='ON' AND last_error_number=0)
 AND EXISTS(SELECT 1 FROM performance_schema.replication_applier_status WHERE channel_name='t08' AND service_state='ON')
 AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_applier_status_by_worker WHERE channel_name='t08'
 AND (service_state<>'ON' OR last_error_number<>0)),@@global.gtid_executed"""
SAMPLE="""SELECT w.LAST_APPLIED_TRANSACTION,
 TIMESTAMPDIFF(MICROSECOND,c.LAST_QUEUED_TRANSACTION_START_QUEUE_TIMESTAMP,w.LAST_APPLIED_TRANSACTION_END_APPLY_TIMESTAMP),
 TIMESTAMPDIFF(MICROSECOND,w.LAST_APPLIED_TRANSACTION_ORIGINAL_COMMIT_TIMESTAMP,w.LAST_APPLIED_TRANSACTION_END_APPLY_TIMESTAMP)
 FROM performance_schema.replication_applier_status_by_worker w JOIN performance_schema.replication_connection_status c
 ON w.CHANNEL_NAME=c.CHANNEL_NAME AND w.LAST_APPLIED_TRANSACTION=c.LAST_QUEUED_TRANSACTION
 WHERE w.CHANNEL_NAME='t08' AND w.LAST_APPLIED_TRANSACTION<>''"""


def summary(rows):
    stats={}
    for size in sorted(set(SIZES)):
        values=sorted(x['queue_to_apply_us']/1000 for i,x in rows.items() if i and SIZES[i]==size)
        stats[size]=dict(n=len(values),expected=20)
        if values:
            stats[size].update(median_ms=statistics.median(values),
                p95_ms=values[math.ceil(.95*len(values))-1],max_ms=max(values))
    return stats


def main():
    require(sys.argv[1:] in (['--watch'],['--check']),'Use --check or --watch')
    os.umask(0o077)
    cid=(state/'container').read_text().strip()
    require(re.fullmatch('[0-9a-f]{64}',cid),'Missing candidate ID')
    d,=json.loads(subprocess.check_output(['docker','inspect',cid]))
    require(d['Name']=='/matjari-t08-hiba-physical-1' and d['State']['Running']
        and d['Config']['Labels']['matjari.t08.physical']==(state/'id').read_text().strip()
        and not d['HostConfig']['PortBindings'] and set(d['NetworkSettings']['Networks'])=={'matjari-t08-hiba-quarantine'}
        and any(m.get('Name')=='matjari-t08-hiba-physical-data' and m['Destination']=='/var/lib/mysql'
                for m in d['Mounts']),'Wrong candidate')
    cmd=['docker','exec','-i','-u','0:0',cid,'mysql','--no-defaults','--protocol=SOCKET',
         '--socket=/var/run/mysqld/hiba.sock','-uroot','--skip-reconnect','-BNr','--unbuffered']
    client=subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
    def query(q):
        client.stdin.write(q+"; SELECT 'end_t08';\n")
        client.stdin.flush()
        out=[]
        for line in client.stdout:
            if line=='end_t08\n': return out
            out.append(line.rstrip('\n'))
        raise SystemExit('Observer session ended unexpectedly')
    def health():
        ok,current=query(HEALTH)[0].split('\t')
        require(ok=='1' and re.fullmatch(SOURCE+r':1-\d+',current),'Check identity, channel or read-only seal')
        n=int(current.split('-')[-1])
        require(BASE<=n<=END,'Outside Batch E GTID range')
        return n
    def received(n):
        require(query(f"""SELECT GTID_SUBSET('{SOURCE}:{BASE+1}-{n}',RECEIVED_TRANSACTION_SET)
            FROM performance_schema.replication_connection_status WHERE channel_name='t08'""")==['1'],
                'Expected GTIDs missing from t08 received set')
    def status():
        txt=subprocess.check_output(cmd[:-2]+['-E','-e',"SHOW REPLICA STATUS FOR CHANNEL 't08'"],text=True)
        pairs=dict(re.findall(r'^\s*([A-Za-z_]+):[ \t]*(.*)$',txt,re.M))
        keys=['Replica_IO_Running','Replica_SQL_Running','Last_IO_Errno','Last_SQL_Errno','Seconds_Behind_Source','Source_UUID']
        return {k:pairs[k] for k in keys}
    try:
        require(health()==BASE and query('SELECT '+ABSENT)==['1'],'Unexpected baseline or schema collision')
        query(SAMPLE)
        initial=status()
        require(list(initial.values())==['Yes','Yes','0','0','0',SOURCE],'Initial status not clean')
        print('Batch E observer ready',boundary(BASE),flush=True)
        if sys.argv[1]=='--check': return
        folder=private/('batch-e-'+str(time.time_ns()))
        folder.mkdir(mode=0o700)
        print('Private evidence:',folder,flush=True)
        with (folder/'observations.jsonl').open('x',buffering=1) as out:
            def record(**kwargs):
                print(json.dumps(dict(observed_ns=time.time_ns(),**kwargs)),file=out)
            record(initial=initial,baseline=boundary(BASE))
            seen={}
            first=None
            deadline=time.monotonic()+1800
            previous=BASE
            while time.monotonic()<deadline:
                n=health()
                require(n>=previous and n<=LAST,'Unexpected GTID progression')
                previous=n
                if n>BASE:
                    for row in query(SAMPLE):
                        g,delay,raw=row.split('\t')
                        idx=int(g.rsplit(':',1)[-1])-BASE-3
                        if 0<=idx<len(SIZES) and g==gtid(idx) and idx not in seen:
                            require(int(delay)>=0,'Unexpected replica timestamp order')
                            seen[idx]=dict(seq=idx,gtid=g,queue_to_apply_us=int(delay),cross_clock_us=int(raw))
                            record(**seen[idx])
                            if idx and idx%5==0:
                                sample=status()
                                record(marker=idx,channel=sample)
                                require(list(sample.values())[:4]==['Yes','Yes','0','0'] and
                                        sample['Source_UUID']==SOURCE,'Channel changed during run')
                if n>=BASE+3 and first is None:
                    received(BASE+3)
                    first,=query(f'SELECT token FROM {TABLE} WHERE seq=0 AND item=1')
                    require(re.fullmatch('[0-9a-f]{32}',first),'Invalid marker')
                    record(first_token=first,gtid=gtid(0))
                    print('First marker visible:',gtid(0),first,flush=True)
                    # A zero-row statement inside a rollback-only transaction. No application tables.
                    test=subprocess.run(cmd+['-e',f'START TRANSACTION; UPDATE {TABLE} SET seq=seq WHERE 1=0; ROLLBACK'],
                                        capture_output=True,text=True)
                    require(test.returncode and 'ERROR 1290' in test.stderr and 'read-only' in test.stderr.lower(),
                            'Expected replica read-only rejection 1290')
                    record(read_only_error=1290)
                if n==LAST: break
                time.sleep(.1 if n>BASE else .4)
            else: raise SystemExit('Workload timeout. Preserve evidence.')
            received(LAST)
            tokens=a['check_rows'](query(a['VERIFY']))
            require(first==tokens[0] and health()==LAST,'Marker changed')
            proof=a['receipt'](tokens)
            stats=summary(seen)
            record(receipt=proof,marker_tokens=tokens,summary=stats,watermark=boundary(LAST))
            print('Replica queue-to-apply:',stats,flush=True)
            print('Give Alaa this receipt for cleanup:',proof,flush=True)
            deadline=time.monotonic()+1800
            while time.monotonic()<deadline:
                if health()==END and query('SELECT '+ABSENT)==['1']:
                    received(END)
                    final=status()
                    if list(final.values())==['Yes','Yes','0','0','0',SOURCE]:
                        record(final=final,gtid=boundary(END),schema_absent=True)
                        print('Cleanup replicated, both threads healthy, zero seconds behind:',boundary(END))
                        return
                time.sleep(1)
            raise SystemExit('Cleanup pending. Preserve evidence.')
    finally:
        client.stdin.close()
        client.wait(timeout=10)


if __name__=='__main__':
    main()
