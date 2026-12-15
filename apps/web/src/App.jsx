import { usePlatform } from './platform/context';
import { RequireRole, GuestOnly } from './auth/Routes';
import { lazy, Suspense, useEffect } from "react";
import { BrowserRouter, Routes, Route, useParams, Link, useLocation, Outlet, Navigate } from "react-router-dom";
import CartProvider from "./context/CartProvider";
import { Header, Footer, EmptyState, LoadingSkeleton } from "./components/Marketplace";
import { useMarketplace } from "./platform/useMarketplace";
import DemoControls from "./platform/DemoControls";
import { Auth, Account, Checkout, Confirmation, Orders as CustomerOrders, OrderDetails as CustomerOrderDetails } from "./customer/Pages";
import { getStoreBySlug } from "./services/catalog";
import "./App.css";
import PlatformProvider from "./platform/Provider";
import AuthProvider from './auth/Provider';
import ApiSellerProvider from './seller/ApiProvider';
import PublicStoresProvider from './platform/PublicStoresProvider';
import ApiLogin from './auth/ApiLogin';
import { SellerOverview, SellerStores as ApiSellerStores } from './seller/ApiStores';
import StoreCover from './components/StoreCover';
import StoreBrand from './components/StoreBrand';
import { apiMode } from './services/api';
import LiveCatalogue, { LiveProductDetails } from './pages/LiveCatalogue.jsx';
import ProductWorkspace from './seller/ProductWorkspace.jsx';
const AdminLayout = lazy(() => import("./admin/Layout"));
const AdminPage = lazy(() => import("./admin/Pages"));
import SellerProvider from "./seller/Provider";
import SellerLayout from "./seller/UI";
import LiveCartProvider from './context/LiveCartProvider.jsx';
import { useAuth } from './auth/context.js';

import {
  LiveAccount,
  LiveCart,
  LiveCheckout,
  LiveConfirmation,
  LiveOrders,
  LiveOrderDetails
} from './customer/LivePages.jsx';

