import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

import { useAuth } from '../auth/context';
import { useSeller } from './context';
import { shoppingApi } from '../services/shopping.js';
import { useRemote } from '../customer/useRemote.js';
import RemoteStatus from '../customer/RemoteStatus.jsx';
import { Badge, Empty, Modal, OrderTimeline, PageHeading, PaymentStatus, Price } from '../ui/kit.jsx';
import { day, dayTime, orderStatuses, readable } from '../ui/labels.js';
import { IllustrativeNote, OrderThumbs, ProductThumb } from '../components/ProductThumb.jsx';
import { orderedProduct, withoutPhoto } from '../components/productGallery.js';
import StoreRequired from './StoreRequired.jsx';

const transitions = {
    pending: ['confirmed', 'cancelled'],
    confirmed: ['processing', 'cancelled'],
    processing: ['shipped'],
    shipped: ['delivered'],
    delivered: [],
    cancelled: []
};

export function LiveSellerOrders() {
    const { store } = useSeller();
    return <><PageHeading title="Orders" description={store && `Orders placed with ${store.name}`} />{store ? <StoreOrders key={store.id} storeId={store.id} /> : <StoreRequired />}</>;
}

function StoreOrders({ storeId }) {
    const { token } = useAuth();
    const { tenantId } = useSeller();
    const [status, setStatus] = useState('');
    const [cursors, setCursors] = useState(['']);
    const [revision, setRevision] = useState(0);
    const cursor = cursors.at(-1);
    const query = new URLSearchParams({ limit: '20' });
    if (status) query.set('status', status);
    if (cursor) query.set('cursor', cursor);
    const result = useRemote(`/tenants/${tenantId}/stores/${storeId}/orders?${query}`, token, revision);
    const next = result.data?.nextCursor;

    return <section className="seller-card">
        <div className="seller-filters"><label>Status
            <select value={status} onChange={e => { setStatus(e.target.value); setCursors(['']); }}>
                <option value="">All statuses</option>
                {orderStatuses.map(value => <option key={value} value={value}>{readable(value)}</option>)}
            </select>
        </label></div>
        {result.loading ? <div className="admin-skeleton" role="status"><span className="sr-only">Loading orders…</span>{[1, 2, 3].map(i => <div className="skeleton" key={i} />)}</div> : <RemoteStatus result={result} onRetry={() => setRevision(n => n + 1)} />}
        {result.data && (result.data.orders.length ? <div className="seller-table-wrap short-key" tabIndex={0} role="region" aria-label="Orders"><table>
            <thead><tr><th scope="col">Order</th><th scope="col">Customer</th><th scope="col">Placed</th><th scope="col">Order status</th><th scope="col">Payment</th><th scope="col" className="num">Total</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{result.data.orders.map(order => <tr key={order.id}>
                <td><span className="order-summary"><strong>#{order.id}</strong><OrderThumbs order={order} token={token} /></span></td><td>{order.shippingName}</td><td className="date">{day(order.placedAt)}</td>
                <td><Badge>{order.status}</Badge></td><td><PaymentStatus value={order.paymentStatus} /></td>
                <td className="num"><Price value={order.total} currency={order.currency} /></td>
                <td className="num"><Link className="text-link" to={`/seller/orders/${order.id}?storeId=${storeId}`} aria-label={`View details of order ${order.id}`}>View details</Link></td>
            </tr>)}</tbody>
        </table></div> : <Empty title={status ? `No ${status} orders` : 'No orders yet'} text={status ? 'Choose another status to see the rest.' : 'New orders for this store will appear here.'} />)}
        {result.data && <IllustrativeNote products={result.data.orders.flatMap(order => withoutPhoto(order.itemPreview))} />}
        {(cursors.length > 1 || next) && <nav className="seller-pager" aria-label="Result pages"><span>Page {cursors.length}</span><div><button disabled={cursors.length < 2 || result.loading} onClick={() => setCursors(list => list.slice(0, -1))}>Previous</button><button disabled={!next || result.loading} onClick={() => setCursors(list => [...list, next])}>Next</button></div></nav>}
    </section>;
}

export function LiveSellerOrderDetails() {
    const { tenantId } = useSeller();
    const { id } = useParams();
    const [params] = useSearchParams();
    return <StoreOrderDetails key={`${tenantId}:${id}:${params.get('storeId')}`} />;
}

const questions = {
    cancelled: ['Cancel this order?', 'The reserved stock goes back on sale and the customer sees the order as cancelled. This cannot be undone.', 'Cancel order'],
    delivered: ['Mark as delivered?', 'This records the delivery and that the cash payment was collected.', 'Mark delivered']
};

