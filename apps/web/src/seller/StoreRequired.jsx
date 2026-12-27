import { Link } from 'react-router-dom';
import { Empty } from '../ui/kit.jsx';
import { useSeller } from './context';

// Shown by single-store pages while the store list loads, fails or is empty.
export default function StoreRequired() {
  const { loading, error, refreshStores } = useSeller();
  if (loading) return <div className="seller-loading" role="status"><span className="sr-only">Loading stores…</span>{[1, 2, 3].map(i => <div className="skeleton" key={i} />)}</div>;
  if (error) return <div className="alert"><p role="alert">Unable to load stores. {error}</p><button onClick={refreshStores}>Retry</button></div>;
  return <section className="seller-card"><Empty title="Start with a store" text="Create your first store, then add products and stock to it."><Link className="button" to="/seller/stores?add=1">Add store</Link></Empty></section>;
}
