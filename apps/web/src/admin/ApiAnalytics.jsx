import { useEffect, useState } from 'react';
import { Activity, ShoppingBag, Users } from 'lucide-react';
import { useAuth } from '../auth/context';
import { Empty, PageHeading, Stats } from '../seller/UI';
import { defaultRange, loadAnalytics, rangeError } from './analytics';

function Panel({ title, description, children }) {
  return <section className="seller-card">
    <div className="seller-card-heading"><div><h2>{title}</h2><p>{description}</p></div></div>
    {children}
  </section>;
}

function Breakdown({ rows, field }) {
  if (!rows.length) return <Empty text="No activity in this period." />;
  const peak = rows.reduce((max, row) => Math.max(max, row.count), 1);
  return <div className="admin-bars">{rows.map(row => (
    <div key={row[field]}>
      <span>{row[field].replaceAll('_', ' ')}</span>
      <div className="admin-track"><i style={{ width: `${100 * row.count / peak}%` }} /></div>
      <strong>{row.count.toLocaleString()}</strong>
    </div>
  ))}</div>;
}

function ActivityChart({ dailyEvents }) {
  const peak = Math.max(0, ...dailyEvents.map(day => day.count));
  if (!peak) return <Empty text="No events recorded for these dates." />;
  const points = dailyEvents.map(({ count }, index) => {
    const x = dailyEvents.length === 1 ? 300 : 600 * index / (dailyEvents.length - 1);
    return `${x},${150 - 150 * count / peak}`;
  }).join(' ');
  return <div className="activity-chart">
    <div className="activity-scale"><span>{peak.toLocaleString()}</span><span>0</span></div>
    <svg viewBox="0 -4 600 158" preserveAspectRatio="none" role="img" aria-label={`Daily event counts, peak ${peak}`}>
      <path d="M0 0H600 M0 75H600 M0 150H600" stroke="var(--border)" />
      {dailyEvents.length === 1
        ? <circle cx="300" cy="0" r="4" fill="currentColor" />
        : <polyline points={points} stroke="currentColor" strokeWidth="2.5" fill="none" vectorEffect="non-scaling-stroke" />}
    </svg>
    <div className="activity-dates"><span>{dailyEvents[0].date}</span>
      {dailyEvents.length > 1 && <span>{dailyEvents.at(-1).date}</span>}
    </div>
    <details><summary>Daily counts</summary>
      <dl>{dailyEvents.map(day => <div key={day.date}><dt>{day.date}</dt><dd>{day.count.toLocaleString()}</dd></div>)}</dl>
    </details>
  </div>;
}

const labels = { overview: 'Customers, orders and sales', events: 'Event types', trends: 'Daily activity' };

export function AnalyticsResults({ results, retry, signOut }) {
  const { overview, events, trends } = results;
  const denied = Object.values(results).find(item => [401, 403].includes(item.error?.status));
  if (denied) return <div className="admin-alert" role="alert">
    {denied.error.status === 401
      ? <>Your session expired. <button onClick={signOut}>Sign in again</button></>
      : 'Access denied. Analytics requires a platform administrator.'}
  </div>;

  const failed = Object.keys(labels).filter(key => results[key]?.error);
  const loading = Object.keys(labels).filter(key => !results[key]);
  const totals = overview?.data;
  return <>
    {failed.length > 0 && <div role="alert" className="admin-alert">
      <span>Could not load {failed.map(key => labels[key]).join(' · ')}.</span>
      <button onClick={retry}>Retry</button>
    </div>}
    {loading.length > 0 && <div className="admin-skeleton" role="status">
      Loading {loading.map(key => labels[key]).join(' · ')}…
      <div className="skeleton" />
    </div>}
    {(totals || events?.data) && <Stats items={[
      { label: 'New customers', value: totals?.totalCustomers.toLocaleString() ?? '—', detail: 'Registered in this period', icon: Users },
      { label: 'Total orders', value: totals?.totalOrders.toLocaleString() ?? '—', detail: 'All order statuses', icon: ShoppingBag },
      { label: 'Total events', value: events?.data?.totalEvents.toLocaleString() ?? '—', detail: 'All event types', icon: Activity }
    ]} />}
    {trends?.data && <Panel title="Daily activity" description="Events per calendar day">
      <ActivityChart dailyEvents={trends.data.dailyEvents} />
    </Panel>}
    <div className="admin-grid">
      {totals && <Panel title="Orders by status" description="Orders placed in this period">
        <Breakdown rows={totals.ordersByStatus} field="status" />
      </Panel>}
      {events?.data && <Panel title="Events by type" description="Platform activity">
        <Breakdown rows={events.data.eventsByType} field="eventType" />
      </Panel>}
    </div>
    {totals && <Panel title="Sales by currency" description="Non-cancelled order amounts, not confirmed payments.">
      {totals.salesByCurrency.length
        ? <dl>{totals.salesByCurrency.map(({ currency, totalSales }) =>
          <div key={currency}><dt>{currency}</dt><dd>{totalSales}</dd></div>)}</dl>
        : <Empty text="No non-cancelled orders in this period." />}
    </Panel>}
  </>;
}

function Report({ range, retry }) {
  const { token, signOut } = useAuth();
  const [results, setResults] = useState({});
  useEffect(() => {
    const controller = new AbortController();
    loadAnalytics(range, token, controller.signal, (section, result) => {
      setResults(current => ({ ...current, [section]: result }));
    });
    return () => controller.abort();
  }, [range, token]);
  return <AnalyticsResults results={results} retry={retry} signOut={signOut} />;
}

export default function ApiAnalytics() {
  const [range, setRange] = useState(defaultRange);
  const [draft, setDraft] = useState(range);
  const [revision, setRevision] = useState(0);
  const error = rangeError(draft);
  function apply(next) {
    setRange(next);
    setRevision(value => value + 1);
  }
  function reset() {
    const next = defaultRange();
    setDraft(next);
    apply(next);
  }
  return <div className="api-analytics">
    <PageHeading eyebrow="PLATFORM INSIGHTS" title="Analytics" description={`Showing ${range.from} through ${range.to}`} />
    <form className="seller-card admin-range" onSubmit={event => {
      event.preventDefault();
      if (!error) apply(draft);
    }}>
      <label>From<input type="date" value={draft.from} onChange={e => setDraft({ ...draft, from: e.target.value })} /></label>
      <label>Through<input type="date" value={draft.to} onChange={e => setDraft({ ...draft, to: e.target.value })} /></label>
      <button className="button" disabled={Boolean(error)}>Apply</button>
      <button type="button" onClick={reset}>Reset to 30 days</button>
      {error ? <p className="seller-error" role="alert">{error}</p> : <p>Choose up to 90 days, including both dates.</p>}
    </form>
    <Report key={revision} range={range} retry={() => apply(range)} />
  </div>;
}
