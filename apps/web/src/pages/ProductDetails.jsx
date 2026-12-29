import { useMarketplace } from "../platform/useMarketplace";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ShoppingBag } from "lucide-react";
import { Breadcrumb } from "../ui/kit";
import { Monogram } from "../components/StoreBrand";
import ProductGallery from "../components/ProductGallery";
import ShareProduct from "../components/ShareProduct";
import { photo } from "../data/marketplace";
import { money, getRelatedProducts } from "../services/catalog";
import { useCart } from "../context/CartContext";
import {
  StockBadge,
  Quantity,
  EmptyState,
  SectionHeading,
  ProductGrid,
} from "../components/Marketplace";
export default function ProductDetails() {
  const { products } = useMarketplace();
  const { id } = useParams(),
    product = products.find((p) => p.id === id);
  return product ? (
    <Details key={id} product={product} />
  ) : (
    <div className="container page">
      <EmptyState heading="h1"
        error
        title="Product not found"
        message="This product may have moved or is no longer listed."
      >
        <Link className="button" to="/products">
          Explore products
        </Link>
      </EmptyState>
    </div>
  );
}
function Details({ product: p }) {
  const { stores, products } = useMarketplace();
  const [count, setCount] = useState(1),
    { add, quantity } = useCart(),
    store = stores.find((s) => s.id === p.storeId),
    remaining = p.stock - quantity(p.id),
    purchasable = p.active && remaining > 0;
  return (
    <div className="container page">
      <Breadcrumb items={[["Products", "/products"], [p.category, `/products?category=${encodeURIComponent(p.category)}`], [p.name]]} />
      <div className="product-detail">
        <ProductGallery photos={p.image ? [{ key: p.image, src: photo(p.image, 1200), alt: p.name }] : []} name={p.name} category={p.category} />
        <div className="detail-copy">
          <div className="detail-top"><Link className="detail-store" to={`/stores/${store.slug}`}>{store.name}</Link><ShareProduct name={p.name} path={`/products/${p.id}`} /></div>
          <h1>{p.name}</h1>
          <div className="detail-offer">
            <p className="detail-price">{money(p.price, p.currency)} <small>{p.currency}</small></p>
            <StockBadge product={p} />
          </div>
          <div className="purchase-row">
            <Quantity
              value={count}
              max={Math.max(1, remaining)}
              onChange={setCount}
            />
            <button
              className="button"
              disabled={!purchasable}
              onClick={() => {
                add(p.id, Math.min(count, remaining));
                setCount(1);
              }}
            >
              <ShoppingBag size={18} />
              {!p.active
                ? "Unavailable"
                : !p.stock
                  ? "Out of stock"
                  : !remaining
                    ? "Stock limit reached"
                    : "Add to cart"}
            </button>
          </div>
          <p className="muted">
            {p.active && p.stock > 0
              ? `${p.stock} available · ${quantity(p.id)} already in your cart`
              : "This product is currently unavailable."}
          </p>
          <section className="detail-section"><h2>About this product</h2><p className="description">{p.description}</p></section>
          <div className="store-callout">
            <Monogram store={store} className="monogram" />
            <div><strong>{store.name}</strong><p>Sold by this store</p></div>
            <Link className="button secondary" to={`/stores/${store.slug}`}>Visit store</Link>
          </div>
        </div>
      </div>
      <section className="section">
        <SectionHeading
          title={`More from ${store.name}`}
          to={`/stores/${store.slug}`}
          action="Visit store"
        />
        <ProductGrid products={getRelatedProducts(p, products)} />
      </section>
    </div>
  );
}
