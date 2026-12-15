import {
    useCallback,
    useEffect,
    useRef,
    useState
} from 'react';

import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/context';
import { shoppingApi } from '../services/shopping.js';
import { CartContext } from './CartContext';

export default function LiveCartProvider({ children }) {
    const { token, session } = useAuth();
    const navigate = useNavigate();

    const customer =
        session?.user?.platformRole === 'customer';

    const [cart, setCart] = useState(null);
    const [loading, setLoading] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    const lock = useRef(false);
    const revision = useRef(0);

    const refresh = useCallback(async () => {
        if (!token || !customer) return;

        const current = ++revision.current;

        setLoading(true);

        try {
            const result = await shoppingApi.cart(token);

            if (revision.current === current) {
                setCart(result.cart);
                setError('');
            }
        } catch (e) {
            if (revision.current === current) {
                setError(e.message);
            }
        } finally {
            if (revision.current === current) {
                setLoading(false);
            }
        }
    }, [token, customer]);

    useEffect(() => {
        refresh();

        return () => {
            revision.current++;
        };
    }, [refresh]);

    useEffect(() => {
        if (!notice) return;

        const timer = setTimeout(
            () => setNotice(''),
            3000
        );

        return () => clearTimeout(timer);
    }, [notice]);

    const items = (cart?.items || []).map(item => ({
        ...item,
        id: item.productId
    }));

    function quantity(id) {
        return items.find(
            item => item.productId === String(id)
        )?.quantity || 0;
    }

    async function mutate(operation, message) {
        if (lock.current) return false;

        lock.current = true;
        setBusy(true);
        setError('');

        try {
            await operation();
            await refresh();
            setNotice(message);

            return true;
        } catch (e) {
            setError(e.message);

            return false;
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }

    async function add(id, amount = 1) {
        if (!token) {
            navigate(
                '/login?next=' +
                encodeURIComponent(`/products/${id}`)
            );

            return false;
        }

        if (!customer) {
            setError('Customer access required');
            return false;
        }

        return mutate(
            () => shoppingApi.addItem(token, id, amount),
            'Product added to your shopping bag'
        );
    }

    async function update(id, amount) {
        if (!token || !customer) return false;

        return mutate(
            () => amount === 0
                ? shoppingApi.removeItem(token, id)
                : shoppingApi.updateItem(token, id, amount),
            'Shopping bag updated'
        );
    }

    return (
        <CartContext.Provider value={{
            cart,
            items,
            quantity,
            add,
            update,
            refresh,
            loading,
            busy,
            error
        }}>
            {children}

            <div
                className={`toast ${notice || error ? 'visible' : ''}`}
                role="status"
            >
                {error || notice}
            </div>
        </CartContext.Provider>
    );
}