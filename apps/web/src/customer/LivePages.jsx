import { useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Banknote, ChevronRight, CircleCheck, Info, LogOut, Package, ShoppingBag, Trash2, UserRound } from 'lucide-react';

import { useAuth } from '../auth/context';
import { useCart } from '../context/CartContext';
import { shoppingApi } from '../services/shopping.js';
import { publicProduct, publicStore } from '../services/products.js';
import { EmptyState, Quantity } from '../components/Marketplace.jsx';
import { Monogram } from '../components/StoreBrand.jsx';
import { IllustrativeNote, OrderThumbs, ProductThumb } from '../components/ProductThumb.jsx';
import { orderedProduct, withoutPhoto } from '../components/productGallery.js';
import { Badge, Breadcrumb, Modal, OrderTimeline, Price } from '../ui/kit.jsx';
import { day, dayTime, orderStatuses, readable } from '../ui/labels.js';
import RemoteStatus from './RemoteStatus.jsx';
import { useRemote } from './useRemote.js';
import ApiAccount from './ApiAccount.jsx';

const amount = (value, currency) => `${value} ${currency}`;
// The cart sends no photo for a withdrawn product, even if the merchant uploaded one, so only lines on sale get a default.
const pictured = item => item.purchasable ? { id: item.productId, name: item.name } : null;

function AccountFrame({ title, breadcrumb, children }) {
    const { signOut } = useAuth();
    const navigate = useNavigate();
    return <div className="container page customer-page">
        {breadcrumb && <Breadcrumb items={breadcrumb} />}
        <h1>{title}</h1>
        <div className="customer-shell">
            <nav className="customer-nav" aria-label="Customer">
                <NavLink to="/account" end><UserRound size={18} />Profile and addresses</NavLink>
                <NavLink to="/account/orders"><Package size={18} />Orders</NavLink>
                <button onClick={() => { signOut(); navigate('/login', { replace: true }); }}><LogOut size={18} />Sign out</button>
            </nav>
            <div>{children}</div>
        </div>
    </div>;
}

export function LiveAccount() {
    return <AccountFrame title="Your account"><ApiAccount /></AccountFrame>;
}

// CART

function CartLine({ item }) {
    const { update, busy } = useCart();
    const product = publicProduct(item.productId);
    return <article className="cart-item">
        <Link className="cart-image" to={product} tabIndex={-1} aria-hidden="true"><ProductThumb image={item.primaryImage} product={pictured(item)} label /></Link>
        <div>
            <h3><Link to={product} dir="auto">{item.name}</Link></h3>
            <p>{amount(item.unitPrice, item.currency)} each</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                <Quantity value={item.quantity} busy={busy} max={item.purchasable ? item.availableQuantity : 0} onChange={next => update(item.productId, next)} />
                <button className="plain-button remove" disabled={busy} aria-label={`Remove ${item.name}`} onClick={() => update(item.productId, 0)}><Trash2 size={15} />Remove</button>
            </div>
        </div>
        <div className="cart-item-end"><strong><Price value={item.lineTotal} currency={item.currency} /></strong></div>
        {!item.purchasable && <p className="customer-error" role="alert">{item.availableQuantity > 0 ? `Only ${item.availableQuantity} left. Lower the quantity to continue.` : 'This product is no longer available. Remove it to continue.'}</p>}
    </article>;
}

const byStore = items => [...items.reduce((groups, item) => {
    const key = `${item.storeId}:${item.currency}`;
    return groups.set(key, [...(groups.get(key) || []), item]);
}, new Map()).entries()];

function Totals({ cart }) {
    return <dl className="totals-list">
        {(cart?.totals || []).map(total => <div key={total.currency}><dt>Subtotal ({total.currency})</dt><dd>{amount(total.amount, total.currency)}</dd></div>)}
        <div><dt>Shipping</dt><dd>Free</dd></div>
        {(cart?.totals || []).map(total => <div className="grand" key={total.currency}><dt>Total</dt><dd>{amount(total.amount, total.currency)}</dd></div>)}
    </dl>;
}

function SplitNote({ count }) {
    return count > 1 && <div className="checkout-info"><Info size={18} aria-hidden="true" /><p>You will get {count} orders, one for each store and currency.</p></div>;
}

function CartStore({ lines }) {
    const store = { id: lines[0].storeId, name: lines[0].storeName };
    return <section className="cart-store"><h2><Monogram store={store} className="monogram" /><Link to={publicStore(lines[0].storeSlug)}>{store.name}</Link></h2>{lines.map(item => <CartLine item={item} key={item.productId} />)}</section>;
}

