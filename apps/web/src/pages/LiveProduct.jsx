import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowRight, Check, LoaderCircle, ShoppingBag } from 'lucide-react';
import { apiRequest } from '../services/api.js';
import { publicProduct, publicStore, withQuery } from '../services/products.js';
import { useProductRequest } from '../services/useProductRequest.js';
import { useNearView } from '../services/useNearView.js';
import { remembered } from '../services/remembered.js';
import { clearRecent, forgetProduct, readRecent, rememberProduct } from '../services/recentlyViewed.js';
import { pickRelated } from '../services/relatedProducts.js';
import { RequestStatus } from '../components/ProductControls.jsx';
import ProductGallery from '../components/ProductGallery.jsx';
import ShareProduct from '../components/ShareProduct.jsx';
import { productPhotos } from '../components/productPhotos.js';
import { productDescription } from '../components/productCopy.js';
import { storeAccent, storeMonogram } from '../components/storeBrand.js';
import { EmptyState, Quantity, SectionHeading } from '../components/Marketplace.jsx';
import { Breadcrumb, Price } from '../ui/kit.jsx';
import { useCart } from '../context/CartContext.js';
import { Availability, ProductGrid } from './LiveCatalogue.jsx';

// Everything around the product comes from the preview routes. The others record a visit, which showing a card is not.
const storeBySlug = remembered(slug => apiRequest(`${publicStore(slug)}/preview`).then(result => result.store));
const shown = 4;

export default function LiveProduct() {
  const { id } = useParams();
  const [revision, setRevision] = useState(0);
  const result = useProductRequest(publicProduct(id), undefined, revision);
  const missing = [400, 404].includes(result.error?.status), product = result.data?.product;
  useEffect(() => { if (missing) forgetProduct(id); }, [missing, id]);
  if (result.loading) return <div className="container page" role="status"><span className="sr-only">Loading product…</span><div className="skeleton crumb-skeleton" /><div className="product-detail"><div className="skeleton detail-image" /><div className="detail-skeleton"><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /></div></div></div>;
  if (missing) return <div className="container page"><EmptyState heading="h1" error title="Product not found" message="It may have been removed, or its store is no longer open."><Link className="button" to="/products">Browse products</Link></EmptyState></div>;
  return <div className="container page">
    <RequestStatus result={result} onRetry={() => setRevision(value => value + 1)} />
    {product && <Details key={id} product={product} />}
  </div>;
}

function useStore(slug) {
  const [state, setState] = useState({});
  useEffect(() => {
    let live = true;
    storeBySlug(slug).then(store => { if (live) setState({ store }); }, () => { if (live) setState({ failed: true }); });
    return () => { live = false; };
  }, [slug]);
  return state.store;
}

function Details({ product }) {
  const [recent] = useState(() => readRecent().filter(id => id !== product.id));
  useEffect(() => { rememberProduct(product.id); }, [product.id]);
  const store = useStore(product.store.slug), storePath = publicStore(product.store.slug);
  const photos = productPhotos(product), description = productDescription(product);
  return <>
    <Breadcrumb items={[['Products', '/products'], [product.store.name, storePath], ...(product.category ? [[product.category.name, withQuery(storePath, { categoryId: product.category.id })]] : []), [product.name]]} />
    <div className="product-detail">
      <ProductGallery photos={photos} name={product.name} category={store?.category} />
      <div className="detail-copy">
        <div className="detail-top"><Link className="detail-store" to={storePath}>{product.store.name}</Link><ShareProduct name={product.name} path={publicProduct(product.id)} /></div>
        <h1 dir="auto">{product.name}</h1>
        <div className="detail-offer"><p className="detail-price"><Price value={product.price} currency={product.currency} /></p><Availability value={product.availability} /></div>
        <Purchase product={product} storePath={storePath} />
        {description && <section className="detail-section"><h2>About this product</h2><p className="description" dir="auto">{description}</p></section>}
        <Facts product={product} store={store} photos={photos} storePath={storePath} />
        <StorePanel product={product} store={store} storePath={storePath} />
      </div>
    </div>
    <MoreFromStore product={product} />
    <Related product={product} store={store} />
    <RecentlyViewed ids={recent} />
  </>;
}

const unavailable = {
  OUT_OF_STOCK: ['Out of stock', 'This product is out of stock right now.'],
  UNKNOWN: ['Unavailable', 'The store has not listed any stock for this product.'],
};

