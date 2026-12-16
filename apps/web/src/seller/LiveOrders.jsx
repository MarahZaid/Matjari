import { useState } from 'react';
import {
    Link,
    useParams,
    useSearchParams
} from 'react-router-dom';

import { useAuth } from '../auth/context';
import { useSeller } from './context';
import { PageHeading, Badge } from './UI';
import { shoppingApi } from '../services/shopping.js';

import {
    useRemote,
    RemoteStatus,
    OrderCard
} from '../customer/LivePages';

const transitions = {
    pending: ['confirmed', 'cancelled'],
    confirmed: ['processing', 'cancelled'],
    processing: ['shipped'],
    shipped: ['delivered'],
    delivered: [],
    cancelled: []
};

export function LiveSellerOrders() {
    const { tenantId } = useSeller();

    return <StoreOrders key={tenantId} />;
}

function StoreOrders() {
    const { token } = useAuth();
    const { tenantId, stores, loading } = useSeller();

    const [selection, setSelection] = useState('');
    const [status, setStatus] = useState('');
    const [cursor, setCursor] = useState('');

    const storeId = selection || stores[0]?.id;

    const query = new URLSearchParams({
        limit: '20'
    });

    if (status) query.set('status', status);
    if (cursor) query.set('cursor', cursor);

    const path = storeId
        ? `/tenants/${tenantId}/stores/${storeId}/orders?${query}`
        : null;

    const result = useRemote(path, token);

    return (
        <>
            <PageHeading
                title="Orders"
                description="Manage your store orders and deliveries."
            />

            <section className="seller-card">
                <div className="seller-filters">
                    <label>
                        Store

                        <select
                            value={storeId || ''}
                            onChange={e => {
                                setSelection(e.target.value);
                                setCursor('');
                            }}
                        >
                            {!stores.length && (
                                <option value="">No stores</option>
                            )}

                            {stores.map(store => (
                                <option
                                    key={store.id}
                                    value={store.id}
                                >
                                    {store.name}
                                </option>
                            ))}
                        </select>
                    </label>

                    <label>
                        Status

                        <select
                            value={status}
                            onChange={e => {
                                setStatus(e.target.value);
                                setCursor('');
                            }}
                        >
                            <option value="">All statuses</option>

                            {Object.keys(transitions).map(status => (
                                <option key={status}>{status}</option>
                            ))}
                        </select>
                    </label>
                </div>

                {loading && <p>Loading stores…</p>}

                <RemoteStatus result={result} />

                {result.data && (
                    <>
                        <div className="seller-table-wrap">
                            <table>
                                <thead>
                                    <tr>
                                        <th>Order</th>
                                        <th>Customer</th>
                                        <th>Status</th>
                                        <th>Payment</th>
                                        <th>Total</th>
                                        <th>Details</th>
                                    </tr>
                                </thead>

                                <tbody>
                                    {result.data.orders.map(order => (
                                        <tr key={order.id}>
                                            <td>#{order.id}</td>

                                            <td>{order.shippingName}</td>

                                            <td>
                                                <Badge>{order.status}</Badge>
                                            </td>

                                            <td>{order.paymentStatus}</td>

                                            <td>
                                                {order.total} {order.currency}
                                            </td>

                                            <td>
                                                <Link
                                                    className="text-link"
                                                    to={`/seller/orders/${order.id}?storeId=${storeId}`}
                                                >
                                                    View details
                                                </Link>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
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
            </section>
        </>
    );
}

export function LiveSellerOrderDetails() {
    const { tenantId } = useSeller();
    const { id } = useParams();
    const [params] = useSearchParams();

    return (
        <StoreOrderDetails
            key={`${tenantId}:${id}:${params.get('storeId')}`}
        />
    );
}

function StoreOrderDetails() {
    const { token } = useAuth();
    const { tenantId, stores, loading } = useSeller();
    const { id } = useParams();

    const [params] = useSearchParams();

    const storeId = params.get('storeId');

    const allowed = stores.some(
        store => store.id === storeId
    );

    const [revision, setRevision] = useState(0);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');

    const path = allowed
        ? `/tenants/${tenantId}/stores/${storeId}/orders/${id}`
        : null;

    const result = useRemote(path, token, revision);

    const order = result.data?.order;

    async function update(status) {
        if (
            ['cancelled', 'delivered'].includes(status) &&
            !window.confirm(
                status === 'delivered'
                    ? 'Confirm delivery and payment collection?'
                    : 'Cancel this order and restore stock?'
            )
        ) {
            return;
        }

        setBusy(true);

        try {
            await shoppingApi.updateOrderStatus(
                token,
                tenantId,
                storeId,
                id,
                status
            );

            setRevision(n => n + 1);
            setMessage('Order status updated');
        } catch (e) {
            setMessage(e.message);
        } finally {
            setBusy(false);
        }
    }

    return (
        <>
            <Link
                className="seller-back"
                to="/seller/orders"
            >
                Back to orders
            </Link>

            <PageHeading title={`Order #${id}`} />

            {loading && <p>Loading stores…</p>}

            {!loading && !allowed && (
                <p role="alert">
                    Order unavailable in the selected tenant.
                </p>
            )}

            <RemoteStatus result={result} />

            {order && (
                <OrderCard order={order}>
                    <h3>Update status</h3>

                    <div className="seller-status-actions">
                        {(transitions[order.status] || []).map(status => (
                            <button
                                key={status}
                                disabled={busy}
                                onClick={() => update(status)}
                            >
                                Mark {status}
                            </button>
                        ))}
                    </div>
                </OrderCard>
            )}

            <p role="status">{message}</p>
        </>
    );
}