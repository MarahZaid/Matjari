import { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { Coins, Tag } from 'lucide-react';
import { apiMode, apiRequest } from '../services/api';
import { requestEarly } from '../services/early.js';
import { firstStoreRequests, publicStore } from '../services/products.js';
import { getStoreBySlug } from '../services/catalog';
import { useProductRequest } from '../services/useProductRequest.js';
import { useMarketplace } from '../platform/useMarketplace';
import { EmptyState } from '../components/Marketplace';
import { RequestStatus } from '../components/ProductControls.jsx';
import StoreBrand from '../components/StoreBrand';
import StoreCover from '../components/StoreCover';
import { Breadcrumb } from '../ui/kit.jsx';
import Catalog from './Catalog';
import LiveCatalogue from './LiveCatalogue.jsx';

const NotFound = () => <div className="container page"><EmptyState heading="h1" error title="Store not found" message="It may have closed, or the address may be wrong."><Link className="button" to="/stores">Browse stores</Link></EmptyState></div>;

function DemoStorefront() {
  const { stores } = useMarketplace(), { slug } = useParams(), store = getStoreBySlug(slug, stores);
  return store ? <Catalog key={slug} store={store} /> : <NotFound />;
}
function LiveStorefront() {
  const { slug } = useParams(), { search, state } = useLocation(), [revision, setRevision] = useState(0);
  const [first] = useState({ search, state });
  useEffect(() => requestEarly(firstStoreRequests(slug, first.search, first.state), path => apiRequest(path)), [slug, first]);
  const result = useProductRequest(publicStore(slug), undefined, revision);
  if (result.loading) return <div className="container page" role="status"><span className="sr-only">Loading store…</span><div className="skeleton public-store-cover" /></div>;
  if (result.error?.status === 404) return <NotFound />;
  if (result.error) return <div className="container page"><RequestStatus result={result} onRetry={() => setRevision(n => n + 1)} /></div>;
  const store = result.data.store;
  return <div className="container page">
    <Breadcrumb items={[['Stores', '/stores'], ...(store.categoryId ? [[store.category, `/stores?category=${store.categoryId}`]] : []), [store.name]]} />
    <section className="public-store-hero">
      <div className="public-store-cover"><StoreCover store={store} /></div>
      <div className="public-store-identity"><StoreBrand store={store} heading="h1" />
        {store.description && <p dir="auto">{store.description}</p>}
        <div className="store-facts">{store.category && <span><Tag size={16} aria-hidden="true" />Category: <strong>{store.category}</strong></span>}<span><Coins size={16} aria-hidden="true" />Prices in <strong>{store.currency}</strong></span></div>
      </div>
    </section>
    <LiveCatalogue key={slug} slug={slug} storeCurrency={store.currency} />
  </div>;
}
export default function Storefront() { return apiMode ? <LiveStorefront /> : <DemoStorefront />; }