function StoreOrderDetails() {
    const { token } = useAuth();
    const { tenantId, stores, storeId: current, loading } = useSeller();
    const { id } = useParams();
    const [params] = useSearchParams();
    const storeId = params.get('storeId') || current;
    const allowed = stores.some(store => store.id === storeId);
    const [revision, setRevision] = useState(0);
    const [busy, setBusy] = useState(false);
    const [asking, setAsking] = useState('');
    const [message, setMessage] = useState(null);
    const result = useRemote(allowed ? `/tenants/${tenantId}/stores/${storeId}/orders/${encodeURIComponent(id)}` : null, token, revision);
    const order = result.data?.order;

    async function update(status) {
        setBusy(true);
        try {
            await shoppingApi.updateOrderStatus(token, tenantId, storeId, id, status);
            setMessage({ text: `Order is now ${status}.` });
        } catch (e) {
            setMessage({ text: e.message, problem: true });
        } finally {
            setRevision(n => n + 1);
            setAsking('');
            setBusy(false);
        }
    }

    const steps = transitions[order?.status] || [];
    return <>
        <Link className="seller-back" to="/seller/orders"><ArrowLeft size={16} />Back to orders</Link>
        <PageHeading title={`Order #${id}`} description={order && `Placed ${dayTime(order.placedAt)} at ${order.storeName}`}>{order && <Badge>{order.status}</Badge>}</PageHeading>
        {message && <p role={message.problem ? 'alert' : 'status'} className={message.problem ? 'alert' : 'notice good'}>{message.text}</p>}
        {loading && <p role="status">Loading stores…</p>}
        {!loading && !allowed && <p role="alert" className="alert">This order does not belong to the selected business.</p>}
        <RemoteStatus result={result} onRetry={() => setRevision(n => n + 1)} />
        {order && <>
            {order.status !== 'cancelled' && <section className="seller-card panel-pad" style={{ paddingBottom: 0 }}><OrderTimeline status={order.status} /></section>}
            <div className="seller-detail-grid">
                <section className="seller-card">
                    <div className="seller-card-heading"><h2>Items</h2></div>
                    <div className="seller-table-wrap"><table>
                        <thead><tr><th scope="col">Product</th><th scope="col" className="num">Quantity</th><th scope="col" className="num">Unit price</th><th scope="col" className="num">Amount</th></tr></thead>
                        <tbody>{(order.items || []).map(item => <tr key={item.productId}><td><div className="seller-product-cell"><ProductThumb image={item.primaryImage} token={token} product={orderedProduct(item)} />{item.name}</div></td><td className="num">{item.quantity}</td><td className="num">{item.unitPrice ?? '—'}</td><td className="num">{item.lineTotal}</td></tr>)}</tbody>
                    </table></div>
                    <IllustrativeNote products={withoutPhoto(order.items)} />
                    <dl className="totals-list seller-totals"><div><dt>Subtotal</dt><dd>{order.subtotal} {order.currency}</dd></div><div><dt>Shipping</dt><dd>{order.shippingAmount} {order.currency}</dd></div><div className="grand"><dt>Total</dt><dd>{order.total} {order.currency}</dd></div></dl>
                </section>
                <div className="seller-detail-side">
                    <section className="seller-card"><h2>Next step</h2>
                        {steps.length ? <div className="seller-status-actions">{steps.map(status => <button key={status} className={status === 'cancelled' ? 'admin-link-danger' : 'button'} disabled={busy} onClick={() => questions[status] ? setAsking(status) : update(status)}>{status === 'cancelled' ? 'Cancel order' : `Mark ${status}`}</button>)}</div> : <p>This order is finished.</p>}
                    </section>
                    <section className="seller-card"><h2>Deliver to</h2><p>{order.shippingName}<br />{order.shippingAddress}</p></section>
                    <section className="seller-card"><h2>Payment</h2>{order.payments?.length ? order.payments.map(payment => <div key={payment.id}><PaymentStatus value={payment.status} /><p>{readable(payment.method)}, {payment.amount} {payment.currency}</p></div>) : <PaymentStatus value={order.paymentStatus} />}</section>
                </div>
            </div>
        </>}
        {asking && <Modal title={questions[asking][0]} size="narrow" onClose={() => !busy && setAsking('')}>
            <p>{questions[asking][1]}</p>
            <div className="seller-form-actions"><button disabled={busy} onClick={() => setAsking('')}>Go back</button><button className={`button ${asking === 'cancelled' ? 'danger' : ''}`} disabled={busy} onClick={() => update(asking)}>{busy ? 'Saving…' : questions[asking][2]}</button></div>
        </Modal>}
    </>;
}