export function LiveCart() {
    const { cart, items, refresh, loading, error } = useCart();
    const groups = byStore(items);
    if (!cart && loading) return <div className="container page"><h1>Your cart</h1><p role="status">Loading cart…</p></div>;
    if (!items.length && !error) return <div className="container page"><EmptyState heading="h1" title="Your cart is empty" message="Add something from any store and it will wait for you here."><Link className="button" to="/products">Browse products</Link></EmptyState></div>;
    return <div className="container page">
        <div className="page-heading"><h1>Your cart<span className="heading-count">{cart?.itemCount ?? ''}</span></h1></div>
        {error && <div className="alert"><p role="alert">{error}</p><button disabled={loading} onClick={refresh}>Retry</button></div>}
        {items.length > 0 && <div className="cart-layout">
            <div>
                {groups.map(([key, lines]) => <CartStore key={key} lines={lines} />)}
            </div>
            <aside className="cart-summary">
                <h2>Order summary</h2>
                <Totals cart={cart} />
                <SplitNote count={groups.length} />
                {cart.canCheckout ? <Link className="button" to="/checkout">Continue to checkout</Link> : <button className="button" disabled>Fix the items above to continue</button>}
                <Link className="text-link" to="/products">Continue shopping</Link>
            </aside>
        </div>}
    </div>;
}

// CHECKOUT. One idempotency key per attempt: an unresolved attempt is retried with the same key.

export function LiveCheckout() {
    const { token, session } = useAuth();
    const { cart, items, refresh, loading } = useCart();
    const navigate = useNavigate();
    const [revision, setRevision] = useState(0);
    const addresses = useRemote('/customer/addresses', token, revision);
    const storageKey = `matjari-checkout:${session.user.id}`;

    const [pending, setPending] = useState(() => {
        try {
            return JSON.parse(sessionStorage.getItem(storageKey));
        } catch {
            return null;
        }
    });

    const [selected, setSelected] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const lock = useRef(false);

    const list = addresses.data?.addresses || [];
    const addressId =
        pending?.addressId ||
        selected ||
        list.find(a => a.isDefault)?.id ||
        list[0]?.id ||
        '';
    const address = list.find(a => String(a.id) === String(addressId));

    async function submit(event) {
        event.preventDefault();

        if (lock.current || !addressId) return;
        if (!pending && !cart?.canCheckout) return;

        let placed = false;
        lock.current = true;
        setBusy(true);
        setError('');

        const intent = pending || {
            key: crypto.randomUUID(),
            addressId: String(addressId)
        };

        try {
            sessionStorage.setItem(storageKey, JSON.stringify(intent));
            setPending(intent);

            const result = await shoppingApi.checkout(token, intent.addressId, intent.key);

            sessionStorage.removeItem(storageKey);

            // The answer means the order is saved, so the shopper sees that now. The cart, which is empty on the server, is
            // read again meanwhile. The button stays locked until this page is gone: the order must not be sent twice.
            placed = true;
            navigate(`/checkout/confirmation/${result.checkoutReference}`, { replace: true, state: { placedOrders: result.orders.length } });
            refresh();
        } catch (e) {
            setError(e.message);

            // A definitive business rejection means the transaction was not committed.
            if ([400, 403, 404, 409].includes(e.status)) {
                sessionStorage.removeItem(storageKey);
                setPending(null);
                await refresh();
            }
            // For unknown outcomes, keep the same key.
        } finally {
            if (!placed) {
                lock.current = false;
                setBusy(false);
            }
        }
    }

    return <div className="container page customer-page">
        <Breadcrumb items={[['Cart', '/cart'], ['Checkout']]} />
        <h1>Checkout</h1>
        <ol className="checkout-steps" aria-label="Checkout progress"><li className="done">Cart</li><li aria-current="step">Delivery and payment</li><li>Confirmation</li></ol>
        <RemoteStatus result={addresses} onRetry={() => setRevision(n => n + 1)} />
        {pending && !busy && <p role="status" className="notice warn">We could not confirm your last attempt. Retry it before changing your cart; you will not be charged or sent the order twice.</p>}

        <form className="customer-checkout" onSubmit={submit}>
            <div>
                <section className="checkout-block">
                    <h2>Deliver to</h2>
                    <label>Shipping address
                        <select value={addressId} disabled={busy || Boolean(pending)} required={!pending} onChange={e => setSelected(e.target.value)}>
                            <option value="">Select an address</option>
                            {list.map(a => <option key={a.id} value={a.id}>{a.recipientName}, {a.line1}, {a.city}</option>)}
                        </select>
                    </label>
                    {addresses.data && !list.length && <p style={{ marginTop: 10 }}>You have no saved addresses yet. Add one to place this order.</p>}
                    {address && <address className="address-preview" style={{ marginTop: 12 }}><strong>{address.recipientName}</strong>{address.line1}{address.line2 && <><br />{address.line2}</>}<br />{address.city}, {address.country} {address.postalCode}</address>}
                    {!pending && <p style={{ marginTop: 10 }}><Link className="text-link" to="/account">Manage shipping addresses</Link></p>}
                </section>
                <section className="checkout-block">
                    <h2>Payment</h2>
                    <div className="pay-option"><Banknote size={22} aria-hidden="true" /><div><strong>Cash on delivery</strong><p>Pay when your order arrives. Each store collects its own payment.</p></div></div>
                </section>
                {error && <p className="customer-error" role="alert">{error}</p>}
            </div>

            <aside className="cart-summary">
                <h2>Order summary</h2>
                {items.map(item => <div className="summary-line" key={item.productId}><span className="line-product"><ProductThumb image={item.primaryImage} product={pictured(item)} /><span>{item.name} × {item.quantity}</span></span><span>{amount(item.lineTotal, item.currency)}</span></div>)}
                <IllustrativeNote products={items.filter(item => !item.primaryImage).map(pictured)} />
                {!items.length && <p>{loading ? 'Loading cart…' : 'Your cart is empty.'}</p>}
                {items.length > 0 && <Totals cart={cart} />}
                <SplitNote count={byStore(items).length} />
                <button className="button" disabled={busy || !addressId || (!pending && !cart?.canCheckout)}>
                    {busy ? 'Placing order…' : pending ? 'Retry checkout' : 'Place order'}
                </button>
                <p style={{ fontSize: 14 }}>Prices and stock are checked again when you place the order.</p>
            </aside>
        </form>
    </div>;
}

