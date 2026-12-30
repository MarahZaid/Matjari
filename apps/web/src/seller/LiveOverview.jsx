import { Link } from 'react-router-dom';
import { Boxes, CircleAlert, ClipboardList, PackageOpen, Plus, Store } from 'lucide-react';
import { useAuth } from '../auth/context';
import { storeScope } from '../services/products.js';
import { useProductRequest } from '../services/useProductRequest.js';
import { RequestStatus } from '../components/ProductControls.jsx';
import { Badge, Empty, PageHeading, PaymentStatus, Price, Stats } from '../ui/kit.jsx';
import { Panel } from '../ui/charts.jsx';
import { day } from '../ui/labels.js';
import { useSeller } from './context';
import StoreRequired from './StoreRequired.jsx';

export default function LiveOverview() {
  const { tenant, tenantId, store, stores } = useSeller();
  return <><PageHeading title={store ? store.name : 'Overview'} description={store ? `${tenant.name}${store.status === 'active' ? '' : '. This store is suspended and hidden from shoppers.'}` : tenant.name}>
    {store && <><Link className="button secondary" to={`/stores/${store.slug}`}>View public page</Link><Link className="button" to="/seller/products?add=1"><Plus size={18} />Add product</Link></>}
  </PageHeading>{store ? <StoreOverview key={store.id} scope={storeScope(tenantId, store.id)} storeId={store.id} count={stores.length} /> : <StoreRequired />}</>;
}

const tally = (result, field) => result.data ? `${result.data[field].length}${result.data.nextCursor ? '+' : ''}` : result.error ? '—' : '…';

function StoreOverview({ scope, storeId, count }) {
  const { token } = useAuth();
  const waiting = useProductRequest(`${scope}/orders/count?status=pending`, token);
  const recent = useProductRequest(`${scope}/orders?limit=6`, token);
  const out = useProductRequest(`${scope}/inventory?stockStatus=OUT&limit=100`, token);
  const low = useProductRequest(`${scope}/inventory?stockStatus=LOW&limit=100`, token);
  const restock = [...(out.data?.items || []), ...(low.data?.items || [])];
  return <>
    <Stats items={[
      { label: 'Orders to confirm', value: waiting.data ? `${waiting.data.count}${waiting.data.more ? '+' : ''}` : waiting.error ? '—' : '…', detail: 'Waiting for your answer', icon: ClipboardList, tone: waiting.data?.count ? 'wait' : '' },
      { label: 'Out of stock', value: tally(out, 'items'), detail: 'Cannot be bought now', icon: PackageOpen, tone: out.data?.items.length ? 'bad' : '' },
      { label: 'Low stock', value: tally(low, 'items'), detail: 'Running out soon', icon: Boxes, tone: low.data?.items.length ? 'wait' : '' },
      { label: 'Stores', value: count, detail: 'In this business', icon: Store },
    ]} />
    <div className="split">
      <Panel title="Recent orders" action={<Link className="text-link" to="/seller/orders">All orders</Link>}>
        <RequestStatus result={recent} />
        {recent.data && (recent.data.orders.length ? <div className="seller-table-wrap short-key"><table>
          <thead><tr><th scope="col">Order</th><th scope="col">Customer</th><th scope="col">Placed</th><th scope="col">Order status</th><th scope="col">Payment</th><th scope="col" className="num">Total</th></tr></thead>
          <tbody>{recent.data.orders.map(order => <tr key={order.id}><td><Link className="text-link" to={`/seller/orders/${order.id}?storeId=${storeId}`}>#{order.id}</Link></td><td>{order.shippingName}</td><td className="date">{day(order.placedAt)}</td><td><Badge>{order.status}</Badge></td><td><PaymentStatus value={order.paymentStatus} /></td><td className="num"><Price value={order.total} currency={order.currency} /></td></tr>)}</tbody>
        </table></div> : <Empty title="No orders yet" text="New orders for this store will appear here." />)}
      </Panel>
      <Panel title="Needs restocking" action={<Link className="text-link" to="/seller/inventory">Inventory</Link>}>
        {[out, low].some(result => result.error) && <p className="alert" role="alert"><CircleAlert size={18} />Stock levels could not be loaded.</p>}
        {[out, low].some(result => result.loading) && <p role="status">Loading…</p>}
        {out.data && low.data && (restock.length ? <ul className="work-list">{restock.slice(0, 6).map(({ product, inventory, stockStatus }) => <li key={product.id}><span>{product.name}<small>{product.sku}</small></span><Badge tone={stockStatus === 'OUT' ? 'bad' : 'wait'}>{stockStatus === 'OUT' ? 'Out of stock' : `${inventory?.availableQuantity} left`}</Badge></li>)}</ul> : <Empty title="Stock looks good" text="No product in this store is low or out of stock." />)}
      </Panel>
    </div>
  </>;
}
