import {
    useEffect,
    useRef,
    useState
} from 'react';

import {
    Link,
    NavLink,
    useNavigate,
    useParams
} from 'react-router-dom';

import { useAuth } from '../auth/context';
import { useCart } from '../context/CartContext';
import { apiRequest } from '../services/api.js';
import { shoppingApi } from '../services/shopping.js';

import './customer.css';

const statuses = [
    'pending',
    'confirmed',
    'processing',
    'shipped',
    'delivered',
    'cancelled'
];

const amount = (value, currency) =>
    `${value} ${currency}`;

const emptyAddress = {
    label: 'Home',
    recipientName: '',
    line1: '',
    city: '',
    country: ''
};

export function useRemote(path, token, revision = 0) {
    const key = JSON.stringify([path, token, revision]);

    const [result, setResult] = useState(null);

    useEffect(() => {
        if (!path || !token) return;

        const controller = new AbortController();

        apiRequest(path, {
            token,
            signal: controller.signal
        })
            .then(data => {
                if (!controller.signal.aborted) {
                    setResult({ key, data });
                }
            })
            .catch(error => {
                if (!controller.signal.aborted) {
                    setResult({ key, error: error.message });
                }
            });

        return () => controller.abort();
    }, [path, token, key]);

    return result?.key === key
        ? result
        : { loading: Boolean(path && token) };
}

export function RemoteStatus({ result }) {
    if (result.loading) {
        return <p role="status">Loading…</p>;
    }

    if (result.error) {
        return (
            <p className="customer-error" role="alert">
                {result.error}
            </p>
        );
    }

    return null;
}

function Frame({ title, children }) {
    return (
        <div className="container page customer-page">
            <span className="eyebrow">MATJARI · CUSTOMER</span>

            <h1>{title}</h1>

            <nav className="customer-nav">
                <NavLink to="/account" end>
                    My account
                </NavLink>

                <NavLink to="/account/orders">
                    My orders
                </NavLink>

                <NavLink to="/cart">
                    Shopping bag
                </NavLink>
            </nav>

            {children}
        </div>
    );
}

// CUSTOMER PROFILE

function Profile() {
    const { token, session } = useAuth();

    const [revision, setRevision] = useState(0);
    const result = useRemote(
        '/customer/profile',
        token,
        revision
    );

    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);

    async function save(event) {
        event.preventDefault();

        const form = new FormData(event.currentTarget);

        setBusy(true);

        try {
            await shoppingApi.updateProfile(token, {
                phone: form.get('phone') || null
            });

            setMessage('Profile saved successfully');
            setRevision(n => n + 1);
        } catch (e) {
            setMessage(e.message);
        } finally {
            setBusy(false);
        }
    }

    return (
        <section className="customer-card">
            <h2>Personal information</h2>

            <RemoteStatus result={result} />

            {result.data && (
                <form
                    key={revision}
                    className="customer-fields"
                    onSubmit={save}
                >
                    <label>
                        Name

                        <input
                            value={session.user.fullName || ''}
                            readOnly
                        />
                    </label>

                    <label>
                        Email

                        <input
                            value={session.user.email || ''}
                            readOnly
                        />
                    </label>

                    <label>
                        Phone

                        <input
                            name="phone"
                            type="tel"
                            maxLength={30}
                            defaultValue={
                                result.data.profile?.phone ??
                                result.data.customer?.phone ??
                                ''
                            }
                        />
                    </label>

                    <button className="button" disabled={busy}>
                        Save profile
                    </button>
                </form>
            )}

            <p role="status">{message}</p>
        </section>
    );
}

// SHIPPING ADDRESS MANAGEMENT

