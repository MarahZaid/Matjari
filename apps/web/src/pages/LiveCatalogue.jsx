import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { apiRequest } from '../services/api.js';
import { catalogueQuery, loadCurrent, priceLabel, publicProduct, publicStore, withQuery } from '../services/products.js';
import { useProductRequest } from '../services/useProductRequest.js';
import { useCursor } from '../services/useCursor.js';
import { CursorPager, PublicProductImage, RequestStatus } from '../components/ProductControls.jsx';
import { EmptyState, SearchBar } from '../components/Marketplace.jsx';
import { useCart } from '../context/CartContext.js';
const relevanceEnabled = import.meta.env.VITE_PRODUCT_SEARCH_ENABLED === '1';
const availability = { IN_STOCK: 'In stock', OUT_OF_STOCK: 'Out of stock', UNKNOWN: 'Availability unknown' };

function Availability({ value }) {
  return <span className={`stock ${value === 'IN_STOCK' ? '' : 'unavailable'}`}>{availability[value]}</span>;
}

function Grid({ products }) {
  return <div className="product-grid">{products.map(product => <article className="product-card" key={product.id}>
    <Link className="product-image" to={publicProduct(product.id)}>
      <PublicProductImage path={product.primaryImage?.url} alt={product.name} />
    </Link>
    <div className="product-body">
      <Link className="product-store" to={publicStore(product.store.slug)}>{product.store.name}</Link>
      <Link className="product-name" dir="auto" to={publicProduct(product.id)}>{product.name}</Link>
      {product.category && <small dir="auto">{product.category.name}</small>}
      <p>{priceLabel(product.price, product.currency)}</p>
      <Availability value={product.availability} />
    </div>
  </article>)}</div>;
}

function ProductResults({ result, retry, canContinue }) {
  return <>
    <RequestStatus result={result} onRetry={retry} unavailable="This store is no longer available." />
    {result.data && (result.data.products.length ? <Grid products={result.data.products} />
      : <EmptyState title="No products found" message={canContinue ? 'Continue to check more matches.' : 'Try changing the search or filters.'} />)}
  </>;
}

export function NewestProducts() {
  const [revision, setRevision] = useState(0);
  const result = useProductRequest('/products?sort=newest&limit=8', undefined, revision);
  return <ProductResults result={result} retry={() => setRevision(value => value + 1)} />;
}

async function loadCategories(path, signal) {
  const categories = [];
  const seen = new Set();
  let cursor;
  do {
    const page = await apiRequest(withQuery(path, { limit: '100', cursor }), { signal });
    categories.push(...page.categories);
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error('Repeated category cursor');
    seen.add(cursor);
  } while (cursor && !signal.aborted);
  return categories;
}

function useCategories(path, revision) {
  const [result, setResult] = useState(null);
  const key = JSON.stringify([path, revision]);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    loadCurrent(signal => loadCategories(path, signal), controller.signal, value => setResult({ key, ...value }));
    return () => controller.abort();
  }, [key, path]);
  return result?.key === key ? result : { loading: Boolean(path) };
}

