import { useMarketplace } from "../platform/useMarketplace";
import { useSearchParams } from "react-router-dom";
import { Tag } from "lucide-react";
import FilterPanel, { Chips } from "../components/FilterPanel";
import { Breadcrumb } from "../ui/kit";
import { categories } from "../data/marketplace";
import { filterProducts } from "../services/catalog";
import StoreBrand from "../components/StoreBrand";
import {
  Image,
  ProductGrid,
  SearchBar,
  EmptyState,
  Pagination,
} from "../components/Marketplace";
export default function Catalog({ store }) {
  const { stores, products } = useMarketplace();
  const [params, setParams] = useSearchParams();
  const get = (k) => params.get(k) || "";
  const requestedPage = Number(get("page"));
  const page =
    Number.isSafeInteger(requestedPage) && requestedPage > 0
      ? requestedPage
      : 1;
  const query = {
    search: get("search"),
    category: get("category"),
    store: store?.id || get("store"),
    currency: get("currency"),
    min: get("min"),
    max: get("max"),
    available: get("available") === "true",
    sort: get("sort") || "featured",
    page,
  };
  const { items, total, pages, page: currentPage } = filterProducts(query, products);
  function set(key, value) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== "page") next.delete("page");
    setParams(next, { replace: key !== "page" });
  }
  const categoryOptions = [...new Set([...categories, ...products.map(p => p.category)])];
  const storeCategories = store
    ? categoryOptions.filter(
        (c) => filterProducts({ store: store.id, category: c }, products).total,
      )
    : categoryOptions;
  const chips = [
    query.search && [`“${query.search}”`, () => set("search", "")],
    query.category && [query.category, () => set("category", "")],
    !store && query.store && [stores.find(s => s.id === query.store)?.name || "Store", () => set("store", "")],
    query.currency && [query.currency, () => set("currency", "")],
    query.min && [`From ${query.min}`, () => set("min", "")],
    query.max && [`Up to ${query.max}`, () => set("max", "")],
    query.available && ["In stock", () => set("available", "")],
  ].filter(Boolean);
  return (
    <div className="container page">
      {store ? (
        <>
          <Breadcrumb items={[["Stores", "/stores"], [store.name]]} />
          <section className="public-store-hero">
            <div className="public-store-cover">
              <Image id={store.image} width={1600} alt="" eager category={store.category} />
            </div>
            <div className="public-store-identity">
              <StoreBrand store={store} heading="h1" />
              <p>{store.description}</p>
              <div className="store-facts"><span><Tag size={16} aria-hidden="true" />Category: <strong>{store.category}</strong></span></div>
            </div>
          </section>
        </>
      ) : (
        <div className="page-heading">
          <h1>{query.search ? `Results for “${query.search}”` : "All products"}</h1>
        </div>
      )}
      <div className="catalog-layout">
        <FilterPanel count={chips.length} onClear={() => setParams({})}>
          <fieldset>
            <legend>Category</legend>
            {["", ...storeCategories].map((c) => (
              <label className="radio-label" key={c}>
                <input type="radio" name="category" checked={query.category === c} onChange={() => set("category", c)} />
                {c || "All categories"}
              </label>
            ))}
          </fieldset>
          <label className="radio-label">
            <input type="checkbox" checked={query.available} onChange={(e) => set("available", e.target.checked ? "true" : "")} />
            In stock only
          </label>
          {!store && (
            <label className="field">
              Store
              <select value={query.store} onChange={(e) => set("store", e.target.value)}>
                <option value="">All stores</option>
                {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          )}
          <label className="field">
            Currency
            <select value={query.currency} onChange={(e) => set("currency", e.target.value)}>
              <option value="">Any currency</option>
              {["USD", "EUR", "ILS"].map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <fieldset>
            <legend>Price</legend>
            <div className="price-inputs">
              <label>Minimum<input aria-label="Minimum price" type="number" min="0" value={query.min} onChange={(e) => set("min", e.target.value)} placeholder="0" /></label>
              <span>–</span>
              <label>Maximum<input aria-label="Maximum price" type="number" min="0" value={query.max} onChange={(e) => set("max", e.target.value)} placeholder="Any" /></label>
            </div>
            {!query.currency && <small>Each product keeps its own currency. Choose one to compare prices.</small>}
          </fieldset>
        </FilterPanel>
        <section aria-label="Products">
          <div className="catalog-toolbar">
            <SearchBar value={query.search} onChange={(v) => set("search", v)} placeholder={store ? "Search this store…" : "Search products…"} />
            <label className="sort-label">
              Sort by
              <select aria-label="Sort products" value={query.sort} onChange={(e) => set("sort", e.target.value)}>
                <option value="featured">Featured</option>
                <option value="name">Name A–Z</option>
                <option value="price-asc">Price low to high</option>
                <option value="price-desc">Price high to low</option>
              </select>
            </label>
          </div>
          <Chips items={chips} />
          <div className="results-count">
            <span><strong>{total}</strong> {total === 1 ? "product" : "products"}</span>
            {pages > 1 && <span>Page {currentPage} of {pages}</span>}
          </div>
          {query.sort.startsWith("price") && !query.currency && (
            <p className="filter-note">Prices are sorted within each currency: EUR, ILS, USD.</p>
          )}
          {items.length ? <ProductGrid products={items} beside /> : (
            chips.length ? <EmptyState title="No products found" message="Try a different search or remove a filter.">
              <button onClick={() => setParams({})}>Clear filters</button>
            </EmptyState> : <EmptyState title="No products yet" message={store ? `${store.name} has not listed anything yet.` : "Products appear here as soon as a store lists them."} />
          )}
          <Pagination page={currentPage} pages={Math.max(1, pages)} onChange={(p) => set("page", String(p))} />
        </section>
      </div>
    </div>
  );
}
