import { sessionFor, homeFor } from '../auth/model';
import { usePlatform } from "../platform/context";
import { useAuth } from '../auth/context';
import { useMarketplace } from "../platform/useMarketplace";
import { useEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowRight,
  Search,
  ShoppingBag,
  Menu,
  X,
  Plus,
  Minus,
  Store,
  PackageOpen,
  UserRound,
} from "lucide-react";
import { categories as demoCategories, photo } from "../data/marketplace";
import { money } from "../services/catalog";
import { apiMode } from '../services/api';
import { useStoreCategories } from '../services/useStoreCategories.js';
import { ImageFallback } from './ProductControls.jsx';
import StoreCover from './StoreCover';
import StoreBrand from './StoreBrand';
import SessionControls from '../auth/SessionControls';
import AccountMenu from '../auth/AccountMenu';
import ThemeToggle from '../theme/ThemeToggle';
import AddButton from './AddButton.jsx';
import Reveal from './Reveal.jsx';
import { gridLayout } from './gridLayout.js';
import { storeMonogram } from './storeBrand';
import { useCart } from "../context/CartContext";
export function Brand() {
  return (
    <Link className="brand" to="/" aria-label="Matjari home">
      <span className="brand-icon">
        <ShoppingBag size={21} />
      </span>
      matjari<span className="brand-dot">.</span>
    </Link>
  );
}
export function Image({ id, alt, className = "", width = 700, eager = false, category }) {
  const [failed, setFailed] = useState(false);
  return failed || !id ? (
    <ImageFallback alt={alt || 'Store'} category={category} />
  ) : (
    <img
      className={className}
      src={photo(id, width)}
      alt={alt}
      loading={eager ? "eager" : "lazy"}
      onError={() => setFailed(true)}
    />
  );
}
export function SearchBar({
  value,
  onChange,
  placeholder = "Search products…",
  onSubmit,
  arrow = true,
}) {
  return (
    <form
      className="search"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit?.();
      }}
    >
      <Search size={18} />
      <input
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {onSubmit && arrow && (
        <button className="icon-button" aria-label="Search" type="submit">
          <ArrowRight size={17} />
        </button>
      )}
    </form>
  );
}
function CartLink() {
  const { items } = useCart();
  const count = items.reduce((n, i) => n + i.quantity, 0);
  return <Link className="cart-link" to="/cart" aria-label={`Shopping cart, ${count} ${count === 1 ? 'item' : 'items'}`}>
    <ShoppingBag size={20} aria-hidden="true" /><span className="word">Cart</span><span key={count} className={`count ${count ? '' : 'zero'}`}>{count}</span>
  </Link>;
}
function CategoryRail() {
  const { categories, loading } = useStoreCategories();
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  const entries = apiMode ? categories.map(c => [String(c.id), c.name]) : demoCategories.map(name => [name, name]);
  // The rail keeps its height while the names load, so the page below does not move.
  if (loading) return <div className="category-rail" aria-hidden="true"><div className="container"><a>&nbsp;</a></div></div>;
  if (!entries.length) return null;
  const selected = pathname === '/stores' ? params.get('category') || '' : null;
  return <nav className="category-rail" aria-label="Store categories"><div className="container">
    <Link to="/stores" className={selected === '' ? 'selected' : ''}>All stores</Link>
    {entries.map(([value, name]) => <Link key={value} to={`/stores?category=${encodeURIComponent(value)}`} className={selected === value ? 'selected' : ''}>{name}</Link>)}
  </div></nav>;
}
function HeaderSearch({ onSearch }) {
  const [params] = useSearchParams();
  const navigate = useNavigate(), { pathname } = useLocation();
  const [search, setSearch] = useState(pathname === '/products' ? params.get('q') ?? params.get('search') ?? '' : '');
  return <div className="header-search"><SearchBar value={search} onChange={setSearch} placeholder="Search all products" onSubmit={() => {
    navigate(search.trim() ? `/products?search=${encodeURIComponent(search.trim())}` : '/products');
    onSearch();
  }} /></div>;
}
export function Header() {
  const { data } = usePlatform();
  const auth = useAuth();
  const { pathname, search } = useLocation();
  const session = auth.apiMode ? auth.session : sessionFor(data);
  const shopper = auth.apiMode ? auth.session?.user.platformRole === 'customer' : session?.role === 'customer';
  const [open, setOpen] = useState(false);
  const menuButton = useRef(null);
  useEffect(() => {
    if (!open) return;
    const close = e => { if (e.key === "Escape") { setOpen(false); menuButton.current?.focus(); } };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [open]);
  const shopping = /^\/(?:$|stores|products)/.test(pathname);
  return (
    <header className="site-header">
      <div className="container header-inner">
        <Brand />
        <nav
          className={open ? "main-nav open" : "main-nav"}
          id="marketplace-navigation"
          aria-label="Main navigation"
          onClick={() => setOpen(false)}
        >
          <NavLink to="/" end>
            Home
          </NavLink>
          <NavLink to="/stores">Stores</NavLink>
          <NavLink to="/products">Products</NavLink>
          {!auth.apiMode && session && session.role !== 'customer' && <NavLink to={homeFor(session.role)}>My workspace</NavLink>}
        </nav>
        <HeaderSearch key={pathname === '/products' ? search : 'elsewhere'} onSearch={() => setOpen(false)} />
        <div className="header-actions">
          {auth.apiMode && <ThemeToggle />}
          {auth.apiMode
            ? auth.session
              ? <AccountMenu initials={storeMonogram(auth.session.user.fullName)} label={auth.session.user.fullName.split(' ')[0]}><SessionControls /></AccountMenu>
              : !auth.loading && <Link className="sign-in" to="/login"><UserRound size={20} aria-hidden="true" /><span>Sign in</span></Link>
            : <Link className="sign-in" to={session ? homeFor(session.role) : "/login"}><UserRound size={20} aria-hidden="true" /><span>{session ? "My account" : "Demo sign in"}</span></Link>}
          {(shopper || !session) && <CartLink />}
          <button
            ref={menuButton}
            aria-controls="marketplace-navigation"
            className="icon-button mobile-menu"
            aria-label={open ? "Close navigation" : "Open navigation"}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? <X /> : <Menu />}
          </button>
        </div>
      </div>
      {shopping && <CategoryRail />}
    </header>
  );
}
export function TeamCredits() {
  return <div className="seller-foot"><p>Designed &amp; developed by Alaa Dere, Hiba Burhan, Marah Zaid, Shorouq Derieh</p><p>Matjari, Advanced Database Systems Project, Fall 2026</p></div>;
}
export function Footer() {
  return (
    <footer className="site-footer">
      <div className="container footer-top">
        <div className="footer-story">
          <Brand />
          <p className="footer-line">Many stores. <span>One marketplace.</span></p>
          <p>Every order goes straight to the store that sells it.</p>
        </div>
        <nav aria-label="Shop">
          <h2>Shop</h2>
          <ul>
            <li><Link to="/products">All products</Link></li>
            <li><Link to="/stores">All stores</Link></li>
            <li><Link to="/stores?sort=newest">New stores</Link></li>
          </ul>
        </nav>
        <nav aria-label="Your account">
          <h2>Your account</h2>
          <ul>
            <li><Link to="/account/orders">Orders</Link></li>
            <li><Link to="/account">Profile and addresses</Link></li>
            <li><Link to="/cart">Cart</Link></li>
          </ul>
        </nav>
        <nav aria-label="For merchants">
          <h2>For merchants</h2>
          <ul>
            <li><Link to="/sell">Sell on Matjari</Link></li>
            <li><Link to="/register">Create an account</Link></li>
          </ul>
        </nav>
      </div>
      <div className="container footer-credits">
        <p>Designed &amp; developed by <strong>Alaa Dere, Hiba Burhan, Marah Zaid, Shorouq Derieh</strong></p>
        <p>© {new Date().getFullYear()} Matjari. Advanced Database Systems Project, Fall 2026</p>
      </div>
    </footer>
  );
}
export function SectionHeading({ title, subtitle, to, action }) {
  return (
    <Reveal className="section-heading">
      <div>
        <h2>{title}</h2>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {to && (
        <Link className="text-link" to={to}>
          {action || "View all"}
          <ArrowRight size={17} aria-hidden="true" />
        </Link>
      )}
    </Reveal>
  );
}
export function StockBadge({ product }) {
  return (
    <span
      className={`stock ${product.active && product.stock ? "" : "unavailable"}`}
    >
      {!product.active
        ? "Unavailable"
        : product.stock
          ? "In stock"
          : "Out of stock"}
    </span>
  );
}
export function ProductCard({ product: p }) {
  const { stores } = useMarketplace();
  const store = stores.find((s) => s.id === p.storeId),
    { add, quantity } = useCart();
  return (
    <article className="product-card">
      <Link className="product-image" to={`/products/${p.id}`}>
        <span className="product-frame">
          <Image id={p.image} alt={p.name} category={p.category} />
          {!p.stock && <span className="image-label">Out of stock</span>}
        </span>
      </Link>
      <div className="product-body">
        <Link className="product-store" to={`/stores/${store.slug}`}>
          {store.name}
        </Link>
        <Link className="product-name" to={`/products/${p.id}`}>
          {p.name}
        </Link>
        <div className="product-bottom">
          <strong>
            {money(p.price, p.currency)} <small>{p.currency}</small>
          </strong>
          <AddButton name={p.name} disabled={!p.active || !p.stock || quantity(p.id) >= p.stock} onAdd={() => add(p.id)} />
        </div>
      </div>
    </article>
  );
}
export function ProductGrid({ products, beside, showcase }) {
  return (
    <Reveal group enter className={`product-grid ${gridLayout(products.length, { wide: !beside, showcase })}`}>
      {products.map((p) => (
        <ProductCard key={p.id} product={p} />
      ))}
    </Reveal>
  );
}
export function StoreCard({ store: s }) {
  return (
    <article className="store-card">
      <div className="store-image">
        {apiMode ? <StoreCover store={s} /> : <Image id={s.image} alt="" category={s.category} />}
      </div>
      <div className="store-body">
        <StoreBrand store={s} to={`/stores/${s.slug}`} />
        {s.description && <p>{s.description}</p>}
        <span className="category-label"><span>{s.category || 'General'}{s.currency && <>, prices in {s.currency}</>}</span><span className="visit" aria-hidden="true">Visit store<ArrowRight size={16} /></span></span>
      </div>
    </article>
  );
}
export function EmptyState({
  title = "Nothing here just yet",
  message = "Try a different search or clear your filters.",
  children,
  error = false,
  heading: Heading = 'h2',
}) {
  const Icon = error ? Store : PackageOpen;
  return (
    <div className="empty-state">
      <span className="empty-icon">
        <Icon size={36} strokeWidth={1.5} />
      </span>
      <Heading>{title}</Heading>
      <p>{message}</p>
      {children}
    </div>
  );
}
export function Quantity({ value, max, busy, onChange }) {
  return (
    <div className="quantity" role="group" aria-label="Quantity">
      <button
        aria-label="Decrease quantity"
        disabled={busy || value <= 1}
        onClick={() => onChange(value - 1)}
      >
        <Minus size={15} />
      </button>
      <span aria-live="polite">{value}</span>
      <button
        aria-label="Increase quantity"
        disabled={busy || value >= max}
        onClick={() => onChange(value + 1)}
      >
        <Plus size={15} />
      </button>
    </div>
  );
}
export function Pagination({ page, pages, onChange }) {
  return (
    pages > 1 && (
      <nav className="pagination" aria-label="Pagination">
        <button disabled={page <= 1} onClick={() => onChange(page - 1)}>
          Previous
        </button>
        {Array.from({ length: pages }, (_, i) => (
          <button
            key={i}
            aria-label={`Page ${i + 1}`}
            aria-current={page === i + 1 ? "page" : undefined}
            className={page === i + 1 ? "selected" : ""}
            onClick={() => onChange(i + 1)}
          >
            {i + 1}
          </button>
        ))}
        <button disabled={page >= pages} onClick={() => onChange(page + 1)}>
          Next
        </button>
      </nav>
    )
  );
}
// Placeholders have the shape of the cards they stand for, so the page keeps its height when these arrive.
export function ProductSkeletons({ count = 8, label = 'Loading products…', layout = '' }) {
  return <div className={`product-grid ${layout}`} role="status"><span className="sr-only">{label}</span>{Array.from({ length: count }, (_, i) => <div key={i} className="product-card" aria-hidden="true">
    <div className="product-image"><div className="product-frame skeleton" /></div><div className="product-body"><i className="skeleton line short" /><i className="skeleton line" /><div className="product-bottom"><i className="skeleton line price-line" /><i className="skeleton button-line" /></div></div>
  </div>)}</div>;
}
export function StoreGrid({ stores, className = '' }) {
  return <Reveal group enter className={`store-grid ${className}`}>{stores.map(store => <StoreCard key={store.id} store={store} />)}</Reveal>;
}
export function StoreSkeletons({ count = 8, className = '' }) {
  return <div className={`store-grid ${className}`} role="status"><span className="sr-only">Loading stores…</span>{Array.from({ length: count }, (_, i) => <div key={i} className="store-card" aria-hidden="true">
    <div className="store-image skeleton" /><div className="store-body"><span className="store-brand__monogram skeleton" /><i className="skeleton line" /><i className="skeleton line" /><span className="category-label"><i className="skeleton line short" /></span></div>
  </div>)}</div>;
}
export function LoadingSkeleton() {
  return <main id="main" className="container page"><ProductSkeletons count={4} label="Loading page…" /></main>;
}
