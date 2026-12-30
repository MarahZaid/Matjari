import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiRequest } from '../services/api.js';
import { catalogueQuery, loadCurrent, publicProduct, publicStore, relevanceEnabled, storeCategories as storeCategoriesPath, storeProducts, withQuery } from '../services/products.js';
import { takeEarly } from '../services/early.js';
import { useProductRequest } from '../services/useProductRequest.js';
import { useDebounced } from '../services/useDebounced.js';
import { useResultPages, useSavedProducts } from '../services/useResultPages.js';
import { rememberPage } from '../services/resultPages.js';
import { useStoreCategories } from '../services/useStoreCategories.js';
import { CursorPager, PublicProductImage, RequestStatus } from '../components/ProductControls.jsx';
import FilterPanel, { Chips } from '../components/FilterPanel.jsx';
import AddButton from '../components/AddButton.jsx';
import { gridLayout } from '../components/gridLayout.js';
import Reveal from '../components/Reveal.jsx';
import { EmptyState, ProductSkeletons, SearchBar } from '../components/Marketplace.jsx';
import { Price } from '../ui/kit.jsx';
import { useCart } from '../context/CartContext.js';
const availability = { IN_STOCK: 'In stock', OUT_OF_STOCK: 'Out of stock', UNKNOWN: 'Availability unknown' };
const currencies = ['USD', 'EUR', 'ILS', 'JOD', 'GBP', 'AED', 'EGP', 'SAR', 'TRY'];
// Said only when it explains the results: the usual ranked search needs no note.
const matchingNotes = { similar: 'No product has these exact words. These have a similar spelling.', exact: 'Showing products that contain exactly the text you typed.' };
const sorts = [['newest', 'Newest'], ['name-asc', 'Name A–Z'], ['price-asc', 'Price low to high'], ['price-desc', 'Price high to low']];

export function Availability({ value }) {
  return <span className={`stock ${value === 'IN_STOCK' ? '' : value === 'UNKNOWN' ? 'unknown' : 'unavailable'}`}>{availability[value]}</span>;
}

function Card({ product, inStore, large }) {
  const { add, busy } = useCart();
  const buyable = product.availability === 'IN_STOCK';
  return <article className="product-card">
    <Link className="product-image" to={publicProduct(product.id)} tabIndex={-1} aria-hidden="true">
      <span className="product-frame">
        <PublicProductImage path={product.primaryImage?.url} product={product} alt={product.name} sizes={large ? '(max-width: 1023px) 100vw, 42vw' : '(max-width: 359px) 100vw, (max-width: 1023px) 50vw, 25vw'} />
        {!buyable && <span className="image-label">{availability[product.availability]}</span>}
      </span>
    </Link>
    <div className="product-body">
      {!inStore && <Link className="product-store" to={publicStore(product.store.slug)}>{product.store.name}</Link>}
      <Link className="product-name" dir="auto" to={publicProduct(product.id)}>{product.name}</Link>
      <div className="product-bottom">
        <strong><Price value={product.price} currency={product.currency} /></strong>
        {buyable && <AddButton name={product.name} disabled={busy} onAdd={() => add(product.id)} />}
      </div>
    </div>
  </article>;
}
export function ProductGrid({ products, inStore, wide, showcase }) {
  const layout = gridLayout(products.length, { wide, showcase });
  return <Reveal group enter className={`product-grid ${layout}`}>{products.map((product, i) => <Card key={product.id} product={product} inStore={inStore} large={layout === 'sparse' || (layout === 'showcase' && !i)} />)}</Reveal>;
}

function ProductResults({ result, retry, canContinue, inStore, filtered, children }) {
  if (result.loading) return <ProductSkeletons />;
  return <>
    <RequestStatus result={result} onRetry={retry} unavailable="This store is no longer available." />
    {result.data && (result.data.products.length ? <ProductGrid products={result.data.products} inStore={inStore} />
      : filtered || canContinue ? <EmptyState title="No products found" message={canContinue ? 'Continue to the next page to check more matches.' : 'Try a different search or remove a filter.'}>{children}</EmptyState>
        : <EmptyState title={inStore ? 'This store has no products yet' : 'No products yet'} message={inStore ? 'It is open, but nothing is on sale. Check back later or visit another store.' : 'Products appear here as soon as a store lists them.'}>{inStore && <Link className="button secondary" to="/stores">Browse other stores</Link>}</EmptyState>)}
  </>;
}

