"""Sample actual MySQL counters and render a self-refreshing offline HTML file."""
import time
from datetime import datetime, timezone

LIMITS = {'connectionsPct': 80, 'waits': 1, 'errors': 1, 'meanMs': 200}


def snapshot(db):
    raw = db.sql("""USE probe; SELECT qty INTO @observed FROM stock WHERE id=1; SELECT
      (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME='Questions'),
      (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME='Threads_connected'),
      @@max_connections, (SELECT COUNT(*) FROM performance_schema.data_lock_waits),
      SUM(COUNT_STAR), SUM(SUM_TIMER_WAIT), SUM(SUM_ERRORS)
      FROM performance_schema.events_statements_summary_by_digest
      WHERE SCHEMA_NAME='probe'""")
    return [time.monotonic(), *map(int,raw.split())]


def render(path, samples, finished=False):
    refresh = '' if finished else '<meta http-equiv="refresh" content="1">'
    html = f"""<!doctype html><meta charset=utf-8>{refresh}<title>Matjari · MySQL</title>
    <style>body{{background:#101c2a;color:#ebf4ff;font:17px system-ui;margin:5%}}
    table{{width:100%;border-collapse:collapse}}td,th{{text-align:left;padding:12px;border-bottom:1px solid #385063}}
    strong{{color:#ffb479}}b{{color:#68ecc9}}small{{color:#aebed0}}</style>
    <small>MATJARI / DB102 &nbsp; • &nbsp; DISPOSABLE MYSQL 8.4.13</small>
    <h1>Database health · {'Complete' if finished else 'Live'}</h1>
    <p>Alert at 1 lock wait, 1 SQL error per interval, 80% connections or 200 ms mean statement time.</p>
    <table><tr><th>UTC</th><th>Phase</th><th>Questions/s</th><th>Mean ms</th><th>Errors</th>
    <th>Connections %</th><th>Waits</th><th>State</th></tr>"""
    for sample in reversed(samples):
        html += '<tr>' + ''.join(f'<td>{sample[k]}</td>' for k in
            ['utc','phase','qps','meanMs','errors','connectionsPct','waits'])
        status = '<strong>ALERT · '+', '.join(sample['alerts'])+'</strong>' if sample['alerts'] else '<b>OK</b>'
        html += '<td>'+status+'</td></tr>'
    temp = path.with_suffix('.tmp')
    temp.write_text(html + '</table><p>Probe SQL latency and errors · server traffic includes observer. Latest sample first.</p>')
    temp.replace(path)


def monitor(db, work, hold):
    path = work / 'health.html'
    db.sql('CREATE DATABASE probe; CREATE TABLE probe.stock(id INT PRIMARY KEY, qty INT);'
           'INSERT INTO probe.stock VALUES(1,10)')
    samples = []
    previous = snapshot(db)

    def sample(phase):
        nonlocal previous
        time.sleep(0.8)
        current = snapshot(db)
        t, q, threads, limit, waits, n, timer, errors = current
        dt = t-previous[0]
        count = n-previous[5]
        if count <= 0:
            raise RuntimeError('Statement instrumentation unavailable')
        s = dict(utc=datetime.now(timezone.utc).strftime('%H:%M:%S'), phase=phase,
                 qps=round((q-previous[1])/dt, 2), meanMs=round((timer-previous[6])/count/1e9, 3),
                 errors=errors-previous[7], connectionsPct=round(100*threads/limit, 2),
                 waits=waits, counters=current[1:], seconds=round(dt, 5))
        s['alerts'] = [k for k,v in LIMITS.items() if s[k] >= v]
        samples.append(s)
        previous = current
        print(phase, s['utc'], 'waits', waits, s['alerts'] or 'OK', flush=True)
        render(path, samples)
        return s

    sample('Baseline')
    holder = db.background(f'USE probe; START TRANSACTION; SELECT * FROM probe.stock FOR UPDATE; SELECT SLEEP({hold}); ROLLBACK')
    for _ in range(12):
        if db.sql("SELECT COUNT(*) FROM performance_schema.data_locks WHERE OBJECT_SCHEMA='probe' AND LOCK_TYPE='RECORD'") != '0':
            break
        time.sleep(.1)
    else:
        raise RuntimeError('Lock holder unavailable')
    waiter = db.background('USE probe; START TRANSACTION; UPDATE probe.stock SET qty=qty-1 WHERE id=1; ROLLBACK')
    while holder.poll() is None:
        sample('Contention')
    if holder.returncode or waiter.wait(timeout=10):
        raise RuntimeError('Lock workload failed')
    sample('Released')
    sample('Recovered')
    if (samples[0]['alerts'] or not any('waits' in s['alerts'] for s in samples)
            or samples[-1]['alerts'] or db.sql('SELECT qty FROM probe.stock') != '10'):
        raise RuntimeError('Health transition failed')
    render(path, samples, True)
    return samples
