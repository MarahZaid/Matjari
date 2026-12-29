import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { apiMode } from '../services/api.js';
import { useProductRequest } from '../services/useProductRequest.js';
import { useMarketplace } from '../platform/useMarketplace';
import { NewestProducts } from './LiveCatalogue.jsx';
import { ProductGrid, SectionHeading, StoreGrid, StoreSkeletons } from '../components/Marketplace';
import { RequestStatus } from '../components/ProductControls.jsx';
import { RecentRow } from '../components/RecentlyViewed.jsx';
import Reveal from '../components/Reveal.jsx';
import { Awning } from '../ui/kit.jsx';
import Hero from './home/Hero.jsx';
import Departments from './home/Departments.jsx';
import Scenes from './home/Scenes.jsx';
import { sellPhoto } from './home/content.js';

const storesShown = 5;
function NewStores() {
  const [revision, setRevision] = useState(0);
  const result = useProductRequest(`/store-directory?sort=newest&page=1&pageSize=${storesShown}`, undefined, revision);
  if (result.loading) return <StoreSkeletons count={storesShown} className="street" />;
  if (result.error) return <RequestStatus result={result} onRetry={() => setRevision(n => n + 1)} />;
  return <StoreStreet stores={result.data.stores} />;
}
// One wide shopfront with four beside it. Fewer stores than that share an ordinary grid.
function StoreStreet({ stores }) {
  return stores.length ? <StoreGrid stores={stores} className={stores.length === storesShown ? 'street' : ''} /> : <p>No stores have opened yet.</p>;
}

export default function Home() {
  const { stores, products } = useMarketplace();
  return <div className="home">
    <Hero />
    <Departments />
    <section className="container section">
      <SectionHeading title="New on the shelves" to="/products" action="See everything new" />
      {apiMode ? <NewestProducts /> : <ProductGrid products={products.slice(0, 7)} showcase />}
    </section>
    {apiMode && <RecentRow />}
    <Scenes />
    <section className="container section">
      <SectionHeading title="Newest stores" to="/stores" action="All stores" />
      {apiMode ? <NewStores /> : <StoreStreet stores={stores.slice(0, storesShown)} />}
    </section>
    <section className="container section">
      <Reveal className="sell-band">
        <Awning />
        <div className="sell-words">
          <h2>Open your own shopfront</h2>
          <p>Run one store or several from the same workspace: products, stock, orders and sales, each store with its own currency.</p>
          <Link className="button" to="/sell">Sell on Matjari <ArrowRight size={18} aria-hidden="true" /></Link>
        </div>
        <img {...sellPhoto} alt="" loading="lazy" decoding="async" />
      </Reveal>
    </section>
  </div>;
}
