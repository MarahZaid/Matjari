import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useProductRequest } from '../services/useProductRequest.js';
import { useStoreCategories } from '../services/useStoreCategories.js';
import { useDebounced } from '../services/useDebounced.js';
import { withQuery } from '../services/products.js';
import { EmptyState, SearchBar, StoreCard } from '../components/Marketplace';
import { RequestStatus } from '../components/ProductControls.jsx';

const pageSize = 12;
export default function ApiStoreDirectory() {
  const [params, setParams] = useSearchParams(), [revision, setRevision] = useState(0);
  const { categories, error: categoryError } = useStoreCategories();
  const search = params.get('search') || '', category = params.get('category') || '', sort = params.get('sort') === 'newest' ? 'newest' : 'name';
  const page = Math.min(999999, Math.max(1, Number.parseInt(params.get('page'), 10) || 1));
  // Only typing waits; a category, sort or page change is requested at once.
  const settled = useDebounced(search);
  const result = useProductRequest(settled === search ? withQuery('/store-directory', { search: search.trim(), category, sort, page, pageSize }) : null, undefined, revision);
  const loading = settled !== search || result.loading, data = loading ? null : result.data;
  const total = Number(data?.total || 0), pages = Math.max(1, Math.ceil(total / pageSize));
  function set(key, value) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== 'page') next.delete('page');
    setParams(next, { replace: key === 'search' });
  }
  useEffect(() => { window.scrollTo({ top: 0 }); }, [page]);
  const clear = () => setParams({}, { replace: true });
  const name = categories.find(c => String(c.id) === category)?.name;
  return <div className="container page">
    <div className="page-heading"><h1>{name ? `${name} stores` : 'All stores'}</h1><p>Every store sells and ships its own products.</p></div>
    {categoryError && <p role="alert" className="alert">Categories could not be loaded: {categoryError}</p>}
    <section aria-label="Store directory">
      <div className="directory-toolbar">
        <SearchBar value={search} onChange={value => set('search', value)} placeholder="Search stores by name or description" />
        <label className="sort-label">Sort by<select aria-label="Sort stores" value={sort} onChange={e => set('sort', e.target.value)}><option value="name">Name A–Z</option><option value="newest">Newest</option></select></label>
        {(search || category || sort !== 'name') && <button className="directory-clear" onClick={clear}>Clear filters</button>}
      </div>
      {loading && <div className="store-grid" role="status"><span className="sr-only">Loading stores…</span>{Array.from({ length: 8 }, (_, i) => <div className="skeleton" style={{ height: 380 }} key={i} />)}</div>}
      {!loading && <RequestStatus result={result} onRetry={() => setRevision(n => n + 1)} />}
      {data && <>
        <p className="results-count"><span role="status"><strong>{total.toLocaleString()}</strong> {total === 1 ? 'store' : 'stores'}{(search || category) && ' match'}</span>{data.stores.length > 0 && pages > 1 && <span>Showing {(page - 1) * pageSize + 1}–{(page - 1) * pageSize + data.stores.length}</span>}</p>
        {data.stores.length ? <div className="store-grid">{data.stores.map(store => <StoreCard key={store.id} store={store} />)}</div>
          : <EmptyState title={search || category ? 'No stores match' : 'No stores have opened yet'} message={search || category ? 'Try another search or category.' : 'New stores will appear here as they open.'}>{(search || category) && <button onClick={clear}>Show all stores</button>}</EmptyState>}
        {pages > 1 && <nav className="directory-pagination" aria-label="Pagination"><button disabled={page <= 1} onClick={() => set('page', String(page - 1))}><ChevronLeft size={17} />Previous</button><span>Page {page} of {pages}</span><button disabled={page >= pages} onClick={() => set('page', String(page + 1))}>Next<ChevronRight size={17} /></button></nav>}
      </>}
    </section>
  </div>;
}