function Purchase({ product, storePath }) {
  const { add, busy, quantity, failure } = useCart();
  const [count, setCount] = useState(1), [state, setState] = useState('idle');
  const row = useRef(null), live = useRef(true), [rowVisible, setRowVisible] = useState(true);
  const buyable = product.availability === 'IN_STOCK', inCart = quantity(product.id);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    if (state !== 'added') return;
    const timer = setTimeout(() => setState('idle'), 2200);
    return () => clearTimeout(timer);
  }, [state]);
  // On a phone the bar at the bottom takes over while the real controls are off the screen.
  useEffect(() => {
    if (!buyable || !('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver(([entry]) => setRowVisible(entry.isIntersecting));
    observer.observe(row.current);
    return () => observer.disconnect();
  }, [buyable]);
  async function submit() {
    if (busy || state === 'adding') return;
    setState('adding');
    const added = await add(product.id, count);
    if (!live.current) return;
    setState(added ? 'added' : 'failed');
    if (added) setCount(1);
  }
  const adding = state === 'adding', [label, reason] = unavailable[product.availability] ?? [];
  const face = adding ? <><LoaderCircle className="spin" size={19} aria-hidden="true" />Adding…</>
    : state === 'added' ? <><Check size={20} aria-hidden="true" />Added to cart</>
      : <><ShoppingBag size={19} aria-hidden="true" />Add to cart</>;
  return <div className="purchase">
    <div className="purchase-row" ref={row}>
      {buyable && <Quantity value={count} max={99} busy={adding} onChange={setCount} />}
      <button className={`button buy-button ${state}`} disabled={busy || !buyable} aria-busy={adding} onClick={submit}>{buyable ? face : label}</button>
    </div>
    {!buyable && <p className="purchase-note">{reason} <Link className="text-link" to={storePath}>See what else the store sells</Link></p>}
    {state === 'failed' && failure && <p className="purchase-note problem">{failure}</p>}
    {inCart > 0 && <p className="purchase-note">{inCart} in your cart. <Link className="text-link" to="/cart">View cart<ArrowRight size={16} aria-hidden="true" /></Link></p>}
    {buyable && !rowVisible && <div className="buy-bar" role="region" aria-label="Quick purchase">
      <span><strong><Price value={product.price} currency={product.currency} /></strong>{count > 1 && <small>Quantity {count}</small>}</span>
      <button className={`button buy-button ${state}`} disabled={busy} aria-busy={adding} onClick={submit}>{face}</button>
    </div>}
  </div>;
}

function Facts({ product, store, photos, storePath }) {
  const uploaded = photos.filter(photo => !photo.illustrative).length;
  const rows = [
    product.category && ['Category', <Link key="category" to={withQuery(storePath, { categoryId: product.category.id })}>{product.category.name}</Link>],
    store?.categoryId && ['Department', <Link key="department" to={withQuery('/products', { storeCategoryId: store.categoryId })}>{store.category}</Link>],
    ['Priced in', product.currency],
    ['Photos', uploaded ? `${uploaded} from the store` : photos.length ? 'Illustrative' : 'None yet'],
    ['Product reference', product.id],
  ].filter(Boolean);
  return <section className="detail-section"><h2>Product information</h2>
    <dl className="detail-facts">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></section>;
}

function StorePanel({ product, store, storePath }) {
  return <section className="store-callout" aria-label="Sold by">
    <span className="monogram" style={{ '--store-accent': store ? storeAccent(store) : '#102a56' }} aria-hidden="true">{storeMonogram(product.store.name)}</span>
    <div><strong>{product.store.name}</strong><p>Sold and shipped by this store</p></div>
    <Link className="button secondary" to={storePath}>Visit store</Link>
    {store?.description && <p className="store-callout-about" dir="auto">{store.description}</p>}
  </section>;
}

function MoreFromStore({ product }) {
  const store = publicStore(product.store.slug), [ref, near] = useNearView();
  const { data } = useProductRequest(near ? `${store}/product-previews` : null);
  const products = data?.products.filter(item => item.id !== product.id).slice(0, shown);
  return <div ref={ref}>{products?.length > 0 && <section className="section discovery"><SectionHeading title={`More from ${product.store.name}`} to={store} action="Visit store" /><ProductGrid products={products} inStore wide /></section>}</div>;
}

// One page of the store's marketplace category is enough to choose from. No category, or nothing suitable: no section.
function Related({ product, store }) {
  const [ref, near] = useNearView(), category = store?.categoryId;
  const { data } = useProductRequest(near && category ? withQuery('/product-previews', { storeCategoryId: category }) : null);
  const products = data ? pickRelated(product, data.products, shown) : [];
  return <div ref={ref}>{products.length > 0 && <section className="section discovery"><SectionHeading title="Similar products from other stores" to={withQuery('/products', { storeCategoryId: category })} action={`All ${store.category}`} /><ProductGrid products={products} wide /></section>}</div>;
}

// The browser knows only IDs. One request returns those still on show, with the current price and stock; the rest are forgotten.
function RecentlyViewed({ ids }) {
  const [ref, near] = useNearView(), [cleared, setCleared] = useState(false);
  const wanted = ids.slice(0, shown).join();
  const { data } = useProductRequest(near && wanted ? `/product-previews?ids=${wanted}` : null);
  useEffect(() => {
    if (data) for (const id of wanted.split(',')) if (!data.products.some(product => product.id === id)) forgetProduct(id);
  }, [data, wanted]);
  const products = cleared ? [] : data?.products ?? [];
  return <div ref={ref}>{products.length > 0 && <section className="section discovery"><div className="section-heading"><h2>Recently viewed</h2>
    <button type="button" className="plain-button" onClick={() => { clearRecent(); setCleared(true); }}>Clear</button></div><ProductGrid products={products} wide /></section>}</div>;
}
