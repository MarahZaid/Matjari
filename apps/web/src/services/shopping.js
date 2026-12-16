import { apiRequest } from './api.js';

const encode = value =>
    encodeURIComponent(String(value));

function query(filters = {}) {
    const params = new URLSearchParams(
        Object.entries(filters).filter(
            ([, value]) =>
                value !== undefined &&
                value !== null &&
                value !== ''
        )
    );

    return params.size ? `?${params}` : '';
}

function sellerPath(tenantId, storeId) {
    return `/tenants/${encode(tenantId)}/stores/${encode(storeId)}/orders`;
}

export const shoppingApi = {

    // Customer profile

    profile: token =>
        apiRequest('/customer/profile', { token }),

    updateProfile: (token, body) =>
        apiRequest('/customer/profile', {
            token,
            method: 'PATCH',
            body
        }),

    // Shipping addresses

    addresses: token =>
        apiRequest('/customer/addresses', { token }),

    createAddress: (token, body) =>
        apiRequest('/customer/addresses', {
            token,
            method: 'POST',
            body
        }),

    updateAddress: (token, addressId, body) =>
        apiRequest(
            `/customer/addresses/${encode(addressId)}`,
            {
                token,
                method: 'PUT',
                body
            }
        ),

    setDefaultAddress: (token, addressId) =>
        apiRequest(
            `/customer/addresses/${encode(addressId)}/default`,
            {
                token,
                method: 'PUT'
            }
        ),

    deleteAddress: (token, addressId) =>
        apiRequest(
            `/customer/addresses/${encode(addressId)}`,
            {
                token,
                method: 'DELETE'
            }
        ),

    // Shopping cart

    cart: token =>
        apiRequest('/cart', { token }),

    addItem: (token, productId, quantity = 1) =>
        apiRequest('/cart/items', {
            token,
            method: 'POST',
            body: {
                productId: String(productId),
                quantity
            }
        }),

    updateItem: (token, productId, quantity) =>
        apiRequest(`/cart/items/${encode(productId)}`, {
            token,
            method: 'PATCH',
            body: { quantity }
        }),

    removeItem: (token, productId) =>
        apiRequest(`/cart/items/${encode(productId)}`, {
            token,
            method: 'DELETE'
        }),

    clearCart: token =>
        apiRequest('/cart', {
            token,
            method: 'DELETE'
        }),

    // Checkout

    checkout: (token, addressId, idempotencyKey) =>
        apiRequest('/checkout', {
            token,
            method: 'POST',
            headers: {
                'Idempotency-Key': idempotencyKey
            },
            body: {
                addressId: String(addressId),
                paymentMethod: 'cash_on_delivery'
            }
        }),

    // Customer orders

    customerOrders: (token, filters = {}) =>
        apiRequest(
            `/customer/orders${query(filters)}`,
            { token }
        ),

    customerOrder: (token, orderId) =>
        apiRequest(
            `/customer/orders/${encode(orderId)}`,
            { token }
        ),

    cancelOrder: (token, orderId) =>
        apiRequest(
            `/customer/orders/${encode(orderId)}/cancel`,
            {
                token,
                method: 'POST'
            }
        ),

    // Merchant orders

    merchantOrders: (
        token,
        tenantId,
        storeId,
        filters = {}
    ) =>
        apiRequest(
            `${sellerPath(tenantId, storeId)}${query(filters)}`,
            { token }
        ),

    merchantOrder: (
        token,
        tenantId,
        storeId,
        orderId
    ) =>
        apiRequest(
            `${sellerPath(tenantId, storeId)}/${encode(orderId)}`,
            { token }
        ),

    updateOrderStatus: (
        token,
        tenantId,
        storeId,
        orderId,
        status
    ) =>
        apiRequest(
            `${sellerPath(tenantId, storeId)}/${encode(orderId)}/status`,
            {
                token,
                method: 'PATCH',
                body: { status }
            }
        ),

    // Session revocation

    logout: token =>
        apiRequest('/auth/logout', {
            token,
            method: 'POST'
        })
};