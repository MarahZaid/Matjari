import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Plus, ShoppingBag } from 'lucide-react';
import { apiRequest } from '../services/api.js';
import { catalogueQuery, loadCurrent, publicProduct, publicStore, withQuery } from '../services/products.js';
import { useProductRequest } from '../services/useProductRequest.js';
import { useDebounced } from '../services/useDebounced.js';
import { useCursor } from '../services/useCursor.js';
import { useStoreCategories } from '../services/useStoreCategories.js';
import { CursorPager, PublicProductImage, RequestStatus } from '../components/ProductControls.jsx';
import FilterPanel, { Chips } from '../components/FilterPanel.jsx';
import { EmptyState, ProductSkeletons, Quantity, SearchBar, SectionHeading } from '../components/Marketplace.jsx';
import { storeMonogram } from '../components/storeBrand.js';
import { Breadcrumb, Price } from '../ui/kit.jsx';
import { useCart } from '../context/CartContext.js';
const relevanceEnabled = import.meta.env.VITE_PRODUCT_SEARCH_ENABLED === '1';
const availability = { IN_STOCK: 'In stock', OUT_OF_STOCK: 'Out of stock', UNKNOWN: 'Availability unknown' };
const currencies = ['USD', 'EUR', 'ILS', 'JOD', 'GBP', 'AED', 'EGP', 'SAR', 'TRY'];
// Said only when it explains the results: the usual ranked search needs no note.
const matchingNotes = { similar: 'No product has these exact words. These have a similar spelling.', exact: 'Showing products that contain exactly the text you typed.' };
const sorts = [['newest', 'Newest'], ['name-asc', 'Name A–Z'], ['price-asc', 'Price low to high'], ['price-desc', 'Price high to low']];

function Availability({ value }) {
  return <span className={`stock ${value === 'IN_STOCK' ? '' : value === 'UNKNOWN' ? 'unknown' : 'unavailable'}`}>{availability[value]}</span>;
}

function Card({ product, inStore }) {
  const { add, busy } = useCart();
  const buyable = product.availability === 'IN_STOCK';
  return <article className="product-card">
    <Link className="product-image" to={publicProduct(product.id)} tabIndex={-1} aria-hidden="true">
      <PublicProductImage path={product.primaryImage?.url} product={product} alt={product.name} sizes="(max-width: 600px) 100vw, (max-width: 1023px) 50vw, 25vw" />
      {!buyable && <span className="image-label">{availability[product.availability]}</span>}
    </Link>
    <div className="product-body">
      {!inStore && <Link className="product-store" to={publicStore(product.store.slug)}>{product.store.name}</Link>}
      <Link className="product-name" dir="auto" to={publicProduct(product.id)}>{product.name}</Link>
      <div className="product-bottom">
        <strong><Price value={product.price} currency={product.currency} /></strong>
        {buyable && <button className="add-button" disabled={busy} aria-label={`Add ${product.name} to cart`} onClick={() => add(product.id)}><Plus size={16} aria-hidden="true" />Add</button>}
      </div>
    </div>
  </article>;
}
const Grid = ({ products, inStore, wide }) => <div className={`product-grid ${products.length < 3 ? 'sparse' : wide ? 'by-four' : ''}`}>{products.map(product => <Card key={product.id} product={product} inStore={inStore} />)}</div>;

function ProductResults({ result, retry, canContinue, inStore, wide, filtered, children }) {
  if (result.loading) return <ProductSkeletons />;
  return <>
    <RequestStatus result={result} onRetry={retry} unavailable="This store is no longer available." />
    {result.data && (result.data.products.length ? <Grid products={result.data.products} inStore={inStore} wide={wide} />
      : filtered || canContinue ? <EmptyState title="No products found" message={canContinue ? 'Continue to the next page to check more matches.' : 'Try a different search or remove a filter.'}>{children}</EmptyState>
        : <EmptyState title={inStore ? 'This store has no products yet' : 'No products yet'} message={inStore ? 'It is open, but nothing is on sale. Check back later or visit another store.' : 'Products appear here as soon as a store lists them.'}>{inStore && <Link className="button secondary" to="/stores">Browse other stores</Link>}</EmptyState>)}
  </>;
}

