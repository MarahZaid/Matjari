import { lazy, Suspense, useEffect, useLayoutEffect, useRef } from "react";
import { BrowserRouter, Routes, Route, Link, useLocation, useNavigationType, Outlet, Navigate } from "react-router-dom";
import { usePlatform } from './platform/context';
import PlatformProvider from "./platform/Provider";
import DemoControls from "./platform/DemoControls";
import AuthProvider from './auth/Provider';
import { useAuth } from './auth/context.js';
import { RequireRole, GuestOnly } from './auth/Routes';
import CartProvider from "./context/CartProvider";
import LiveCartProvider from './context/LiveCartProvider.jsx';
import { Header, Footer, EmptyState, LoadingSkeleton } from "./components/Marketplace";
import PageError from './components/PageError.jsx';
import BackToTop from './components/BackToTop.jsx';
import { setReturning } from './services/reveal.js';
import { createScrollMemory, pageId, restoreScroll } from './services/scrollMemory.js';
import { apiMode } from './services/api';

// Each area loads on demand: a shopper never downloads the merchant or administrator code.
const page = (load, name = 'default') => lazy(() => load().then(module => ({ default: module[name] })));
const live = (load, demo) => apiMode ? load : demo;

const Home = page(() => import("./pages/Home"));
const Stores = page(() => import("./pages/Stores"));
const Storefront = page(() => import("./pages/Storefront"));
const Products = live(page(() => import("./pages/LiveCatalogue.jsx")), page(() => import("./pages/Catalog")));
const ProductDetails = live(page(() => import("./pages/LiveProduct.jsx")), page(() => import("./pages/ProductDetails")));
const Sell = page(() => import("./pages/Sell"));
const Login = live(page(() => import('./auth/ApiLogin')), page(() => import("./customer/Pages"), 'Auth'));

const customer = name => live(page(() => import('./customer/LivePages.jsx'), `Live${name}`), page(() => import("./customer/Pages"), name));
const Account = customer('Account'), Checkout = customer('Checkout'), Confirmation = customer('Confirmation');
const CustomerOrders = customer('Orders'), CustomerOrderDetails = customer('OrderDetails');
const Cart = live(page(() => import('./customer/LivePages.jsx'), 'LiveCart'), page(() => import("./pages/Cart")));

const SellerProvider = live(page(() => import('./seller/ApiProvider')), page(() => import("./seller/Provider")));
const SellerLayout = page(() => import("./seller/UI"));
const SellerDashboard = live(page(() => import('./seller/LiveOverview.jsx')), page(() => import("./seller/Dashboard")));
const SellerStores = live(page(() => import('./seller/ApiStores')), page(() => import("./seller/Management"), 'Stores'));
const ProductWorkspace = page(() => import('./seller/ProductWorkspace.jsx'));
const SellerProducts = live(ProductWorkspace, page(() => import("./seller/Management"), 'Products'));
const Inventory = live(ProductWorkspace, page(() => import("./seller/Management"), 'Inventory'));
const SellerOrders = live(page(() => import('./seller/LiveOrders.jsx'), 'LiveSellerOrders'), page(() => import("./seller/Orders"), 'Orders'));
const SellerOrderDetails = live(page(() => import('./seller/LiveOrders.jsx'), 'LiveSellerOrderDetails'), page(() => import("./seller/Orders"), 'OrderDetails'));
const Sales = page(() => import('./seller/Sales.jsx'));

const AdminLayout = page(() => import("./admin/Layout"));
const AdminPage = page(() => import("./admin/Pages"));

