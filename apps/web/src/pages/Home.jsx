import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { apiMode } from '../services/api.js';
import { useProductRequest } from '../services/useProductRequest.js';
import { useStoreCategories } from '../services/useStoreCategories.js';
import { useMarketplace } from '../platform/useMarketplace';
import { NewestProducts } from './LiveCatalogue.jsx';
import { ProductGrid, SearchBar, SectionHeading, StoreCard } from '../components/Marketplace';
import { RequestStatus } from '../components/ProductControls.jsx';
import { Awning } from '../ui/kit.jsx';

// One photograph per category, the first shown wide. Sources and licence: public/hero/README.md.
const street = [['home-living', 'Home & Living'], ['fashion', 'Fashion'], ['electronics', 'Electronics'], ['accessories', 'Accessories']];
const heroImage = {
  lead: { widths: [960, 1280, 1840], width: 1840, height: 1035, sizes: '(max-width: 900px) 100vw, 56vw' },
  small: { widths: [480, 960], width: 960, height: 640, sizes: '(max-width: 600px) 50vw, (max-width: 900px) 33vw, 19vw' },
};
function HeroImage({ slug, lead }) {
  const { widths, ...size } = heroImage[lead ? 'lead' : 'small'];
  return <img loading={lead ? 'eager' : 'lazy'} {...size} srcSet={widths.map(w => `/hero/${slug}-${w}.webp ${w}w`).join(', ')} src={`/hero/${slug}-${widths[0]}.webp`} alt="" fetchPriority={lead ? 'high' : undefined} />;
}

function Street() {
  const { categories } = useStoreCategories();
  const target = (slug, name) => {
    const id = apiMode ? categories.find(c => c.slug === slug)?.id : name;
    return id ? `/stores?category=${encodeURIComponent(id)}` : '/stores';
  };
  return <nav className="street" aria-label="Browse stores by category">{street.map(([slug, name], i) => <Link key={slug} to={target(slug, name)} className={`shopfront ${slug} ${i ? '' : 'lead'}`}>
    <HeroImage slug={slug} lead={!i} /><span>{name}<ArrowRight size={16} aria-hidden="true" /></span>
  </Link>)}</nav>;
}

function NewStores() {
  const [revision, setRevision] = useState(0);
  const result = useProductRequest('/store-directory?sort=newest&page=1&pageSize=8', undefined, revision);
  if (result.loading) return <div className="store-grid" role="status"><span className="sr-only">Loading stores…</span>{[1, 2, 3, 4].map(i => <div className="skeleton" style={{ height: 380 }} key={i} />)}</div>;
  if (result.error) return <RequestStatus result={result} onRetry={() => setRevision(n => n + 1)} />;
  return result.data.stores.length ? <div className="store-grid new-stores">{result.data.stores.map(store => <StoreCard key={store.id} store={store} />)}</div> : <p>No stores have opened yet.</p>;
}

export default function Home() {
  const { stores, products } = useMarketplace();
  const [search, setSearch] = useState(''), navigate = useNavigate();
  const find = () => navigate(search.trim() ? `/products?search=${encodeURIComponent(search.trim())}` : '/products');
  return (
    <>
      <section className="hero container">
        <div className="hero-copy">
          <h1>Many Stores. <span>One Marketplace.</span></h1>
          <p>Independent shops for home, fashion, tech and more, with one cart and one place to follow every order.</p>
          <div className="hero-search">
            <SearchBar value={search} onChange={setSearch} placeholder="Search for a product" arrow={false} onSubmit={find} />
            <button className="button" onClick={find}>Search</button>
          </div>
          <div className="hero-links">
            <Link className="button secondary" to="/products">Browse all products</Link>
            <Link className="button secondary" to="/stores">See every store</Link>
          </div>
        </div>
        <Street />
      </section>
      <section className="container section">
        <SectionHeading title="New on the shelves" to="/products" action="All products" />
        {apiMode ? <NewestProducts /> : <ProductGrid products={products.slice(0, 8)} />}
      </section>
      <section className="stores-section">
        <div className="container section">
          <SectionHeading title="Newest stores" to="/stores" action="All stores" />
          {apiMode ? <NewStores /> : <div className="store-grid">{stores.slice(0, 4).map(s => <StoreCard key={s.id} store={s} />)}</div>}
        </div>
      </section>
      <section className="container section">
        <div className="sell-band">
          <Awning />
          <div>
            <h2>Open your own shopfront</h2>
            <p>Run one store or several from the same workspace: products, stock, orders and sales, each store with its own currency.</p>
          </div>
          <Link className="button" to="/sell">Sell on Matjari <ArrowRight size={18} /></Link>
        </div>
      </section>
    </>
  );
}
