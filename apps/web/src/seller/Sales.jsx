import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Banknote, Calculator, ShoppingBag } from 'lucide-react';
import { useAuth } from '../auth/context';
import { storeScope, withQuery } from '../services/products.js';
import { useProductRequest } from '../services/useProductRequest.js';
import { fillDays, lastDays, periodError } from '../services/dates.js';
import { RequestStatus } from '../components/ProductControls.jsx';
import { Empty, PageHeading, PendingService, Stats } from '../ui/kit.jsx';
import { BarList, LineChart, Panel } from '../ui/charts.jsx';
import { useSeller } from './context';
import StoreRequired from './StoreRequired.jsx';

// Express answers an unknown route without a JSON error, unlike a missing store.
const missingRoute = error => error?.status === 404 && /^Request failed/.test(error.message);

export default function Sales() {
  const { store, tenantId } = useSeller();
  return <><PageHeading title="Sales" description={store && `What ${store.name} sold, in its original currency`} />{store ? <StoreSales key={store.id} scope={storeScope(tenantId, store.id)} /> : <StoreRequired />}</>;
}

function StoreSales({ scope }) {
  const { token } = useAuth();
  const [range, setRange] = useState(() => lastDays(30)), [draft, setDraft] = useState(range), [revision, setRevision] = useState(0);
  const problem = periodError(draft, 366);
  const result = useProductRequest(withQuery(`${scope}/analytics/sales`, range), token, revision);
  const choose = next => { setDraft(next); setRange(next); };
  if (missingRoute(result.error)) return <PendingService title="Sales reports are not connected yet" onRetry={() => setRevision(n => n + 1)}>
    This page is ready, but the server does not provide sales reports for a store yet, so there are no figures to show. Every order and its total is available under <Link className="text-link" to="/seller/orders">Orders</Link>.
  </PendingService>;
  return <>
    <form className="seller-card admin-range" onSubmit={event => { event.preventDefault(); if (!problem) setRange(draft); }}>
      <div className="segmented" role="group" aria-label="Period">{[7, 30, 90].map(days => { const period = lastDays(days); return <button type="button" key={days} aria-pressed={range.from === period.from && range.to === period.to} onClick={() => choose(period)}>{days} days</button>; })}</div>
      <label>From<input type="date" value={draft.from} onChange={e => setDraft({ ...draft, from: e.target.value })} /></label>
      <label>Through<input type="date" value={draft.to} onChange={e => setDraft({ ...draft, to: e.target.value })} /></label>
      <button className="button" disabled={Boolean(problem)}>Apply</button>
      {problem && <p className="seller-error" role="alert">{problem}</p>}
    </form>
    <RequestStatus result={result} onRetry={() => setRevision(n => n + 1)} />
    {result.data && <SalesReport report={result.data} />}
  </>;
}

export function SalesReport({ report }) {
  const [chosen, setChosen] = useState('');
  const totals = report.totals.find(row => row.currency === chosen) || report.totals[0];
  if (!totals) return <section className="seller-card"><Empty title="No orders in this period" text="Choose a longer period to look further back." /></section>;
  const { currency } = totals, only = rows => rows.filter(row => row.currency === currency), money = value => value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const top = only(report.topProducts);
  return <>
    {report.totals.length > 1 && <div className="segmented" role="group" aria-label="Currency" style={{ marginBottom: 16 }}>{report.totals.map(row => <button key={row.currency} aria-pressed={row.currency === currency} onClick={() => setChosen(row.currency)}>{row.currency}</button>)}</div>}
    <Stats items={[
      { label: `Order value (${currency})`, value: totals.grossSales, detail: 'Without cancelled orders', icon: Banknote },
      { label: `Paid (${currency})`, value: totals.paidSales, detail: 'Payment collected', icon: Banknote },
      { label: 'Orders', value: totals.orders.toLocaleString(), detail: `${totals.cancelledOrders.toLocaleString()} cancelled`, icon: ShoppingBag },
      { label: `Average order (${currency})`, value: totals.averageOrder ?? '—', detail: 'Without cancelled orders', icon: Calculator },
    ]} />
    <Panel title="Order value per day" description={`${currency}, without cancelled orders`}><LineChart name={`Order value per day in ${currency}`} points={fillDays(report, only(report.daily), row => Number(row.grossSales))} format={money} /></Panel>
    <div className="split">
      <Panel title="Best-selling products" description={`By units sold in ${currency}, without cancelled orders`}>{top.length ? <div className="seller-table-wrap"><table><thead><tr><th scope="col">Product</th><th scope="col" className="num">Units</th><th scope="col" className="num">Order value</th></tr></thead><tbody>{top.map(row => <tr key={row.productId}><td>{row.name}</td><td className="num">{row.units.toLocaleString()}</td><td className="num">{row.grossSales}</td></tr>)}</tbody></table></div> : <Empty text="No products sold in this period." />}</Panel>
      <Panel title="Orders by status" description="All currencies">{report.ordersByStatus.length ? <BarList rows={report.ordersByStatus.map(row => [row.status, row.count])} /> : <Empty text="No orders in this period." />}</Panel>
    </div>
  </>;
}