// ORDERS

function OrderRows({ orders }) {
    const { token } = useAuth();
    return <><div className="order-list">{orders.map(order => <Link className="order-row" key={order.id} to={`/account/orders/${order.id}`} aria-label={`View order ${order.id} from ${order.storeName}`}>
        <span className="order-summary"><OrderThumbs order={order} token={token} /><span><strong>{order.storeName}</strong><small>Order #{order.id}{order.itemCount > 1 && ` · ${order.itemCount} products`}</small></span></span>
        <span><small>{day(order.placedAt)}</small></span>
        <Badge>{order.status}</Badge>
        <span className="num"><Price value={order.total} currency={order.currency} /></span>
        <ChevronRight size={18} aria-hidden="true" />
    </Link>)}</div>
    <IllustrativeNote products={orders.flatMap(order => withoutPhoto(order.itemPreview))} /></>;
}

export function LiveOrders() {
    const { token } = useAuth();
    const [status, setStatus] = useState('');
    // The API returns only the next cursor, so earlier ones are kept to go back.
    const [cursors, setCursors] = useState(['']);
    const [revision, setRevision] = useState(0);
    const cursor = cursors.at(-1);
    const query = new URLSearchParams({ limit: '20' });
    if (status) query.set('status', status);
    if (cursor) query.set('cursor', cursor);
    const result = useRemote(`/customer/orders?${query}`, token, revision);
    const next = result.data?.nextCursor;

    return <AccountFrame title="Your orders">
        <div className="customer-filters"><label style={{ maxWidth: 240 }}>Order status
            <select value={status} onChange={e => { setStatus(e.target.value); setCursors(['']); }}>
                <option value="">All statuses</option>
                {orderStatuses.map(value => <option key={value} value={value}>{readable(value)}</option>)}
            </select>
        </label></div>
        {result.loading ? <div role="status"><span className="sr-only">Loading orders…</span><div className="skeleton" style={{ height: 280 }} /></div> : <RemoteStatus result={result} onRetry={() => setRevision(n => n + 1)} />}
        {result.data && (result.data.orders.length ? <OrderRows orders={result.data.orders} />
            : <EmptyState title={status ? `No ${status} orders` : 'No orders yet'} message={status ? 'Choose another status to see the rest.' : 'When you buy something, you can follow it here.'}>{!status && <Link className="button" to="/products">Browse products</Link>}</EmptyState>)}
        {(cursors.length > 1 || next) && <div className="shop-pager"><button disabled={cursors.length < 2 || result.loading} onClick={() => setCursors(list => list.slice(0, -1))}>Previous</button><button disabled={!next || result.loading} onClick={() => setCursors(list => [...list, next])}>Next</button></div>}
    </AccountFrame>;
}

const statusNote = {
    pending: 'The store has received your order and will confirm it soon.',
    confirmed: 'The store confirmed your order.',
    processing: 'The store is preparing your order. It can no longer be cancelled here.',
    shipped: 'Your order is on its way.',
    delivered: 'Your order was delivered.',
    cancelled: 'This order was cancelled. Nothing will be collected.'
};

