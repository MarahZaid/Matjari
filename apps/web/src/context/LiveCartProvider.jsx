import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/context';
import { shoppingApi } from '../services/shopping.js';
import { CartContext } from './CartContext';

const units = count => `${count} ${count === 1 ? 'item' : 'items'}`;

export default function LiveCartProvider({ children }) {
    const { token, session } = useAuth();
    const navigate = useNavigate();
    const customer = session?.user?.platformRole === 'customer';

    const [cart, setCart] = useState(null);
    const [loading, setLoading] = useState(Boolean(token && customer));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState(null);
    const [failure, setFailure] = useState(''); // stays until the next attempt, for a message beside the control

    const lock = useRef(false);
    const revision = useRef(0);

    // Publishes only the newest response, and never after unmount.
    const publish = useCallback((current, outcome) => {
        if (revision.current !== current) return;
        if (outcome.cart) setCart(outcome.cart);
        setError(outcome.error || '');
        setLoading(false);
    }, []);

    useEffect(() => {
        if (!token || !customer) return;
        const counter = revision, current = ++counter.current;
        shoppingApi.cart(token).then(result => publish(current, result), e => publish(current, { error: e.message }));
        return () => { counter.current++; };
    }, [token, customer, publish]);

    const refresh = useCallback(async () => {
        if (!token || !customer) return;
        const current = ++revision.current;
        setLoading(true);
        publish(current, await shoppingApi.cart(token).catch(e => ({ error: e.message })));
    }, [token, customer, publish]);

    useEffect(() => {
        if (!notice) return;
        const timer = setTimeout(() => setNotice(null), notice.problem ? 6000 : 3000);
        return () => clearTimeout(timer);
    }, [notice]);

    const items = (cart?.items || []).map(item => ({ ...item, id: item.productId }));
    const quantity = id => items.find(item => item.productId === String(id))?.quantity || 0;

    async function mutate(operation, message) {
        if (lock.current) return false;
        lock.current = true;
        setBusy(true);
        setFailure('');
        try {
            await operation();
            await refresh();
            setNotice({ text: message });
            return true;
        } catch (e) {
            setNotice({ text: e.message, problem: true });
            setFailure(e.message);
            return false;
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }

    async function add(id, amount = 1) {
        if (!token) {
            navigate('/login?next=' + encodeURIComponent(`/products/${id}`));
            return false;
        }
        if (!customer) {
            setNotice({ text: 'Sign in with a customer account to shop.', problem: true });
            setFailure('Sign in with a customer account to shop.');
            return false;
        }
        return mutate(() => shoppingApi.addItem(token, id, amount), `${units(amount)} added to your cart`);
    }

    async function update(id, amount) {
        if (!token || !customer) return false;
        return mutate(
            () => amount === 0
                ? shoppingApi.removeItem(token, id)
                : shoppingApi.updateItem(token, id, amount),
            amount === 0 ? 'Removed from your cart' : 'Cart updated'
        );
    }

    return (
        <CartContext.Provider value={{ cart, items, quantity, add, update, refresh, loading, busy, error, failure }}>
            {children}
            <div className={`toast ${notice ? 'visible' : ''} ${notice?.problem ? 'problem' : ''}`} role="status">
                {notice?.text}
            </div>
        </CartContext.Provider>
    );
}