function AddressBook() {
    const { token } = useAuth();

    const [revision, setRevision] = useState(0);
    const [editing, setEditing] = useState(null);
    const [values, setValues] = useState(emptyAddress);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');

    const result = useRemote(
        '/customer/addresses',
        token,
        revision
    );

    async function action(operation) {
        if (busy) return;

        setBusy(true);
        setMessage('');

        try {
            await operation();
            setEditing(null);
            setValues(emptyAddress);
            setRevision(n => n + 1);
            setMessage('Address book updated');
        } catch (e) {
            setMessage(e.message);
        } finally {
            setBusy(false);
        }
    }

    function submit(event) {
        event.preventDefault();

        action(() => editing
            ? shoppingApi.updateAddress(
                token,
                editing,
                values
            )
            : shoppingApi.createAddress(token, values)
        );
    }

    function edit(address) {
        setEditing(address.id);

        setValues({
            label: address.label || 'Home',
            recipientName: address.recipientName,
            line1: address.line1,
            city: address.city,
            country: address.country,
            ...(address.line2 && {
                line2: address.line2
            }),
            ...(address.postalCode && {
                postalCode: address.postalCode
            })
        });
    }

    return (
        <section className="customer-card">
            <h2>Shipping addresses</h2>

            <RemoteStatus result={result} />

            {result.data?.addresses.map(address => (
                <article
                    className="order-group"
                    key={address.id}
                >
                    <h3>
                        {address.label || 'Address'}
                        {address.isDefault ? ' · Default' : ''}
                    </h3>

                    <p>{address.recipientName}</p>

                    <p>
                        {address.line1}, {address.city},
                        {' '}{address.country}
                    </p>

                    <button
                        className="button secondary"
                        disabled={busy}
                        onClick={() => edit(address)}
                    >
                        Edit
                    </button>

                    {!address.isDefault && (
                        <button
                            className="plain-button"
                            disabled={busy}
                            onClick={() => action(
                                () => shoppingApi.setDefaultAddress(
                                    token,
                                    address.id
                                )
                            )}
                        >
                            Make default
                        </button>
                    )}

                    <button
                        className="plain-button remove"
                        disabled={busy}
                        onClick={() => {
                            if (window.confirm('Delete this address?')) {
                                action(
                                    () => shoppingApi.deleteAddress(
                                        token,
                                        address.id
                                    )
                                );
                            }
                        }}
                    >
                        Delete
                    </button>
                </article>
            ))}

            <form
                className="customer-fields"
                onSubmit={submit}
            >
                <h3>
                    {editing ? 'Edit address' : 'Add an address'}
                </h3>

                {[
                    ['label', 'Label', 60],
                    ['recipientName', 'Recipient name', 160],
                    ['line1', 'Street address', 255],
                    ['city', 'City', 120],
                    ['country', 'Country', 120]
                ].map(([key, label, maxLength]) => (
                    <label key={key}>
                        {label}

                        <input
                            required
                            maxLength={maxLength}
                            value={values[key]}
                            onChange={event => setValues({
                                ...values,
                                [key]: event.target.value
                            })}
                        />
                    </label>
                ))}

                <button className="button" disabled={busy}>
                    {editing ? 'Save changes' : 'Add address'}
                </button>

                {editing && (
                    <button
                        type="button"
                        className="button secondary"
                        onClick={() => {
                            setEditing(null);
                            setValues(emptyAddress);
                        }}
                    >
                        Cancel editing
                    </button>
                )}
            </form>

            <p role="status">{message}</p>
        </section>
    );
}

export function LiveAccount() {
    const { signOut } = useAuth();
    const navigate = useNavigate();

    return (
        <Frame title="Your account">
            <Profile />
            <AddressBook />

            <button
                className="button secondary"
                onClick={async () => {
                    await signOut();
                    navigate('/login');
                }}
            >
                Sign out
            </button>
        </Frame>
    );
}

// SHOPPING CART

function CartSummary({ cart }) {
    return (
        <section className="customer-card">
            <h2>Order summary</h2>

            {(cart?.totals || []).map(total => (
                <p key={total.currency}>
                    Subtotal ({total.currency}):
                    {' '}
                    <strong>
                        {amount(total.amount, total.currency)}
                    </strong>
                </p>
            ))}

            <p>Shipping: Free</p>

            <p>
                Separate orders are created for each
                store and currency.
            </p>
        </section>
    );
}

export function LiveCart() {
    const {
        cart,
        items,
        update,
        refresh,
        busy,
        loading,
        error
    } = useCart();

    return (
        <Frame title="Your shopping bag">
            {loading && <p role="status">Loading bag…</p>}

            {error && <p role="alert">{error}</p>}

            <button
                className="button secondary"
                disabled={loading || busy}
                onClick={refresh}
            >
                Refresh bag
            </button>

            {!items.length && !loading && !error ? (
                <section className="customer-card">
                    <h2>Your bag is empty</h2>

                    <Link className="button" to="/products">
                        Explore products
                    </Link>
                </section>
            ) : (
                <div className="cart-layout">
                    <div className="cart-items">
                        {items.map(item => (
                            <article
                                className="customer-card"
                                key={item.productId}
                            >
                                <Link to={`/stores/${item.storeSlug}`}>
                                    {item.storeName}
                                </Link>

                                <h3>
                                    <Link to={`/products/${item.productId}`}>
                                        {item.name}
                                    </Link>
                                </h3>

                                <p>
                                    {amount(item.unitPrice, item.currency)}
                                    {' '}each
                                </p>

                                <p>
                                    Quantity: {item.quantity}
                                </p>

                                <button
                                    disabled={busy}
                                    onClick={() => update(
                                        item.productId,
                                        item.quantity - 1
                                    )}
                                >
                                    −
                                </button>

                                <button
                                    disabled={
                                        busy ||
                                        !item.purchasable ||
                                        item.quantity >= item.availableQuantity
                                    }
                                    onClick={() => update(
                                        item.productId,
                                        item.quantity + 1
                                    )}
                                >
                                    +
                                </button>

                                <button
                                    className="plain-button remove"
                                    disabled={busy}
                                    onClick={() => update(item.productId, 0)}
                                >
                                    Remove
                                </button>

                                <p>
                                    <strong>
                                        {amount(item.lineTotal, item.currency)}
                                    </strong>
                                </p>

                                {!item.purchasable && (
                                    <p role="alert">
                                        Product or requested quantity
                                        is no longer available.
                                    </p>
                                )}
                            </article>
                        ))}
                    </div>

                    <aside className="cart-summary">
                        <CartSummary cart={cart} />

                        {cart?.canCheckout && !busy && (
                            <Link
                                className="button"
                                to="/checkout"
                            >
                                Continue to checkout
                            </Link>
                        )}

                        <Link to="/products">
                            Continue shopping
                        </Link>
                    </aside>
                </div>
            )}
        </Frame>
    );
}

