import { useCallback, useEffect, useState } from 'react';
import { Activity, CircleCheck, CircleX, Database, Gauge, Lock, PlugZap, Search, Server, ShoppingBag, Timer, TriangleAlert, Zap } from 'lucide-react';
import { useAuth } from '../auth/context';
import { apiRequest } from '../services/api';
import { Badge, Empty, PageHeading, PendingService, Stats } from '../ui/kit';
import { LineChart, Panel } from '../ui/charts';
import { dayTime } from '../ui/labels.js';

const POLL = 5000, STALE = 15000;
const measured = (value, digits = 0) => value == null ? 'Not measured' : Number(value).toLocaleString(undefined, { maximumFractionDigits: digits });
const percent = value => value == null ? 'Not measured' : `${measured(value * 100, 1)}%`;
const time = value => new Date(value).toLocaleTimeString();

// Asks again every five seconds while the tab is visible. A missing route (404) stops the timer.
function useLive(path, token) {
  const [state, setState] = useState({ loading: true }), [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer, stopped = false, active = false;
    async function ask() {
      clearTimeout(timer);
      if (active || document.hidden) return;
      active = true;
      const started = performance.now();
      try {
        const data = await apiRequest(path, { token, signal: controller.signal });
        setState({ data, at: Date.now(), took: performance.now() - started });
      } catch (error) {
        if (controller.signal.aborted) return;
        stopped = [401, 403, 404].includes(error.status);
        setState(current => ({ ...current, loading: false, error, checked: Date.now() }));
      } finally { active = false; }
      if (!controller.signal.aborted && !stopped) timer = setTimeout(ask, POLL);
    }
    const visible = () => { if (!document.hidden && !stopped) ask(); };
    document.addEventListener('visibilitychange', visible);
    ask();
    return () => { controller.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', visible); };
  }, [path, token, revision]);
  return [state, useCallback(() => setRevision(n => n + 1), [])];
}

const states = { up: ['Reachable', 'up'], down: ['Unreachable', 'down'], disabled: ['Turned off', ''] };
function Tile({ icon: Icon, name, value, tone = '', children }) {
  return <section className={`seller-card health-tile ${tone}`} aria-label={name}><Icon size={26} aria-hidden="true" /><div><p>{name}</p><strong>{value}</strong>{children}</div></section>;
}
function Service({ icon, name, value }) {
  const [words, tone] = states[value] || ['Not reported', ''];
  return <Tile icon={icon} name={name} value={words} tone={tone}>{!states[value] && <p>The API does not say yet</p>}</Tile>;
}

function Health({ state, retry }) {
  const { error, at, checked, took } = state;
  // A 503 still says which service is down. Never keep showing the answer from before a failure.
  const data = error ? error.details : state.data;
  if (state.loading) return <section className="seller-card health-tile" role="status" style={{ marginBottom: 24 }}>Checking the API…</section>;
  const up = !error && data?.success !== false, degraded = Boolean(error?.details?.checks);
  return <div className="health-grid">
    <Tile icon={up ? CircleCheck : CircleX} name="API" value={up ? 'API is responding' : degraded ? 'A service is down' : 'API is not healthy'} tone={up ? 'up' : 'down'}>{!up && <p>{error?.status ? error.message : 'No answer from the server'}</p>}</Tile>
    <Service icon={Database} name="MySQL" value={data?.checks?.mysql} />
    <Service icon={Zap} name="Redis" value={data?.checks?.redis} />
    <Tile icon={Timer} name="API answer time" value={up ? `${Math.round(took)} ms` : 'Not measured'}><p>Checked {time(checked || at)}. <button className="plain-button" onClick={retry}>Check now</button></p></Tile>
  </div>;
}

function Signals({ data }) {
  const { database, api, history = [] } = data;
  const series = [['Queries per second', 'queriesPerSecond', 1], ['Query latency, 95th percentile (ms)', 'latencyP95Ms', 1], ['Open connections', 'threadsConnected', 0], ['Lock waits', 'lockWaits', 0], ['Errors per second', 'errorsPerSecond', 2]];
  return <>
    {api && <><h2 className="signal-title">API</h2><Stats items={[
      { label: 'Requests per second', value: measured(api.requestsPerSecond, 1), detail: 'API traffic', icon: Server },
      { label: 'Latency p95 (ms)', value: measured(api.latencyP95Ms, 1), detail: '95 of 100 requests are faster', icon: Gauge },
      { label: 'Error rate', value: percent(api.errorRate), detail: 'Share of requests that failed', icon: TriangleAlert, tone: api.errorRate >= .05 ? 'bad' : '' },
      { label: 'Checkouts per minute', value: measured(api.checkoutsPerMinute, 1), detail: 'Completed orders', icon: ShoppingBag },
    ]} /></>}
    {database?.available ? <><h2 className="signal-title">Database</h2><Stats items={[
      { label: 'Queries per second', value: measured(database.queriesPerSecond, 1), detail: `${measured(database.transactionsPerSecond, 1)} transactions per second`, icon: Activity },
      { label: 'Query latency p95 (ms)', value: measured(database.latencyP95Ms, 1), detail: `${measured(database.errorsPerSecond, 2)} errors per second`, icon: Gauge },
      { label: 'Connections', value: measured(database.threadsConnected), detail: `Limit ${measured(database.maxConnections)}`, icon: PlugZap },
      { label: 'Lock waits', value: measured(database.lockWaits), detail: `Longest transaction ${measured(database.longestTransactionSeconds, 1)} s`, icon: Lock, tone: database.lockWaits > 0 ? 'wait' : '' },
      // Optional in contract C-04, so the card appears only once the API sends it.
      ...('deadlocks' in database ? [{ label: 'Deadlocks', value: measured(database.deadlocks), detail: 'Since the server started', icon: TriangleAlert, tone: database.deadlocks > 0 ? 'bad' : '' }] : []),
      { label: 'Buffer pool hits', value: percent(database.bufferPoolHitRate), detail: 'Pages read from memory', icon: Database },
    ]} />
      {history.length > 1 && <div className="signal-grid">{series.map(([name, key, digits]) => <Panel key={key} title={name}>{history.some(point => point[key] != null) ? <LineChart name={name} points={history.map(point => ({ label: time(point.t), value: point[key] }))} format={value => measured(value, digits)} /> : <Empty title="Not measured" text="The server does not report this value." />}</Panel>)}</div>}</>
      : <PendingService title="Database monitoring is not configured">The API answers, but it has no monitoring account for MySQL, so there are no database figures to show.</PendingService>}
  </>;
}

