"""Print and cross-check the recorded evidence or a new full campaign."""
import json
import statistics
import sys
from pathlib import Path


def check(condition, label):
    if not condition:
        raise SystemExit('FAIL: ' + label)


def show(paths):
    seen = set()
    for path in paths:
        d = json.loads(path.read_text())
        print(path, d['startUTC'], d['finishUTC'])
        check(d['mysql'] == ['8.4.13','1','ROW','1','1','1','1'], 'server configuration')
        check(d['cleaned'] and all(n['containerAbsent'] and n['volumeAbsent']
                                   for n in d['cleaned']), 'cleanup')
        if path.name == 'partition-run.json':
            print('Only T06 completed on this attempt. The first health check failed.')
        elif path.name == 'dashboard-run.json':
            print('T09 completed. The following log export failed. See recovery rerun.')
        else:
            check(d.get('status') == 'PASS', 'incomplete run')
        for size in ['10000','100000']:
            if size not in d:
                continue
            part = d[size]
            print(size, part['distribution'], part['orderedHashes'])
            check(sum(part['distribution']) == int(size) and len(set(part['orderedHashes'])) == 1,
                  'projection mismatch')
            check(len(part['queries']) == 3, 'query count')
            for query, expected in zip(part['queries'], ['w2','w2,w3','w1,w2,w3,w4']):
                variants = query['variants']
                for table, v in variants.items():
                    print('EXPLAIN', query['sql'].format(table))
                    print(v['explain'], 'median / p95 us', v['medianUs'], v['p95Us'])
                    raw = v['samplesUs']
                    check(len(raw) == 30 and statistics.median(raw) == v['medianUs']
                          and sorted(raw)[28] == v['p95Us'], 'timings')
                check(variants['weekly']['explain'].split('\t')[3] == expected, 'partitions')
                check(variants['weekly']['output'] == variants['plain_products']['output'], 'results')
            seen.add(size)
        if 'recovery' in d:
            r = d['recovery']
            print(json.dumps(r, indent=2))
            check(r['recovered'] == r['intended'] == ['1\t135.00','2\t75.00','3\t60.00']
                  and r['damaged'][0] == '1\t1.00' and r['baseline'][0] == '1\t125.00', 'prices')
            start = r['schedule'][-1]['coordinate']
            stop, end = r['stopExclusive'], r['afterBadCommit']
            check(start[0] == stop[0] == end[0] and start[1] < stop[1] < end[1]
                  and len(r['schedule']) >= 2 and len(d['cleaned']) == 2, 'recovery boundaries')
            seen.add('recovery')
        if 'health' in d:
            h = d['health']
            for s in h:
                print(s['utc'], s['phase'], s['qps'], s['meanMs'], s['errors'],
                      s['connectionsPct'], s['waits'], s['alerts'])
            check(not h[0]['alerts'] and any('waits' in s['alerts'] and s['waits'] > 0 for s in h)
                  and not h[-1]['alerts'], 'alert lifecycle')
            seen.add('health')
        print('Cleanup', d['cleaned'])
    check(seen == {'10000','100000','recovery','health'}, 'missing evidence')
    print('PASS T06 T07 T09')


if __name__ == '__main__':
    folder = Path(__file__).resolve().parents[3] / 'docs/db102/p17'
    show([Path(p) for p in sys.argv[1:]] or [folder/'partition-run.json', folder/'dashboard-run.json', folder/'results.json'])
