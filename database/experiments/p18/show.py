"""Validate P18 measurements and print live-evaluation evidence without a database."""
import json
import statistics
import sys
from pathlib import Path

from measure import INDEX, NEWEST, QUERIES, require

root = Path(__file__).resolve().parents[3]
path = Path(sys.argv[1]) if len(sys.argv)>1 else root/'docs/db102/p18/results.json'
d = json.loads(path.read_text())
require(d['status']=='PASS' and d['mysql'][0]=='8.4.13', 'Incomplete run')
require(len(d['cleaned'])==1 and all(d['cleaned'][0][k] for k in ('volumeAbsent','containerAbsent')), 'Cleanup')
require(d['dataset']['products']==100000 and d['dataset']['seed']==28102,'Dataset')
require(d['indexDDL']==(root/'database/migrations/010_proposed_products_store_newest_index.sql').read_text(), 'Index definition')
if 'before' in d:
    index = d
else:
    index = json.loads((root/'docs/db102/p18/index.json').read_text())
    require(index['status']=='PASS' and all(index[key]==d[key] for key in
            ('dataset','schemaSHA256','image','indexDDL')), 'Campaign inputs')
    require(index['cleaned'][0]['volumeAbsent'] and index['cleaned'][0]['containerAbsent'], 'T02 cleanup')
ranking = d['ranking']
require(sum(r['totalPs'] for r in ranking) <= ranking[0]['wallSeconds']*1e12,'Elapsed time')
require(len({r['digest'] for r in ranking})==len(ranking)==len(QUERIES)>=10, 'Missing digests')
require(sorted(ranking,key=lambda r:(-r['avgPs'],r['digest']))==ranking,'Order')
require({r['sql'] for r in ranking}==set(QUERIES.values()),'Workload')
print(d['rankingSQL'])
for i,r in enumerate(ranking,1):
    require(r['calls']==7 and not r['errors'] and r['meanMs']==r['avgPs']/1e9
            and r['examinedTotal']/7==r['examinedPerCall'],'Counters')
    require(0 < r['avgPs'] <= r['maxPs'] <= r['totalPs'] and
            abs(r['totalPs']/7-r['avgPs']) <= 1_000_000, 'Invalid timer')
    print(f"{i:2} {r['name']:20} {r['meanMs']:9.3f} ms {r['examinedPerCall']:10.1f} examined")
for i,r in enumerate(ranking[:10],1):
    require('actual time' in r['plan'],r['name'])
    print('\n',i,r['digest'],'\nEXPLAIN ANALYZE',r['sql'],'\n',r['plan'])
before,after = index['before'],index['after']
require(before['page']==after['page'] and len(before['page'].splitlines())==21,'Page mismatch')
require(len({arm[k] for arm in (before,after) for k in ('beforeSHA256','afterSHA256')})==1,'Data changed')
require(set(after['allocatedBytes'])-set(before['allocatedBytes'])=={INDEX},'Index absent')
for name,arm in [('before',before),('after',after)]:
    r = arm['read']
    require(r['sql']==NEWEST and r['calls']==15 and r['errors']==0 and
            r['avgPs']/1e9==r['meanMs'] and r['examinedTotal']/15==r['examinedPerCall'],'Read')
    print(name,r['meanMs'],'ms',r['examinedPerCall'],'examined',arm['allocatedBytes'].get(INDEX,0),'bytes')
    print(r['plan'])
    for kind in ['insert','toggle']:
        w = arm[kind]
        require(w['sql']==before[kind]['sql'] and len(w['samplesUs'])==7 and
                w['medianMs']==statistics.median(w['samplesUs'])/1000,kind)
        print(kind,w['medianMs'],'ms / 500 rows')
print('PASS T01 T02',d['cleaned'])