export function NewestProducts() {
  const [revision, setRevision] = useState(0);
  const result = useProductRequest('/products?sort=newest&limit=8&total=0', undefined, revision);
  const products = result.data?.products;
  if (result.loading) return <ProductSkeletons count={7} layout="showcase" />;
  return products?.length ? <ProductGrid products={products.slice(0, products.length >= 7 ? 7 : 4)} showcase /> : <ProductResults result={result} retry={() => setRevision(value => value + 1)} />;
}

async function loadCategories(path, signal) {
  const categories = [];
  const seen = new Set();
  let cursor;
  do {
    const request = withQuery(path, { limit: '100', cursor });
    const page = await (takeEarly(request) ?? apiRequest(request, { signal }));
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
  const path = slug ? storeProducts(slug) : '/products';
  const queryKey = withQuery(path, filters);
  // Typed values settle before a request; choices are requested at once.
  const typed = JSON.stringify([filters.q, filters.minPrice, filters.maxPrice]);
  const settled = useDebounced(typed);
  const waiting = !error && settled !== typed;
  const page = useResultPages(queryKey);
  const answer = useProductRequest(waiting || error ? null : withQuery(path, { ...filters, cursor: page.cursor }), undefined, revision);
  const categories = useCategories(slug ? storeCategoriesPath(slug) : null, revision);
  const storeCategories = useStoreCategories();
  const retry = () => setRevision(value => value + 1);
  // A later page whose search has ended shows the products it had. Without them the shopper is asked to start again.
  const later = page.number > 1, ended = !waiting && !error && later && [400, 410, 503].includes(answer.error?.status);
  const saved = useSavedProducts(ended ? page.products() : null);
  const recovered = ended && (saved.loading || saved.data?.length > 0);
  const result = recovered ? { loading: saved.loading, data: saved.data && { products: saved.data, nextCursor: null } } : answer;
  const found = later && !waiting && !error ? answer.data?.products.map(product => product.id).join() : '';
  useEffect(() => { if (found) rememberPage(page.key, found.split(',')); }, [found, page.key]);
  // Only the first page brings the total; the pages after it show the same one.
  const total = later ? page.total : result.data?.total;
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
    setParams(next, { replace });
  }
  const clear = () => setParams({});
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
        {!error && !waiting && result.data?.products.length > 0 && <p className="results-count" role="status"><span>{total !== undefined || (!later && !result.data.nextCursor)
          ? <><strong>{(total ?? result.data.products.length).toLocaleString()}</strong> {(total ?? result.data.products.length) === 1 ? 'product' : 'products'}</>
          : <>Showing <strong>{result.data.products.length}</strong> products on this page</>}</span></p>}
        {relevanceEnabled && filters.q && !waiting && matchingNotes[result.data?.matching] && result.data.products.length > 0 && <p className="filter-note">{matchingNotes[result.data.matching]}</p>}
        {error ? <p role="alert" className="alert">{error}</p>
          : (ended && !recovered) || (filters.q && [410, 503].includes(result.error?.status))
            ? <div className="alert"><p role="alert">{filters.q ? answer.error.message : 'This page of results is no longer available.'}</p>
              <button onClick={later ? page.restart : retry}>{filters.q ? 'Restart search' : 'Go to the first page'}</button>
            </div>
            : later && result.data && !result.data.products.length && !result.data.nextCursor
              ? <EmptyState title="Nothing left on this page" message="The products that were here have changed since you opened it."><button onClick={page.restart}>Go to the first page</button></EmptyState>
              : <ProductResults result={waiting ? { loading: true } : result} retry={retry} canContinue={Boolean(result.data?.nextCursor)} inStore={Boolean(slug)} filtered={chips.length > 0}>{chips.length > 0 && <button onClick={clear}>Clear all filters</button>}</ProductResults>}
        {recovered && saved.data && <div className="results-ended"><p role="status">These are the products you were looking at. To see more, start the results again.</p>
          <button onClick={page.restart}>{filters.q ? 'Restart search' : 'Go to the first page'}</button></div>}
        <div className="shop-pager"><CursorPager page={page.number} previous={!error && later} next={result.data?.nextCursor} pending={waiting || result.loading}
          onPrevious={() => page.previous(total)} onNext={() => page.next(result.data.nextCursor, result.data.products.map(product => product.id), total)} /></div>
      </section>
    </div>
  </div>;
}