function NotFound() {
  return <div className="container page">
    <EmptyState heading="h1" error title="Page not found" message="The address may have changed, or it may have been typed wrong.">
      <Link className="button" to="/">Back to home</Link>
    </EmptyState>
  </div>;
}
// A new page starts at the top; Back, Forward and a reload return to where the page was left. Changing filters on the
// same page moves nothing, unless the link names the part to show, as the page buttons under a list do.
const memory = createScrollMemory();
function ScrollPosition() {
  const location = useLocation(), type = useNavigationType(), last = useRef(null);
  const id = pageId(location), { pathname, hash } = location, target = location.state?.scrollTo;
  useLayoutEffect(() => {
    const first = last.current === null, samePage = last.current === pathname;
    last.current = pathname;
    const reloaded = first && ['reload', 'back_forward'].includes(performance.getEntriesByType('navigation')[0]?.type);
    const back = !hash && (first ? reloaded : type === 'POP');
    setReturning(back);
    document.documentElement.classList.toggle('arriving', !first && !back && !samePage);
    let stop;
    if (back) stop = restoreScroll(memory.get(id));
    else if (!first && !samePage) window.scrollTo(0, 0);
    else if (!first && target) { const part = document.getElementById(target); if (part) part.scrollIntoView(); else window.scrollTo(0, 0); }
    if (!back) memory.set(id, window.scrollY);
    const record = () => memory.set(id, window.scrollY);
    window.addEventListener('scroll', record, { passive: true });
    window.addEventListener('pagehide', leave);
    function leave() { record(); memory.save(); }
    return () => { stop?.(); window.removeEventListener('scroll', record); window.removeEventListener('pagehide', leave); };
  }, [id, pathname, hash, type, target]);
  useEffect(() => {
    window.history.scrollRestoration = 'manual';
    return () => { window.history.scrollRestoration = 'auto'; };
  }, []);
  return null;
}
// After navigation: name the tab after the page, and move focus to its heading.
function PageChange() {
  const { pathname } = useLocation();
  useEffect(() => {
    let focused = false;
    const update = () => {
      const heading = document.querySelector('h1');
      const title = pathname === '/' ? 'Many Stores. One Marketplace.' : heading?.firstChild?.textContent?.trim();
      document.title = `${title || 'Marketplace'} | ${apiMode ? 'Matjari' : 'Matjari Demo'}`;
      if (!focused && heading && document.activeElement === document.body && !document.querySelector("dialog[open], [aria-modal=true]")) {
        focused = true;
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
    };
    const timer = setTimeout(update, 100);
    const observer = new MutationObserver(() => { clearTimeout(pending); pending = setTimeout(update, 60); });
    let pending;
    observer.observe(document.getElementById('root'), { childList: true, subtree: true });
    return () => { clearTimeout(timer); clearTimeout(pending); observer.disconnect(); };
  }, [pathname]);
  return null;
}
function ShopLayout() {
  const { pathname } = useLocation();
  const content = <Suspense fallback={<div className="container page page-pending" role="status"><span className="sr-only">Loading page…</span></div>}><Outlet /></Suspense>;
  if (apiMode && ['/login', '/register'].includes(pathname)) return <main id="main">{content}</main>;
  return <><Header /><main id="main">{content}</main><Footer /><BackToTop /></>;
}
function DemoSession() {
  return apiMode ? null : <DemoControls />;
}
function SessionCart({ children }) {
  const { data } = usePlatform();
  const { token, session } = useAuth();
  return apiMode
    ? <LiveCartProvider key={`${token || 'guest'}:${session?.user?.id || ''}`}>{children}</LiveCartProvider>
    : <CartProvider key={data.session?.userId || 'guest'}>{children}</CartProvider>;
}
export default function App() {
  return <BrowserRouter>
    <PlatformProvider><AuthProvider><SessionCart>
      <ScrollPosition /><PageChange /><DemoSession />
      <a className="skip-link" href="#main">Skip to content</a>
      <PageError><Suspense fallback={<LoadingSkeleton />}>
        <Routes>
          <Route element={<RequireRole role="admin" />}>
            <Route path="/admin" element={<AdminLayout />}>
              <Route index element={<Navigate to="dashboard" replace />} />
              {["dashboard", "tenants", "stores", "users", "audit-logs", "analytics", "monitoring"].map(name => (
                <Route key={name} path={name} element={<AdminPage key={name} page={name} />} />
              ))}
              <Route path="*" element={<NotFound />} />
            </Route>
          </Route>

          <Route element={<RequireRole role="seller" />}>
            <Route path="/seller" element={<SellerProvider><SellerLayout /></SellerProvider>}>
              <Route index element={<Navigate to="dashboard" replace />} />
              <Route path="dashboard" element={<SellerDashboard />} />
              <Route path="stores" element={<SellerStores />} />
              <Route path="products" element={<SellerProducts key="products" />} />
              <Route path="inventory" element={<Inventory key="inventory" inventory />} />
              <Route path="orders" element={<SellerOrders />} />
              <Route path="orders/:id" element={<SellerOrderDetails />} />
              {apiMode && <Route path="sales" element={<Sales />} />}
              <Route path="*" element={<NotFound />} />
            </Route>
          </Route>

          <Route element={<ShopLayout />}>
            <Route path="/" element={<Home />} />
            <Route path="/stores" element={<Stores />} />
            <Route path="/stores/:slug" element={<Storefront />} />
            <Route path="/products" element={<Products />} />
            <Route path="/products/:id" element={<ProductDetails />} />
            <Route path="/sell" element={<Sell />} />
            <Route path="/orders" element={<Navigate to="/account/orders" replace />} />

            <Route element={<GuestOnly />}>
              <Route path="/login" element={<Login key="login" />} />
              <Route path="/register" element={<Login key="register" register />} />
            </Route>

            <Route element={<RequireRole role="customer" />}>
              <Route path="/account" element={<Account />} />
              <Route path="/account/orders" element={<CustomerOrders />} />
              <Route path="/account/orders/:id" element={<CustomerOrderDetails />} />
              <Route path="/account/*" element={<NotFound />} />
              <Route path="/checkout" element={<Checkout />} />
              <Route path="/checkout/confirmation/:reference" element={<Confirmation />} />
              <Route path="/cart" element={<Cart />} />
            </Route>

            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </Suspense></PageError>
    </SessionCart></AuthProvider></PlatformProvider>
  </BrowserRouter>;
}