export default function LiveCatalogue({ slug }) {
  const [params, setParams] = useSearchParams();
  const [revision, setRevision] = useState(0);
  const { filters, error } = catalogueQuery(params, Boolean(slug), relevanceEnabled);
  const path = slug ? `${publicStore(slug)}/products` : '/products';
  const queryKey = withQuery(path, filters);
  const [debounced, setDebounced] = useState(queryKey);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(queryKey), 250);
    return () => clearTimeout(timer);
  }, [queryKey]);
  const page = useCursor(queryKey);
  const waiting = !error && debounced !== queryKey;
  const result = useProductRequest(waiting || error ? null : withQuery(path, { ...filters, cursor: page.cursor }), undefined, revision);
  const categories = useCategories(slug ? `${publicStore(slug)}/product-categories` : null, revision);
  const retry = () => setRevision(value => value + 1);
  function update(name, value) {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    if (name === 'q') {
      next.delete('search');
      if (!value.trim() && next.get('sort') === 'relevance') next.delete('sort');
    }
    if (name === 'currency' && !value) {
      next.delete('minPrice');
      next.delete('maxPrice');
      if (next.get('sort')?.startsWith('price-')) next.delete('sort');
    }
    page.reset();
    setParams(next, { replace: name === 'q' });
  }
  return <div className={slug ? 'section' : 'container page'}>
    {slug ? <h2>Products</h2> : <h1>Products</h1>}
    <SearchBar value={params.get('q') ?? params.get('search') ?? ''} onChange={value => update('q', value)} />
    {slug && <RequestStatus result={categories} onRetry={retry} />}
    <div className="seller-filters">
      {slug && <label>Product category <select value={filters.categoryId} onChange={event => update('categoryId', event.target.value)}>
        <option value="">All categories</option><option value="none">Uncategorized</option>
        {categories.data?.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
      </select></label>}
      <label>Currency <input aria-label="Currency" list="catalogue-currencies" placeholder="Any (e.g. USD)" maxLength={3}
        value={filters.currency} onChange={event => update('currency', event.target.value.toUpperCase())} /></label>
      <datalist id="catalogue-currencies"><option value="USD" /><option value="EUR" /><option value="ILS" /></datalist>
      <label>Minimum price <input inputMode="decimal" disabled={!/^[A-Z]{3}$/.test(filters.currency)} value={filters.minPrice}
        onChange={event => update('minPrice', event.target.value)} /></label>
      <label>Maximum price <input inputMode="decimal" disabled={!/^[A-Z]{3}$/.test(filters.currency)} value={filters.maxPrice}
        onChange={event => update('maxPrice', event.target.value)} /></label>
      <label>Availability <select value={filters.availability} onChange={event => update('availability', event.target.value)}>
        <option value="">All availability</option>{Object.entries(availability).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>Sort <select value={filters.sort} onChange={event => update('sort', event.target.value)}>
        {(relevanceEnabled || filters.sort === 'relevance') && <option value="relevance" disabled={!filters.q}>Relevance</option>}
        <option value="newest">Newest</option><option value="name-asc">Name A–Z</option>
        <option value="price-asc" disabled={!/^[A-Z]{3}$/.test(filters.currency)}>Price low to high</option>
        <option value="price-desc" disabled={!/^[A-Z]{3}$/.test(filters.currency)}>Price high to low</option>
      </select></label>
      <button className="button secondary" onClick={() => { page.reset(); setParams({}); }}>Clear filters</button>
    </div>
    {relevanceEnabled && filters.q && <p className="filter-note">Relevance uses ranked search. Other sorts use literal substring matching.</p>}
    {error ? <p role="alert">{error}</p>
      : filters.sort === 'relevance' && [410, 503].includes(result.error?.status)
        ? <div><p role="alert">{result.error.message}</p>
          <button className="button secondary" onClick={() => { page.reset(); retry(); }}>Restart relevance search</button>{' '}
          <button className="button secondary" onClick={() => update('sort', 'newest')}>Search by exact substring instead</button>
        </div>
        : <ProductResults result={waiting ? { loading: true } : result} retry={retry} canContinue={Boolean(result.data?.nextCursor)} />}
    <CursorPager previous={!error && page.previous} next={result.data?.nextCursor} pending={waiting || result.loading}
      onPrevious={() => page.move('previous')} onNext={() => page.move('next', result.data.nextCursor)} />
  </div>;
}

export function LiveProductDetails() {
  const { id } = useParams();
  const [revision, setRevision] = useState(0);
  const result = useProductRequest(publicProduct(id), undefined, revision);
  return <div className="container page">
    <Link className="back-link" to="/products">Back to products</Link>
    <RequestStatus result={result} onRetry={() => setRevision(value => value + 1)} unavailable="This product is unavailable or no longer listed." />
    {result.data && <Details key={id} product={result.data.product} />}
  </div>;
}

function Details({ product }) {
  const { add, busy, quantity } = useCart();
  const [selected, setSelected] = useState(null);
  const source = product.images.find(image => image.id === selected)?.url ?? product.primaryImage?.url;
  return <div className="product-detail">
    <div>
      <div className="detail-image"><PublicProductImage path={source} alt={product.name} eager /></div>
      {product.images.length > 1 && <div className="product-thumbnails" aria-label="Product images">
        {product.images.map((image, index) => <button key={image.id} aria-label={`Show image ${index + 1}`}
          aria-pressed={image.url === source} onClick={() => setSelected(image.id)}>
          <PublicProductImage path={image.url} alt={`${product.name}, image ${index + 1}`} />
        </button>)}
      </div>}
    </div>
    <div className="detail-copy">
      {product.category && <Link className="eyebrow" to={withQuery(publicStore(product.store.slug), { categoryId: product.category.id })}>{product.category.name}</Link>}
      <h1 dir="auto">{product.name}</h1>
      <Link to={publicStore(product.store.slug)}>{product.store.name}</Link>
      <p className="detail-price">{priceLabel(product.price, product.currency)}</p>
      <Availability value={product.availability} />
      {product.description && <p className="description" dir="auto">{product.description}</p>}
      <button
        className="button"
        disabled={
          busy || product.availability !== 'IN_STOCK'
        }
        onClick={() => add(product.id)}
      >
        {busy
          ? 'Adding…'
          : product.availability === 'IN_STOCK'
            ? 'Add to shopping bag'
            : 'Unavailable'}
      </button>

      {quantity(product.id) > 0 && (
        <p>
          {quantity(product.id)} in your shopping bag
        </p>
      )}
    </div>
  </div>;
}
