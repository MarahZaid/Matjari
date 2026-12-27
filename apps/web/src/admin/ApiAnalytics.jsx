import { useEffect, useState } from 'react';
import { Activity, ShoppingBag, Users } from 'lucide-react';
import { useAuth } from '../auth/context';
import { Empty, PageHeading, Stats } from '../ui/kit';
import { BarList, LineChart, Panel } from '../ui/charts';
import { defaultRange, loadAnalytics, rangeError } from './analytics';

function Breakdown({ rows, field }) {
  return rows.length ? <BarList rows={rows.map(row => [row[field], row.count])} /> : <Empty text="No activity in this period." />;
}

function ActivityChart({ dailyEvents }) {
  if (!dailyEvents.some(day => day.count)) return <Empty title="No activity" text="No events recorded for these dates." />;
  return <LineChart name="Daily event counts" points={dailyEvents.map(day => ({ label: day.date, value: day.count }))} tableTitle="Daily counts" />;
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
      <span>Could not load {failed.map(key => labels[key]).join(', ')}.</span>
      <button onClick={retry}>Retry</button>
    </div>}
    {loading.length > 0 && <div className="admin-skeleton" role="status">
      Loading {loading.map(key => labels[key]).join(', ')}…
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
        ? <dl className="figures">{totals.salesByCurrency.map(({ currency, totalSales }) =>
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
    <PageHeading title="Analytics" description={`Showing ${range.from} through ${range.to}`} />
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
