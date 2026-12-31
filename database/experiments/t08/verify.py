"""Offline T08 evidence checks and chart. No database or network access."""
import json
import math
import statistics
import sys
from pathlib import Path

base = Path(__file__).resolve().parents[3] / 'docs/db102/t08/evidence/local'
if len(sys.argv) > 1:
    base = Path(sys.argv[1])
if not __debug__:
    raise SystemExit('Run without -O to enable assertions')


def read(name):
    data = json.loads((base / (name + '.json')).read_text())
    assert data['localOnly'] and data['recorded']
    return data


def healthy(s):
    assert s['Replica_IO_Running'] == s['Replica_SQL_Running'] == 'Yes'
    assert s['Auto_Position'] == 1 and s['Executed_Gtid_Set']
    assert s['Last_IO_Errno'] == s['Last_SQL_Errno'] == 0


def checks(d, expected):
    left, right = d['checks']
    assert left == right and all(x['Checksum'] is not None for x in left)
    assert {x['Table'].split('.')[-1] for x in left} == set(expected)


proof = read('proof')
setup = proof['setup']
assert len(setup['versions']) == 2 and all(v.startswith('8.0.46') for v in setup['versions'])
assert len(setup['files']) == 11 and setup['dumpBytes'] > 0
assert setup['snapshot'] == setup['health']['Executed_Gtid_Set']
healthy(setup['health'])
healthy(proof['health'])
assert proof['writeRejected'] and proof['interruptionRecovered']
assert [(x['operation'], x['actual']) for x in proof['changes']] == [
    ('INSERT', 'one'), ('UPDATE', 'two'), ('DELETE', None)]
checks(proof, ['orders', 'products'])
print('1–2', setup['versions'], proof['health'], proof['checks'][0])

lag = read('lag')
healthy(lag['health'])
samples = lag['samples']
assert len(samples) == 60 and lag['elapsedMs'] >= 60000 and lag['writes'] > 0
assert all(abs(i*1000-x['elapsedMs']) < 1000 and x['visibleMs'] >= 0 for i, x in enumerate(samples))
assert [(x['rows'], x['batchSize'], x['commits']) for x in lag['updates']] == [(10000,10000,1),(10000,500,20)]
values = [s['visibleMs'] for s in samples]
print('3 median, p95, max ms', statistics.median(values), sorted(values)[56], max(values))
print('Catch-up ms', [u['catchUpMs'] for u in lag['updates']])

a, b = read('stale')['trials']
assert [a['policy'], b['policy']] == ['immediateReplica', 'primaryAfterWrite']
assert all(t['attempts'] == 1000 and t['missing'] == len(set(t['misses'])) for t in (a,b))
assert b['missing'] == 0
print('4 missing per 1000', a['missing'], b['missing'])
for mode in ('async', 'semi'):
    d = read(mode)
    assert d['semi'] == (mode == 'semi')
    assert d['rejoined'] and not d['divergence'] and d['executed'] and d['received']
    healthy(d['health'])
    checks(d, ['orders', 'products', 'inventory'])
    assert len(set(d['refs'])) == len(d['checkoutMs']) == 20 and d['newOrder'] not in d['refs']
    assert set(d['missing']) <= set(d['refs'])
    assert d['last']['status'] == ('ON' if d['semi'] else 'OFF')
    if d['semi']:
        assert int(d['last']['yes_tx']) > int(d['before']['yes_tx'])
        assert d['last']['no_tx'] == d['before']['no_tx']
    t = d['timelineMs']
    times = [t[k] for k in ('kill','fenced','detected','drained','approved','promoted','firstOrder')]
    assert times == sorted(times) and math.isclose(t['approved']-t['drained'], d['manualMs'])
    print('5–6', mode, 'missing',len(d['missing']), 'ms', t, 'rejoined', d['rejoined'])

pool = read('pool')['results']
assert [x['poolSize'] for x in pool] == [0,1,4,8]
assert all(x['requests'] == 200 and x['concurrent'] == 8 and
           math.isclose(x['requests']*1000/x['ms'], x['rps']) for x in pool)
print('7 requests/s', [round(x['rps'],2) for x in pool])
r = read('routing')
assert [r[k] for k in ('guestOrders','ownStore','otherTenant','staleStockRejected','checkout')] == [401,200,403,409,201]
assert r['immediateOrderVisible'] and r['detailParity'] and r['lagFallback']
assert r['routes']['replica'] == 2 and r['routes']['fallback'] == 1 and r['routes']['transactions'] > 0
print('8',r['routes'],'PASS')

# Plot the actual monotonic sample offsets. The visibility axis starts at zero.
top = max(2, 2*math.ceil(max(values)/2))
points = ' '.join(f"{60+s['elapsedMs']/100:.2f},{270-200*s['visibleMs']/top:.2f}" for s in samples)
svg = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 330" font-family="sans-serif" fill="#183044">',
       '<title>Local order visibility after commit, sampled once per second</title>',
       '<rect width="720" height="330" fill="#f8fafc"/>',
       '<text x="24" y="33" font-size="19" font-weight="bold">T08 · Local replica visibility after commit (ms)</text>']
for i in range(6):
    y = 270-40*i
    svg.append(f'<path d="M60 {y}H660" stroke="#ccd8df"/><text x="30" y="{y+5}">{top*i/5:g}</text>')
for i in range(7):
    svg.append(f'<text x="{60+i*100}" y="295" text-anchor="middle">{10*i}s</text>')
svg.extend([f'<polyline points="{points}" fill="none" stroke="#007b77" stroke-width="2.5"/>',
            '<text x="60" y="319" font-size="13">Elapsed workload time · 60 markers · includes polling and query overhead</text></svg>'])
chart = '\n'.join(svg)+'\n'
if (base/'lag.svg').exists():
    assert (base/'lag.svg').read_text() == chart
else:
    (base/'lag.svg').write_text(chart)