function Alerts({ state }) {
  const { data, error, at } = state;
  if (state.loading) return <Panel title="Alerts"><p role="status">Loading alerts…</p></Panel>;
  if (error && !data) return <Panel title="Alerts"><p role="alert" className="alert">{error.message}</p></Panel>;
  return <Panel title="Alerts" description={error ? undefined : data.firing ? `${data.firing} firing now` : 'Nothing is firing now'}>
    {error && <p role="alert" className="alert">Alerts could not be refreshed: {error.message}. The list below is from {time(at)}.</p>}
    {data.alerts.length ? <div className="seller-table-wrap"><table><thead><tr><th scope="col">Alert</th><th scope="col">State</th><th scope="col">Severity</th><th scope="col" className="num">Value</th><th scope="col">Opened</th><th scope="col">What to check</th></tr></thead>
      <tbody>{data.alerts.map(alert => <tr key={alert.id}><td><strong>{alert.rule.replaceAll('_', ' ')}</strong><small>{alert.condition}</small></td><td><Badge>{alert.state}</Badge></td><td><Badge tone={alert.severity === 'critical' ? 'bad' : 'wait'}>{alert.severity}</Badge></td><td className="num">{measured(alert.value, 2)}</td><td>{dayTime(alert.openedAt)}{alert.resolvedAt && <small>Resolved {dayTime(alert.resolvedAt)}</small>}</td><td style={{ minWidth: 260 }}>{alert.runbook}</td></tr>)}</tbody></table></div>
      : <Empty title="No alerts" text="No alert has been recorded." />}
  </Panel>;
}

const searchReasons = { unavailable: 'Elasticsearch does not answer', not_synchronized: 'The index was not compared with MySQL recently', disabled: 'Elasticsearch is not set up on this server' };
function SearchEngine({ data }) {
  const { active, reason, sync, counts, since } = data;
  return <><h2 className="signal-title">Product search</h2><Stats items={[
    { label: 'Answered by', value: active === 'elasticsearch' ? 'Elasticsearch' : 'MySQL', detail: reason ? searchReasons[reason] ?? reason : `Since ${time(since)}`, icon: Search, tone: reason && reason !== 'disabled' ? 'wait' : '' },
    ...(counts ? [{ label: 'Searches by Elasticsearch', value: measured(counts.elasticsearch), detail: 'Since the API started', icon: Zap },
      { label: 'Searches by MySQL', value: measured(counts.mysql), detail: 'Fallback and very short texts', icon: Database }] : []),
    ...(sync ? [{ label: 'Index', value: sync.synchronized ? 'Up to date' : 'Behind', detail: sync.checkedAt ? `Checked ${time(sync.checkedAt)}` : 'Not checked yet', icon: Timer, tone: sync.synchronized ? '' : 'wait' }] : []),
  ]} /></>;
}

export default function Monitoring() {
  const { token } = useAuth();
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), POLL); return () => clearInterval(timer); }, []);
  const [health, checkHealth] = useLive('/health');
  const [summary, checkSummary] = useLive('/admin/monitoring/summary', token);
  const [alerts, checkAlerts] = useLive('/admin/monitoring/alerts?page=1&pageSize=20', token);
  const [search, checkSearch] = useLive('/admin/monitoring/search', token);
  const missing = [summary, alerts].map(state => state.error?.status === 404);
  const sampled = Date.parse(summary.data?.sampledAt), stale = summary.data && now - sampled > STALE;
  const retry = () => { checkSummary(); checkAlerts(); checkSearch(); };
  return <>
    <PageHeading title="Monitoring" description="Health of the API and its database, checked every 5 seconds" />
    <Health state={health} retry={checkHealth} />
    {stale && <p className="notice warn" role="status">These figures are from {time(sampled)} and may be out of date.</p>}
    {missing.some(Boolean) && <PendingService title={missing.every(Boolean) ? 'Metrics and alerts are not connected yet' : missing[0] ? 'Metrics are not connected yet' : 'Alerts are not connected yet'} onRetry={retry}>
      The server does not report {missing.every(Boolean) ? 'query rate, latency, connections, locks or alerts' : missing[0] ? 'query rate, latency, connections or locks' : 'alerts'} yet. This page will show them, live, as soon as it does. No figures are estimated in the meantime.
    </PendingService>}
    {!missing[0] && (summary.loading ? <p role="status">Loading metrics…</p> : <>{summary.error && <p role="alert" className="alert">Metrics could not be refreshed: {summary.error.message}</p>}{summary.data && <Signals data={summary.data} />}</>)}
    {search.data && !search.error && <SearchEngine data={search.data} />}
    {!missing[1] && <Alerts state={alerts} />}
  </>;
}