export function NewestProducts() {
  const [revision, setRevision] = useState(0);
  const result = useProductRequest('/products?sort=newest&limit=8', undefined, revision);
  return <ProductResults wide result={result} retry={() => setRevision(value => value + 1)} />;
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

export default function LiveCatalogue({ slug, storeCurrency }) {
  const [params, setParams] = useSearchParams();
  const [revision, setRevision] = useState(0);
  // A store sells in one currency, so comparing prices there needs no choice.
  const effective = new URLSearchParams(params);
  if (storeCurrency && !params.get('currency') && (params.get('minPrice') || params.get('maxPrice') || params.get('sort')?.startsWith('price-'))) effective.set('currency', storeCurrency);
  const { filters, error } = catalogueQuery(effective, Boolean(slug), relevanceEnabled);
  const path = slug ? `${publicStore(slug)}/products` : '/products';
  const queryKey = withQuery(path, filters);
  // Typed values settle before a request; choices are requested at once.
  const typed = JSON.stringify([filters.q, filters.minPrice, filters.maxPrice]);
  const settled = useDebounced(typed);
  const waiting = !error && settled !== typed;
  const page = useCursor(queryKey);
  const result = useProductRequest(waiting || error ? null : withQuery(path, { ...filters, cursor: page.cursor }), undefined, revision);
  const categories = useCategories(slug ? `${publicStore(slug)}/product-categories` : null, revision);
  const storeCategories = useStoreCategories();
  const retry = () => setRevision(value => value + 1);
  // Only the first page brings the total; the pages after it show the same one.
  const [counted, setCounted] = useState({});
  const firstPage = !page.previous && result.data;
  if (firstPage && (counted.key !== queryKey || counted.total !== firstPage.total)) setCounted({ key: queryKey, total: firstPage.total });
  const total = counted.key === queryKey ? counted.total : undefined;
  function update(changes, replace = false) {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(changes)) {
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
    }
    page.reset();
    setParams(next, { replace });
  }
  const move = (direction, cursor) => { page.move(direction, cursor); document.getElementById('results')?.scrollIntoView(); };
  const clear = () => { page.reset(); setParams({}); };
  const priced = Boolean(storeCurrency) || /^[A-Z]{3}$/.test(filters.currency);
  const priceCurrency = storeCurrency || filters.currency;
  const categoryName = filters.categoryId === 'none' ? 'Uncategorized' : categories.data?.find(c => String(c.id) === filters.categoryId)?.name || 'Category';
  const storeCategoryName = storeCategories.categories.find(c => String(c.id) === filters.storeCategoryId)?.name || 'Category';
  const chips = [
    filters.q && [`“${filters.q}”`, () => update({ q: '' })],
    filters.categoryId && [categoryName, () => update({ categoryId: '' })],
    filters.storeCategoryId && [storeCategoryName, () => update({ storeCategoryId: '' })],
    filters.availability && [availability[filters.availability] || filters.availability, () => update({ availability: '' })],
    filters.currency && filters.currency !== storeCurrency && [filters.currency, () => update({ currency: '' })],
    filters.minPrice && [`From ${filters.minPrice}`, () => update({ minPrice: '' })],
    filters.maxPrice && [`Up to ${filters.maxPrice}`, () => update({ maxPrice: '' })],
  ].filter(Boolean);
  const Heading = slug ? 'h2' : 'h1';
  return <div className={slug ? '' : 'container page'}>
    <div className="page-heading"><Heading>{!slug && filters.q ? `Results for “${filters.q}”` : slug ? 'Products' : 'All products'}</Heading></div>
    <div className="catalog-layout" id="results" style={{ scrollMarginTop: 150 }}>
      <FilterPanel count={chips.length} onClear={clear}>
        {slug && <fieldset><legend>Category</legend>
          {[['', 'All categories'], ...(categories.data || []).map(c => [String(c.id), c.name]), ['none', 'Uncategorized']].map(([value, name]) => <label className="radio-label" key={value}>
            <input type="radio" name="category" checked={filters.categoryId === value} onChange={() => update({ categoryId: value })} />{name}</label>)}
          {categories.error && <RequestStatus result={categories} onRetry={retry} />}
        </fieldset>}
        {!slug && (storeCategories.categories.length > 0 || filters.storeCategoryId) && <label className="field">Category
          <select value={filters.storeCategoryId} onChange={event => update({ storeCategoryId: event.target.value })}>
            <option value="">All categories</option>
            {storeCategories.categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>}
        <fieldset><legend>Availability</legend>
          {[['', 'Any'], ...Object.entries(availability)].map(([value, name]) => <label className="radio-label" key={value}>
            <input type="radio" name="availability" checked={filters.availability === value} onChange={() => update({ availability: value })} />{name}</label>)}
        </fieldset>
        {(!storeCurrency || (filters.currency && filters.currency !== storeCurrency)) && <label className="field">Currency
          <select value={filters.currency} onChange={event => update({ currency: event.target.value })}>
            <option value="">Any currency</option>
            {[...new Set([...currencies, ...(filters.currency ? [filters.currency] : [])])].map(code => <option key={code}>{code}</option>)}
          </select>
        </label>}
        <fieldset><legend>Price{priced && ` in ${priceCurrency}`}</legend>
          <div className="price-inputs">
            <label>Minimum<input inputMode="decimal" disabled={!priced} value={filters.minPrice} placeholder="0" onChange={event => update({ minPrice: event.target.value }, true)} /></label><span>–</span>
            <label>Maximum<input inputMode="decimal" disabled={!priced} value={filters.maxPrice} placeholder="Any" onChange={event => update({ maxPrice: event.target.value }, true)} /></label>
          </div>
          {!priced && <small>Choose a currency to filter or sort by price.</small>}
        </fieldset>
      </FilterPanel>
      <section aria-label="Products">
        <div className="catalog-toolbar">
          <SearchBar value={params.get('q') ?? params.get('search') ?? ''} onChange={value => update({ q: value }, true)} placeholder={slug ? 'Search this store' : 'Search products by name'} />
          <label className="sort-label">Sort by<select aria-label="Sort products" value={filters.sort} onChange={event => update({ sort: event.target.value })}>
            {(relevanceEnabled || filters.sort === 'relevance') && <option value="relevance" disabled={!filters.q}>Relevance</option>}
            {sorts.map(([value, name]) => <option key={value} value={value} disabled={value.startsWith('price-') && !priced}>{name}</option>)}
          </select></label>
        </div>
        <Chips items={chips} />
        {!error && !waiting && result.data?.products.length > 0 && <p className="results-count" role="status"><span>{total !== undefined || (!page.previous && !result.data.nextCursor)
          ? <><strong>{(total ?? result.data.products.length).toLocaleString()}</strong> {(total ?? result.data.products.length) === 1 ? 'product' : 'products'}</>
          : <>Showing <strong>{result.data.products.length}</strong> products on this page</>}</span></p>}
        {relevanceEnabled && filters.q && !waiting && matchingNotes[result.data?.matching] && result.data.products.length > 0 && <p className="filter-note">{matchingNotes[result.data.matching]}</p>}
        {error ? <p role="alert" className="alert">{error}</p>
          : filters.q && [410, 503].includes(result.error?.status)
            ? <div className="alert"><p role="alert">{result.error.message}</p>
              <button onClick={() => { page.reset(); retry(); }}>Restart search</button>
            </div>
            : <ProductResults result={waiting ? { loading: true } : result} retry={retry} canContinue={Boolean(result.data?.nextCursor)} inStore={Boolean(slug)} filtered={chips.length > 0}>{chips.length > 0 && <button onClick={clear}>Clear all filters</button>}</ProductResults>}
        <div className="shop-pager"><CursorPager previous={!error && page.previous} next={result.data?.nextCursor} pending={waiting || result.loading}
          onPrevious={() => move('previous')} onNext={() => move('next', result.data.nextCursor)} /></div>
      </section>
    </div>
  </div>;
}

export function LiveProductDetails() {
  const { id } = useParams();
  const [revision, setRevision] = useState(0);
  const result = useProductRequest(publicProduct(id), undefined, revision);
  if (result.loading) return <div className="container page" role="status"><span className="sr-only">Loading product…</span><div className="product-detail"><div className="skeleton detail-image" /><div className="skeleton" style={{ height: 320 }} /></div></div>;
  if ([400, 404].includes(result.error?.status)) return <div className="container page"><EmptyState heading="h1" error title="Product not found" message="It may have been removed, or its store is no longer open."><Link className="button" to="/products">Browse products</Link></EmptyState></div>;
  return <div className="container page">
    <RequestStatus result={result} onRetry={() => setRevision(value => value + 1)} />
    {result.data && <Details key={id} product={result.data.product} />}
  </div>;
}

function Details({ product }) {
  const { add, busy, quantity } = useCart();
  const [selected, setSelected] = useState(null), [count, setCount] = useState(1);
  const source = product.images.find(image => image.id === selected)?.url ?? product.primaryImage?.url;
  const store = publicStore(product.store.slug), buyable = product.availability === 'IN_STOCK', inCart = quantity(product.id);
  return <>
    <Breadcrumb items={[['Products', '/products'], [product.store.name, store], ...(product.category ? [[product.category.name, withQuery(store, { categoryId: product.category.id })]] : []), [product.name]]} />
    <div className="product-detail">
      <div>
        <div className="detail-image"><PublicProductImage path={source} product={product} alt={product.name} eager sizes="(max-width: 899px) 100vw, 50vw" /></div>
        {product.images.length > 1 && <div className="product-thumbnails" role="group" aria-label="Product images">
          {product.images.map((image, index) => <button key={image.id} aria-label={`Show image ${index + 1}`}
            aria-pressed={image.url === source} onClick={() => setSelected(image.id)}>
            <PublicProductImage path={image.url} alt={`${product.name}, image ${index + 1}`} compact />
          </button>)}
        </div>}
      </div>
      <div className="detail-copy">
        <h1 dir="auto">{product.name}</h1>
        <p className="detail-price"><Price value={product.price} currency={product.currency} /></p>
        <Availability value={product.availability} />
        {product.description && <p className="description" dir="auto">{product.description}</p>}
        <div className="purchase-row">
          {buyable && <Quantity value={count} max={99} onChange={setCount} />}
          <button className="button" disabled={busy || !buyable} onClick={async () => { if (await add(product.id, count)) setCount(1); }}>
            <ShoppingBag size={18} aria-hidden="true" />{busy ? 'Adding…' : buyable ? 'Add to cart' : 'Unavailable'}
          </button>
        </div>
        {inCart > 0 && <p>{inCart} already in your cart. <Link className="text-link" to="/cart">View cart</Link></p>}
        <div className="store-callout">
          <span className="monogram" style={{ '--store-accent': '#102a56' }} aria-hidden="true">{storeMonogram(product.store.name)}</span>
          <div><strong>{product.store.name}</strong><p>Sold and shipped by this store</p></div>
          <Link className="button secondary" style={{ marginLeft: 'auto' }} to={store}>Visit store</Link>
        </div>
      </div>
    </div>
    <MoreFromStore product={product} />
  </>;
}

function MoreFromStore({ product }) {
  const store = publicStore(product.store.slug);
  const { data } = useProductRequest(`${store}/products?sort=newest&limit=5`);
  const products = data?.products.filter(p => p.id !== product.id).slice(0, 4);
  return products?.length > 0 && <section className="section"><SectionHeading title={`More from ${product.store.name}`} to={store} action="Visit store" /><Grid products={products} inStore wide /></section>;
}
