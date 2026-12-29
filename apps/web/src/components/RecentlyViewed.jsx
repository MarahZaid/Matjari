import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { publicProduct } from '../services/products.js';
import { useProductRequest } from '../services/useProductRequest.js';
import { useNearView } from '../services/useNearView.js';
import { clearRecent, forgetProduct, readRecent } from '../services/recentlyViewed.js';
import { PublicProductImage } from './ProductControls.jsx';
import { IllustrativeNote } from './ProductThumb.jsx';
import { Price } from '../ui/kit.jsx';
import Reveal from './Reveal.jsx';

const shown = 4;
// The browser knows only IDs. One request returns those still on show, with the current price and stock; the rest are
// forgotten. It is the preview route, which records no visit, and it waits until the section is near.
function useRecent(ids) {
  const [ref, near] = useNearView(), [cleared, setCleared] = useState(false);
  const wanted = ids.slice(0, shown).join();
  const { data, error } = useProductRequest(near && wanted ? `/product-previews?ids=${wanted}` : null);
  useEffect(() => {
    if (data) for (const id of wanted.split(',')) if (!data.products.some(product => product.id === id)) forgetProduct(id);
  }, [data, wanted]);
  const gone = cleared || !wanted || Boolean(error);
  return { ref, products: gone ? [] : data?.products ?? [], pending: !gone && !data, clear: () => { clearRecent(); setCleared(true); } };
}
const Heading = ({ onClear }) => <div className="section-heading"><h2>Recently viewed</h2><button type="button" className="plain-button" onClick={onClear}>Clear</button></div>;

// On the product page: the usual cards, below everything else. `Grid` is the page's own product grid.
export default function RecentlyViewed({ ids, grid: Grid }) {
  const { ref, products, clear } = useRecent(ids);
  return <div ref={ref}>{products.length > 0 && <section className="section discovery"><Heading onClear={clear} /><Grid products={products} wide /></section>}</div>;
}

// On the home page: one compact row. Its height is kept while the answer is on the way, so nothing below it moves.
export function RecentRow() {
  const [ids] = useState(() => readRecent()), { ref, products, pending, clear } = useRecent(ids);
  return <div ref={ref}>{(pending || products.length > 0) && <section className="container section recent">
    <Heading onClear={clear} />
    {pending ? <div className="recent-row" aria-hidden="true">{ids.slice(0, shown).map(id => <div className="recent-card" key={id}><span className="recent-photo skeleton" /><span className="recent-lines"><i className="skeleton" /><i className="skeleton" /></span></div>)}</div>
      : <Reveal group enter className="recent-row">{products.map(product => <Link className="recent-card" key={product.id} to={publicProduct(product.id)}>
        <span className="recent-photo"><PublicProductImage path={product.primaryImage?.url} product={product} alt="" compact /></span>
        <span className="recent-lines"><strong dir="auto">{product.name}</strong><Price value={product.price} currency={product.currency} /></span>
      </Link>)}</Reveal>}
    {products.length > 0 && <IllustrativeNote products={products.filter(product => !product.primaryImage)} />}
  </section>}</div>;
}