export function LiveOrderDetails() {
    const { id } = useParams();
    const { token } = useAuth();
    const [revision, setRevision] = useState(0);
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState(null);
    const result = useRemote(`/customer/orders/${encodeURIComponent(id)}`, token, revision);
    const order = result.data?.order;

    async function cancel() {
        setBusy(true);
        try {
            await shoppingApi.cancelOrder(token, id);
            setMessage({ text: 'Your order was cancelled.' });
        } catch (e) {
            setMessage({ text: e.message, problem: true });
        } finally {
            // Read the order again either way: a refusal usually means its status moved on.
            setRevision(n => n + 1);
            setConfirming(false);
            setBusy(false);
        }
    }

    return <AccountFrame title={`Order #${id}`} breadcrumb={[['Orders', '/account/orders'], [`Order #${id}`]]}>
        {message && <p role={message.problem ? 'alert' : 'status'} className={message.problem ? 'alert' : 'notice good'}>{message.text}</p>}
        {result.status === 404 ? <EmptyState title="Order not found" message="It may belong to another account."><Link className="button" to="/account/orders">See your orders</Link></EmptyState> : <RemoteStatus result={result} onRetry={() => setRevision(n => n + 1)} />}
        {order && <>
            <div className="seller-row-actions" style={{ alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 24 }}>
                <Badge>{order.status}</Badge><span className="muted">{statusNote[order.status]}</span>
                {['pending', 'confirmed'].includes(order.status) && <button className="admin-link-danger" style={{ marginLeft: 'auto' }} disabled={busy} onClick={() => setConfirming(true)}>Cancel order</button>}
            </div>
            <OrderTimeline status={order.status} />
            <div className="order-columns">
                <section><h2>Items from {order.storeName}</h2>
                    {(order.items || []).map(item => <div className="order-line" key={item.productId}><span className="line-product"><ProductThumb image={item.primaryImage} token={token} product={orderedProduct(item)} /><span>{item.name}<br /><small>Quantity {item.quantity}</small></span></span><span>{amount(item.lineTotal, item.currency)}</span></div>)}
                    <IllustrativeNote products={withoutPhoto(order.items)} />
                    <dl className="totals-list order-totals"><div><dt>Subtotal</dt><dd>{amount(order.subtotal, order.currency)}</dd></div><div><dt>Shipping</dt><dd>{amount(order.shippingAmount, order.currency)}</dd></div><div className="grand"><dt>Total</dt><dd>{amount(order.total, order.currency)}</dd></div></dl>
                </section>
                <aside className="order-side">
                    <div><h2>Placed</h2><p>{dayTime(order.placedAt)}</p></div>
                    <div><h2>Delivery</h2><p>{order.shippingName}<br />{order.shippingAddress}</p></div>
                    <div><h2>Payment</h2>{order.payments?.length ? order.payments.map(payment => <p key={payment.id}>{readable(payment.method)}, {payment.status}<br />{amount(payment.amount, payment.currency)}</p>) : <p>{readable(order.paymentStatus)}</p>}</div>
                </aside>
            </div>
        </>}
        {confirming && <Modal title="Cancel this order?" size="narrow" onClose={() => setConfirming(false)}>
            <p>{order?.storeName} will stop preparing it and the items go back on sale. This cannot be undone.</p>
            <div className="seller-form-actions"><button onClick={() => setConfirming(false)}>Keep order</button><button className="button danger" disabled={busy} onClick={cancel}>{busy ? 'Cancelling…' : 'Cancel order'}</button></div>
        </Modal>}
    </AccountFrame>;
}

export function LiveConfirmation() {
    const { reference } = useParams();
    const { token } = useAuth();
    const [revision, setRevision] = useState(0);
    const result = useRemote(`/customer/checkouts/${encodeURIComponent(reference)}`, token, revision);
    const orders = result.data?.orders;
    // Checkout has just told how many orders it saved. Opened later or elsewhere, the page asks the server first.
    const { state } = useLocation(), count = orders?.length ?? ([403, 404].includes(result.status) ? 0 : state?.placedOrders ?? 0);
    return <div className="container page customer-page">
        {!count && <h1>Order confirmation</h1>}
        {count > 0 && <>
            <div className="confirmation-head"><CircleCheck size={44} strokeWidth={1.6} aria-hidden="true" /><h1>Thank you, your order is placed</h1><p>{count > 1 ? `You bought from ${count} stores or currencies, so there are ${count} orders to follow.` : 'The store will confirm it soon.'} Pay in cash when each delivery arrives.</p></div>
            {orders ? <OrderRows orders={orders} /> : <RemoteStatus result={result} onRetry={() => setRevision(n => n + 1)} />}
            <p style={{ marginTop: 14, fontSize: 14 }}>Checkout reference: {reference}</p>
        </>}
        {!count && <RemoteStatus result={result} onRetry={() => setRevision(n => n + 1)} />}
        <div className="button-row"><Link className="button" to="/account/orders">View my orders</Link><Link className="button secondary" to="/products"><ShoppingBag size={17} />Continue shopping</Link></div>
    </div>;
}