// ATOMIC CHECKOUT

export function LiveCheckout() {
    const { token, session } = useAuth();
    const { cart, refresh } = useCart();
    const navigate = useNavigate();

    const addresses = useRemote(
        '/customer/addresses',
        token
    );

    const storageKey =
        `matjari-checkout:${session.user.id}`;

    const [pending, setPending] = useState(() => {
        try {
            return JSON.parse(
                sessionStorage.getItem(storageKey)
            );
        } catch {
            return null;
        }
    });

    const [selected, setSelected] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const lock = useRef(false);

    const addressId =
        pending?.addressId ||
        selected ||
        addresses.data?.addresses.find(a => a.isDefault)?.id ||
        addresses.data?.addresses[0]?.id ||
        '';

    async function submit(event) {
        event.preventDefault();

        if (lock.current || !addressId) return;

        if (!pending && !cart?.canCheckout) return;

        lock.current = true;
        setBusy(true);
        setError('');

        const intent = pending || {
            key: crypto.randomUUID(),
            addressId: String(addressId)
        };

        try {
            sessionStorage.setItem(
                storageKey,
                JSON.stringify(intent)
            );

            setPending(intent);

            const result = await shoppingApi.checkout(
                token,
                intent.addressId,
                intent.key
            );

            sessionStorage.removeItem(storageKey);
            setPending(null);

            await refresh();

            navigate(
                `/checkout/confirmation/${result.checkoutReference}`,
                { replace: true }
            );
        } catch (e) {
            setError(e.message);

            // A definitive business rejection means
            // the transaction was not committed.

            if ([400, 403, 404, 409].includes(e.status)) {
                sessionStorage.removeItem(storageKey);
                setPending(null);

                await refresh();
            }

            // For unknown outcomes, keep the same key.
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }

    return (
        <Frame title="Checkout">
            <RemoteStatus result={addresses} />

            {pending && (
                <p role="status">
                    An earlier checkout may still be unresolved.
                    Retry using the same checkout reference.
                    Do not modify your bag until it is resolved.
                </p>
            )}

            <form
                className="customer-checkout"
                onSubmit={submit}
            >
                <section className="customer-card">
                    <h2>Shipping address</h2>

                    <select
                        value={addressId}
                        disabled={busy || Boolean(pending)}
                        required={!pending}
                        onChange={e => setSelected(e.target.value)}
                    >
                        <option value="">Select an address</option>

                        {addresses.data?.addresses.map(address => (
                            <option
                                key={address.id}
                                value={address.id}
                            >
                                {address.recipientName} —
                                {' '}{address.line1},
                                {' '}{address.city}
                            </option>
                        ))}
                    </select>

                    {!pending && (
                        <p>
                            <Link to="/account">
                                Manage shipping addresses
                            </Link>
                        </p>
                    )}

                    <h3>Cash on delivery</h3>

                    <p>
                        Payment is collected when your order
                        is delivered.
                    </p>

                    <p>
                        Prices and availability are checked
                        again by the server.
                    </p>

                    {error && (
                        <p className="customer-error" role="alert">
                            {error}
                        </p>
                    )}

                    <button
                        className="button"
                        disabled={
                            busy ||
                            !addressId ||
                            (!pending && !cart?.canCheckout)
                        }
                    >
                        {busy
                            ? 'Placing order…'
                            : pending
                                ? 'Retry checkout'
                                : 'Place order'}
                    </button>
                </section>

                <CartSummary cart={cart} />
            </form>
        </Frame>
    );
}

// ORDERS

export function OrderCard({ order, children }) {
    return (
        <article className="customer-card">
            <h2>Order #{order.id}</h2>

            <p>{order.storeName}</p>

            <p>
                Status: <strong>{order.status}</strong>
            </p>

            <p>
                Payment: <strong>{order.paymentStatus}</strong>
            </p>

            <strong>
                Total: {amount(order.total, order.currency)}
            </strong>

            {order.items && (
                <>
                    <h3>Ordered items</h3>

                    {order.items.map(item => (
                        <p key={item.productId}>
                            {item.name} × {item.quantity}
                            {' — '}
                            {amount(item.lineTotal, item.currency)}
                        </p>
                    ))}

                    <h3>Shipping information</h3>
                    <p>{order.shippingName}</p>
                    <p>{order.shippingAddress}</p>

                    <h3>Payment information</h3>

                    {order.payments?.map(payment => (
                        <p key={payment.id}>
                            {payment.method.replaceAll('_', ' ')}
                            {' — '}{payment.status}
                            {' — '}
                            {amount(payment.amount, payment.currency)}
                        </p>
                    ))}
                </>
            )}

            {children}
        </article>
    );
}

export function LiveOrders() {
    const { token } = useAuth();

    const [status, setStatus] = useState('');
    const [cursor, setCursor] = useState('');

    const query = new URLSearchParams({
        limit: '20'
    });

    if (status) query.set('status', status);
    if (cursor) query.set('cursor', cursor);

    const result = useRemote(
        `/customer/orders?${query}`,
        token
    );

    return (
        <Frame title="Your orders">
            <label>
                Order status

                <select
                    value={status}
                    onChange={e => {
                        setStatus(e.target.value);
                        setCursor('');
                    }}
                >
                    <option value="">All statuses</option>

                    {statuses.map(status => (
                        <option key={status}>{status}</option>
                    ))}
                </select>
            </label>

            <RemoteStatus result={result} />

            {result.data && (
                <>
                    <div className="customer-order-grid">
                        {result.data.orders.map(order => (
                            <OrderCard key={order.id} order={order}>
                                <p>
                                    <Link to={`/account/orders/${order.id}`}>
                                        View details
                                    </Link>
                                </p>
                            </OrderCard>
                        ))}
                    </div>

                    {!result.data.orders.length && (
                        <p>No orders found.</p>
                    )}

                    {cursor && (
                        <button onClick={() => setCursor('')}>
                            First page
                        </button>
                    )}

                    {result.data.nextCursor && (
                        <button onClick={() => setCursor(
                            result.data.nextCursor
                        )}>
                            Next page
                        </button>
                    )}
                </>
            )}
        </Frame>
    );
}

export function LiveOrderDetails() {
    const { id } = useParams();
    const { token } = useAuth();

    const [revision, setRevision] = useState(0);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');

    const result = useRemote(
        `/customer/orders/${encodeURIComponent(id)}`,
        token,
        revision
    );

    const order = result.data?.order;

    async function cancel() {
        if (!window.confirm('Cancel this order?')) return;

        setBusy(true);

        try {
            await shoppingApi.cancelOrder(token, id);

            setRevision(n => n + 1);
            setMessage('Order cancelled successfully');
        } catch (e) {
            setMessage(e.message);
        } finally {
            setBusy(false);
        }
    }

    return (
        <Frame title="Order details">
            <RemoteStatus result={result} />

            {order && (
                <OrderCard order={order}>
                    {['pending', 'confirmed'].includes(
                        order.status
                    ) && (
                            <button
                                className="button secondary"
                                disabled={busy}
                                onClick={cancel}
                            >
                                Cancel order
                            </button>
                        )}
                </OrderCard>
            )}

            <p role="status">{message}</p>

            <Link to="/account/orders">Back to orders</Link>
        </Frame>
    );
}

export function LiveConfirmation() {
    const { reference } = useParams();
    const { token } = useAuth();

    const result = useRemote(
        `/customer/checkouts/${encodeURIComponent(reference)}`,
        token
    );

    return (
        <Frame title="Order confirmation">
            <RemoteStatus result={result} />

            {result.data && (
                <>
                    <h2>Your order was placed successfully</h2>

                    <p>Checkout reference: {reference}</p>

                    <div className="customer-order-grid">
                        {result.data.orders.map(order => (
                            <OrderCard key={order.id} order={order}>
                                <Link to={`/account/orders/${order.id}`}>
                                    View order details
                                </Link>
                            </OrderCard>
                        ))}
                    </div>
                </>
            )}

            <Link className="button" to="/account/orders">
                View my orders
            </Link>

            <Link to="/products">Continue shopping</Link>
        </Frame>
    );
}