import {
  LiveSellerOrders,
  LiveSellerOrderDetails
} from './seller/LiveOrders.jsx';
const Dashboard = lazy(() => import("./seller/Dashboard"));
const SellerStores = lazy(() => import("./seller/Management").then(m => ({
  default: m.Stores
})));
const SellerProducts = lazy(() => import("./seller/Management").then(m => ({
  default: m.Products
})));
const Inventory = lazy(() => import("./seller/Management").then(m => ({
  default: m.Inventory
})));
const SellerOrders = lazy(() => import("./seller/Orders").then(m => ({
  default: m.Orders
})));
const OrderDetails = lazy(() => import("./seller/Orders").then(m => ({
  default: m.OrderDetails
})));
const Home = lazy(() => import("./pages/Home"));
const Stores = lazy(() => import("./pages/Stores"));
const Catalog = lazy(() => import("./pages/Catalog"));
const ProductDetails = lazy(() => import("./pages/ProductDetails"));
const Cart = lazy(() => import("./pages/Cart"));
function Storefront() {
  const { stores, loading, error } = useMarketplace();
  const {
    slug
  } = useParams(),
    store = getStoreBySlug(slug, stores);
  if (apiMode && loading) return <p role="status" className="container page">Loading store…</p>;
  if (apiMode && error) return <p role="alert" className="container page">{error}</p>;
  if (apiMode && store) return <div className="container page"><div className="public-store-hero"><div className="public-store-cover"><StoreCover store={store} /><StoreBrand store={store} heading="h1" /></div><div className="public-store-identity"><span className="eyebrow">INDEPENDENT STORE</span><p>{store.description || "This store has not added a description yet."}</p>{store.category && <p>Category: <strong>{store.category}</strong></p>}<p>Currency: <strong>{store.currency}</strong></p></div></div><LiveCatalogue key={slug} slug={slug} /></div>;
  return store ? <Catalog key={slug} store={store} /> : <NotFound store />;
}
function NotFound({
  store = false
}) {
  return <div className="container page">
    <EmptyState error title={store ? "Store not found" : "404 · Page not found"} message="Let’s get you back to discovering something good.">
      <Link className="button" to={store ? "/stores" : "/"}>
        {store ? "Explore stores" : "Back to home"}
      </Link>
    </EmptyState>
  </div>;
}
function ScrollToTop() {
  const {
    pathname
  } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
    const timer = setTimeout(() => { const heading = document.querySelector("h1"); if (heading && document.activeElement === document.body && !document.querySelector("dialog[open], [aria-modal=true]")) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); } }, 100);
    const updateTitle = () => {
      const title = document.querySelector('h1')?.textContent?.trim();
      document.title = `${title || 'Marketplace'} | Matjari Demo`;
    };
    updateTitle();
    const observer = new MutationObserver(updateTitle);
    observer.observe(document.getElementById('root'), { childList: true, subtree: true });
    return () => { clearTimeout(timer); observer.disconnect(); };
  }, [pathname]);
  return null;
}
function CustomerLayout() {
  const { pathname } = useLocation();
  if (apiMode && ['/login', '/register'].includes(pathname)) return <main id="main"><Outlet /></main>;
  return <><Header /><main id="main"><Outlet /></main><Footer /></>;
}
function GlobalSessionControls() {
  const { pathname } = useLocation();
  return pathname === '/admin' || pathname.startsWith('/admin/') || apiMode ? null : <DemoControls />;
}
function SessionCart({ children }) {
  const { data } = usePlatform();
  const { token, session } = useAuth();

  if (apiMode) {
    return (
      <LiveCartProvider
        key={`${token || 'guest'}:${session?.user?.id || ''}`}
      >
        {children}
      </LiveCartProvider>
    );
  }

  return (
    <CartProvider key={data.session?.userId || 'guest'}>
      {children}
    </CartProvider>
  );
}
export default function App() {
  return <BrowserRouter>
    <PlatformProvider><AuthProvider><PublicStoresProvider><SessionCart>
      <ScrollToTop /><GlobalSessionControls />
      <a className="skip-link" href="#main">
        Skip to content
      </a>

      <Suspense fallback={<LoadingSkeleton />}>
        <Routes>
          <Route element={<RequireRole role="admin" />}>
            <Route path="/admin" element={<AdminLayout />}>
              <Route index element={<Navigate to="dashboard" replace />} />

              {["dashboard", "tenants", "stores", "users", "audit-logs", "analytics", "monitoring"].map(page => (
                <Route key={page} path={page} element={<AdminPage key={page} page={page} />} />
              ))}

              <Route path="*" element={<NotFound />} />
            </Route>
          </Route>

          <Route element={<RequireRole role="seller" />}>
            <Route path="/seller" element={
              apiMode
                ? <ApiSellerProvider><SellerLayout /></ApiSellerProvider>
                : <SellerProvider><SellerLayout /></SellerProvider>
            }>
              <Route index element={<Navigate to="dashboard" replace />} />

              <Route path="dashboard" element={apiMode ? <SellerOverview /> : <Dashboard />} />
              <Route path="stores" element={apiMode ? <ApiSellerStores /> : <SellerStores />} />
              <Route path="products" element={apiMode ? <ProductWorkspace /> : <SellerProducts />} />
              <Route path="inventory" element={apiMode ? <ProductWorkspace inventory /> : <Inventory />} />
              <Route path="orders" element={apiMode ? <LiveSellerOrders /> : <SellerOrders />} />
              <Route path="orders/:id" element={apiMode ? <LiveSellerOrderDetails /> : <OrderDetails />} />

              <Route path="*" element={<NotFound />} />
            </Route>
          </Route>

          <Route element={<CustomerLayout />}>
            <Route path="/" element={<Home />} />
            <Route path="/stores" element={<Stores />} />
            <Route path="/stores/:slug" element={<Storefront />} />
            <Route path="/products" element={apiMode ? <LiveCatalogue /> : <Catalog />} />
            <Route path="/products/:id" element={apiMode ? <LiveProductDetails /> : <ProductDetails />} />
            <Route path="/orders" element={<Navigate to="/account/orders" replace />} />

            <Route element={<GuestOnly />}>
              <Route path="/login" element={apiMode ? <ApiLogin /> : <Auth key="login" />} />
              <Route path="/register" element={apiMode ? <ApiLogin key="register-api" register /> : <Auth key="register" register />} />
            </Route>

            <Route element={<RequireRole role="customer" />}>
              <Route path="/account" element={apiMode ? <LiveAccount /> : <Account />} />
              <Route path="/account/orders" element={apiMode ? <LiveOrders /> : <CustomerOrders />} />
              <Route path="/account/orders/:id" element={apiMode ? <LiveOrderDetails /> : <CustomerOrderDetails />} />
              <Route path="/account/*" element={<NotFound />} />
              <Route path="/checkout" element={apiMode ? <LiveCheckout /> : <Checkout />} />
              <Route path="/checkout/confirmation/:reference" element={apiMode ? <LiveConfirmation /> : <Confirmation />} />
              <Route path="/cart" element={apiMode ? <LiveCart /> : <Cart />} />
            </Route>

            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </Suspense>

    </SessionCart></PublicStoresProvider></AuthProvider></PlatformProvider>
  </BrowserRouter>;
}
